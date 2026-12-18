import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

export const modules = ['education','rp','manager'] as const;
export type Module = typeof modules[number];
export const groupSchema = z.object({
  education: z.boolean().default(false), rp: z.boolean().default(true), manager: z.boolean().default(true),
  rules: z.string().max(2500).default(''), welcome: z.string().max(800).default(''),
  goodbye: z.string().max(800).default(''), verify: z.boolean().default(false),
  raid: z.number().int().min(0).max(100).default(0), spam: z.boolean().default(false),
  flood: z.number().int().min(0).max(50).default(0), repeats: z.number().int().min(0).max(20).default(0),
  mentions: z.number().int().min(0).max(50).default(0), links: z.boolean().default(false),
  words: z.array(z.string().min(1).max(50)).max(50).default([]),
  exceptions: z.array(z.number().int().positive()).max(50).default([]),
  warnLimit: z.number().int().min(0).max(20).default(0),
  penalty: z.enum(['none','mute','ban']).default('none'),
  penaltyMinutes: z.number().int().min(1).max(1440).default(30),
  rpSeconds: z.number().int().min(1).max(300).default(5),
  rpOff: z.array(z.string().min(1).max(60)).max(100).default([]),
  replies: z.record(z.string().min(1).max(80),z.string().min(1).max(800)).default({}),
});
export type Group = z.infer<typeof groupSchema>;
export const normalize = (value: string) => value.trim().toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/\s+/g,' ');

export class ModuleManager {
  constructor(readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS group_settings (chat INTEGER PRIMARY KEY, config TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS group_members (chat INTEGER, user INTEGER, username TEXT, label TEXT, active INTEGER DEFAULT 1, total INTEGER DEFAULT 0, PRIMARY KEY(chat,user));
      CREATE INDEX IF NOT EXISTS group_member_handle ON group_members(chat,username);
      CREATE TABLE IF NOT EXISTS group_log (id INTEGER PRIMARY KEY, chat INTEGER, actor INTEGER, target INTEGER, action TEXT, reason TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS group_log_chat ON group_log(chat,id);
      CREATE TABLE IF NOT EXISTS group_warns (id INTEGER PRIMARY KEY, chat INTEGER, user INTEGER, actor INTEGER, reason TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS group_warn_lookup ON group_warns(chat,user,id);
      CREATE TABLE IF NOT EXISTS group_rp_privacy (chat INTEGER, user INTEGER, PRIMARY KEY(chat,user));
      CREATE TABLE IF NOT EXISTS group_rp_stats (chat INTEGER, command TEXT, count INTEGER, PRIMARY KEY(chat,command));
      CREATE TABLE IF NOT EXISTS group_rp_commands (chat INTEGER, command TEXT, templates TEXT, gifs TEXT, PRIMARY KEY(chat,command));
      CREATE TABLE IF NOT EXISTS group_rp_media (chat INTEGER, asset TEXT, file_id TEXT, PRIMARY KEY(chat,asset));
      CREATE TABLE IF NOT EXISTS group_rp_cooldown (chat INTEGER, user INTEGER, at INTEGER, PRIMARY KEY(chat,user));
      CREATE TABLE IF NOT EXISTS group_ai_answers (chat INTEGER, message INTEGER, user INTEGER, at INTEGER, PRIMARY KEY(chat,message));
      CREATE TABLE IF NOT EXISTS group_ai_turns (id INTEGER PRIMARY KEY, chat INTEGER, user INTEGER, question TEXT, answer TEXT);
      CREATE INDEX IF NOT EXISTS group_ai_scope ON group_ai_turns(chat,user,id);
      CREATE TABLE IF NOT EXISTS group_verify (chat INTEGER, user INTEGER, token TEXT NOT NULL, expires INTEGER NOT NULL, restricted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat,user));
    `);
  }
  globalDefaults(): Partial<Group> {
    const saved = this.db.prepare("SELECT value FROM settings WHERE key='group_security_defaults'").get()?.value;
    return saved ? JSON.parse(String(saved)) as Partial<Group> : {};
  }
  setSecurityDefaults(value: unknown) {
    const valid = groupSchema.pick({
      raid:true, spam:true, flood:true, repeats:true, mentions:true, links:true, words:true,
      warnLimit:true, penalty:true, penaltyMinutes:true, verify:true,
    }).partial().strict().parse(value);
    this.db.prepare("INSERT INTO settings VALUES ('group_security_defaults',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(valid));
  }
  load(chat: number) {
    const row = this.db.prepare('SELECT config FROM group_settings WHERE chat=?').get(chat);
    return groupSchema.parse({...this.globalDefaults(), ...(row ? JSON.parse(String(row.config)) : {})});
  }
  save(chat: number, patch: Partial<Group>) {
    const row = this.db.prepare('SELECT config FROM group_settings WHERE chat=?').get(chat);
    const overrides = {...(row ? JSON.parse(String(row.config)) : {}), ...patch};
    groupSchema.parse({...this.globalDefaults(), ...overrides});
    this.db.prepare('INSERT INTO group_settings VALUES (?,?) ON CONFLICT(chat) DO UPDATE SET config=excluded.config')
      .run(chat,JSON.stringify(overrides));
  }
  globallyEnabled(module: Module) {
    return this.db.prepare('SELECT value FROM settings WHERE key=?').get('module:' + module)?.value !== 'false';
  }
  setGlobal(module: Module, enable: boolean) {
    this.db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run('module:' + module,String(enable));
  }
  enabled(chat: number, module: Module) {
    return this.globallyEnabled(module) && this.load(chat)[module];
  }
  observe(chat: number, user: { id:number; username?:string; first_name:string; last_name?:string }, increment = false) {
    const label = [user.first_name,user.last_name].filter(Boolean).join(' ').slice(0,120);
    const handle = user.username?.toLowerCase() ?? null;
    if (handle) this.db.prepare('UPDATE group_members SET username=NULL WHERE chat=? AND username=? AND user<>?').run(chat,handle,user.id);
    this.db.prepare(`INSERT INTO group_members(chat,user,username,label,total) VALUES (?,?,?,?,?)
      ON CONFLICT(chat,user) DO UPDATE SET username=excluded.username,label=excluded.label,active=1,total=group_members.total+excluded.total`)
      .run(chat,user.id,handle,label,Number(increment));
  }
  find(chat: number, handle: string, includeFormer = false) {
    const rows = this.db.prepare('SELECT user,label FROM group_members WHERE chat=? AND username=? AND (?=1 OR active=1) LIMIT 2')
      .all(chat,handle.toLowerCase(),Number(includeFormer));
    return rows.length === 1 ? { id:Number(rows[0].user), label:String(rows[0].label) } : undefined;
  }
  log(chat: number, actor: number, target: number, action: string, reason = '') {
    this.db.prepare('INSERT INTO group_log(chat,actor,target,action,reason,at) VALUES (?,?,?,?,?,?)')
      .run(chat,actor,target,action,reason.slice(0,300),Date.now());
  }
}
