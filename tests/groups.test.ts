import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot } from 'grammy';
import type { Update, UserFromGetMe } from 'grammy/types';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { installBot } from '../src/bot/bot.js';
import { openStore } from '../src/database/store.js';
import { configuration } from '../src/config/env.js';
import { ModuleManager } from '../src/modules/store.js';
import { parseGroupCommand, punishment } from '../src/modules/manager.js';
import { rpActions, safeRpTemplate } from '../src/modules/rp.js';
import { DisabledProvider, MockProvider } from '../src/providers/providers.js';
import { Renderer } from '../src/services/rendering/render.js';
import { WorkQueue } from '../src/services/queue/queue.js';
import { modelAllowlist, RestrictedProvider } from '../src/security/model-allowlist.js';

const identity: UserFromGetMe = {
  id:999,is_bot:true,first_name:'Bastion',username:'BASTION_test_bot',can_join_groups:true,
  can_read_all_group_messages:true,supports_inline_queries:false,
  can_connect_to_business:false,has_main_web_app:false,
};
const chat = (id:number) => ({id,type:'supergroup' as const,title:'Учебная группа ' + id});
const user = (id:number) => ({id,first_name:'Ученик ' + id,username:'student' + id,is_bot:false});
function harness(upstream: MockProvider | DisabledProvider = new MockProvider()) {
  const bot = new Bot('999:testing',{botInfo:identity});
  const db = openStore(':memory:');
  const store = new ModuleManager(db);
  const requests = new WorkQueue(3);
  const stream = vi.spyOn(upstream,'stream');
  const modelRules = modelAllowlist('[]',upstream.name);
  const provider = new RestrictedProvider(upstream,modelRules);
  const stop = installBot({
    bot,db,provider,modelRules,config:configuration({OWNER_TELEGRAM_ID:'1'}),rendering:new Renderer(),
    requests,renders:new WorkQueue(1),log:pino({level:'silent'}),
  });
  const calls: {method:string; value:Record<string,unknown>}[] = [];
  let botCanRestrict = true, administratorCanRestrict = true, sequence = 100;
  const restrictions = new Map<number,number>();
  bot.api.config.use(async (_next,method,payload) => {
    const value = payload as Record<string,unknown>;
    calls.push({method,value:method === 'sendAnimation' ? {...value,animation:'<animation>'} : value});
    let result:unknown = true;
    if (method === 'getChatMember') {
      const id = Number(value.user_id);
      result = id === 10 || id === 999
        ? {status:'administrator',user:id === 999 ? identity : user(id),can_restrict_members:id === 999 ? botCanRestrict : administratorCanRestrict,can_delete_messages:true,can_pin_messages:true}
        : restrictions.has(id)
          ? {status:'restricted',user:user(id),is_member:true,until_date:restrictions.get(id)}
          : {status:'member',user:user(id)};
    } else if (method === 'getChat') {
      result = chat(Number(value.chat_id));
    } else if (method === 'sendMessage' || method === 'sendAnimation') {
      result = {message_id: ++sequence,date:1,chat:chat(Number(value.chat_id)),
        ...(method === 'sendAnimation' ? {animation:{file_id:'telegram_cached_gif'}} : {text:value.text})};
    } else if (method === 'restrictChatMember') {
      const perms = value.permissions as {can_send_messages:boolean};
      if (perms.can_send_messages) restrictions.delete(Number(value.user_id));
      else restrictions.set(Number(value.user_id),Number(value.until_date ?? 0));
    }
    return {ok:true,result} as never;
  });
  const makeMessage = (chatId:number,id:number,text:string) => ({
    message_id:++sequence,date:1,chat:chat(chatId),from:user(id),text,
  });
  async function send(chatId:number,id:number,text:string,replyTo?:number) {
    await bot.handleUpdate({update_id:++sequence,message:{
      ...makeMessage(chatId,id,text),
      ...(replyTo === undefined ? {} : {reply_to_message:makeMessage(chatId,replyTo,'not forwarded')}),
      ...(text.includes('https://') ? {entities:[{type:'url' as const,offset:text.indexOf('https://'),length:text.split('https://')[1].length+8}]} : {}),
    }});
    await stop.drainGroups();
    await requests.drain();
  }
  async function callback(chatId:number,id:number,data:string) {
    const update:Update = {update_id:++sequence,callback_query:{id:String(sequence),from:user(id),chat_instance:String(chatId),data,
      message:{message_id:1,date:1,chat:chat(chatId),from:identity,text:'Bastion'},
    }};
    await bot.handleUpdate(update);
    await stop.drainGroups();
  }
  async function joinGroup(chatId:number,id:number) {
    await bot.handleUpdate({update_id:++sequence,message:{...makeMessage(chatId,10,''),new_chat_members:[user(id)]}});
    await stop.drainGroups();
  }
  const lastCallback = (pattern:RegExp) => {
    const found = calls.slice().reverse().map(call => JSON.stringify(call.value).match(pattern)?.[0]).find(Boolean);
    expect(found).toBeTruthy();
    return found!;
  };
  return {db,store,calls,stream,send,callback,joinGroup,lastCallback,
    botRight:(enabled:boolean) => {botCanRestrict=enabled;},
    adminRight:(enabled:boolean) => {administratorCanRestrict=enabled;},
    close:async() => {await stop(); await requests.drain(); db.close();}};
}

describe('group modules through Telegram middleware', () => {
  it('runs all three modules without forwarding chat traffic or private history',async () => {
    const h = harness();
    try {
      h.store.save(-100,{education:true});
      h.store.save(-200,{education:true,rp:false});
      h.db.prepare('INSERT INTO users (id,created,updated) VALUES (2,1,1)').run();
      h.db.prepare("INSERT INTO dialogs(owner,title,master,version,model,created,updated) VALUES (2,'private secret','secret','1','mock',1,1)").run();
      h.db.prepare("INSERT INTO messages(dialog,role,content) VALUES (1,'user','private secret')").run();
      await h.send(-100,2,'Обычная переписка');
      await h.send(-100,2,'ОБНЯТЬ',3);
      await h.send(-100,10,'Варн флуд',3);
      expect(h.stream).not.toHaveBeenCalled();
      expect(h.calls.some(call => call.method === 'sendAnimation')).toBe(true);
      expect(h.db.prepare('SELECT count(*) AS n FROM group_rp_media').get()?.n).toBe(1);
      expect(h.db.prepare('SELECT count(*) AS n FROM group_warns').get()?.n).toBe(1);
      await h.send(-100,2,'Себастиан, реши 2 + 2');
      await h.send(-200,2,'fLaSh aI, Что такое сила?');
      expect(h.stream).toHaveBeenCalledTimes(2);
      expect(h.stream.mock.calls[1][0].messages).toEqual([{role:'user',content:'Что такое сила?'}]);
      for (const [call] of h.stream.mock.calls) {
        expect(JSON.stringify(call.messages)).not.toMatch(/переписка|private secret|not forwarded/);
        expect(call.messages).toHaveLength(1);
      }
      await h.send(-100,2,'/ai Следующий вопрос');
      expect(JSON.stringify(h.stream.mock.calls[2][0].messages)).toContain('реши 2 + 2');
      expect(JSON.stringify(h.stream.mock.calls[2][0].messages)).not.toContain('Что такое сила');
      await h.send(-200,2,'обнять',3);
      expect(h.db.prepare('SELECT count(*) AS n FROM group_rp_stats WHERE chat=-200').get()?.n).toBe(0);
      h.store.setGlobal('education',false);
      await h.send(-100,2,'/ai недоступно');
      expect(h.stream).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(h.calls)).not.toContain('"style":');
    } finally { await h.close(); }
  });

  it('keeps RP and moderation working when OAuth is disabled', async () => {
    const h = harness(new DisabledProvider());
    try {
      h.store.save(-100,{education:true});
      await h.send(-100,2,'/ai Что такое сила?');
      expect(h.calls.at(-1)?.value.text).toBe('Подключение ChatGPT пока недоступно.');
      await h.send(-100,2,'обнять',3);
      await h.send(-100,10,'Варн флуд',3);
      expect(h.calls.some(call => call.method === 'sendAnimation')).toBe(true);
      expect(h.db.prepare('SELECT count(*) AS n FROM group_warns').get()?.n).toBe(1);
      expect(h.db.prepare('SELECT count(*) AS n FROM jobs').get()?.n).toBe(0);
      expect(h.stream).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it('protects reciprocity, settings, and moderation confirmation by user, group and real permissions',async () => {
    const h = harness();
    try {
      await h.send(-1,2,'обнять',3);
      const rp = h.lastCallback(/rp:[a-f0-9]{24}/);
      await h.callback(-1,4,rp);
      await h.callback(-2,3,rp);
      expect(h.calls.filter(call => call.method === 'sendAnimation')).toHaveLength(1);
      await h.callback(-1,3,rp);
      await h.callback(-1,3,rp);
      expect(h.calls.filter(call => call.method === 'sendAnimation')).toHaveLength(2);
      await h.send(-1,3,'/rp_off');
      await h.send(-1,4,'обнять',3);
      expect(h.calls.filter(call => call.method === 'sendAnimation')).toHaveLength(2);
      await h.callback(-1,1,'gm:edit:education');
      expect(h.store.load(-1).education).toBe(false);
      await h.callback(-1,10,'gm:edit:education');
      expect(h.store.load(-1).education).toBe(true);
      expect(h.store.load(-2).education).toBe(false);
      await h.send(-1,1,'Бан 7д причина',3);
      h.adminRight(false);
      await h.send(-1,10,'Бан 7д причина',3);
      h.adminRight(true);
      h.botRight(false);
      await h.send(-1,10,'Бан 7д причина',3);
      expect(h.calls.some(call => call.method === 'banChatMember')).toBe(false);
      h.botRight(true);
      await h.send(-1,10,'Мут 30м флуд',3);
      const confirm = h.lastCallback(/gm:confirm:[a-f0-9]{24}/);
      await h.callback(-2,10,confirm);
      await h.callback(-1,4,confirm);
      expect(h.calls.some(call => call.method === 'restrictChatMember')).toBe(false);
      await h.callback(-1,10,confirm);
      await h.callback(-1,10,confirm);
      const restricted = h.calls.filter(call => call.method === 'restrictChatMember');
      expect(restricted).toHaveLength(1);
      expect(Number(restricted[0].value.until_date)-Math.floor(Date.now()/1000)).toBeGreaterThan(1790);
      expect(h.stream).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });

  it('uses configured auto filters, exempts a real admin and binds verification to the joining member',async () => {
    const h = harness();
    try {
      h.store.save(-1,{flood:2,links:true,verify:true});
      await h.send(-1,2,'раз');
      await h.send(-1,2,'два');
      await h.send(-1,2,'три');
      await h.send(-1,3,'https://example.test/a');
      await h.send(-1,10,'https://example.test/rules');
      expect(h.calls.filter(call => call.method === 'deleteMessage')).toHaveLength(2);
      expect(h.db.prepare('SELECT count(*) AS n FROM group_warns').get()?.n).toBe(2);
      h.store.save(-2,{spam:true});
      await h.send(-2,3,'промокод https://example.test/offer');
      expect(h.calls.filter(call => call.method === 'deleteMessage')).toHaveLength(3);
      expect(h.db.prepare("SELECT action FROM group_log WHERE chat=-2 AND action LIKE 'filter_%'").get()?.action).toBe('filter_spam');
      await h.joinGroup(-1,7);
      const verify = h.lastCallback(/gv:[a-f0-9]{24}/);
      await h.callback(-1,8,verify);
      await h.callback(-2,7,verify);
      expect(h.calls.filter(call => call.method === 'restrictChatMember')).toHaveLength(1);
      await h.callback(-1,7,verify);
      expect(h.calls.filter(call => call.method === 'restrictChatMember')).toHaveLength(2);
      expect(h.db.prepare('SELECT count(*) AS n FROM group_verify').get()?.n).toBe(0);
      expect(h.stream).not.toHaveBeenCalled();
    } finally { await h.close(); }
  });
});

it('preserves independent module settings across restart and validates command syntax', async () => {
  const folder = await mkdtemp(join(tmpdir(),'bastion-groups-'));
  const path = join(folder,'group.sqlite');
  const one = openStore(path);
  const initial = new ModuleManager(one);
  initial.save(-1,{rules:'Правило только здесь',rp:false,penalty:'mute'});
  initial.setGlobal('education',false);
  one.close();
  const two = openStore(path);
  try {
    const restarted = new ModuleManager(two);
    expect(restarted.load(-1).rules).toBe('Правило только здесь');
    expect(restarted.load(-2).rules).toBe('');
    expect(restarted.enabled(-1,'rp')).toBe(false);
    expect(restarted.enabled(-2,'rp')).toBe(true);
    expect(restarted.globallyEnabled('education')).toBe(false);
  } finally { two.close(); await rm(folder,{recursive:true,force:true}); }
  expect(parseGroupCommand('Снять   варн @student1','bastion')).toEqual({command:'unwarn',arg:'@student1'});
  expect(parseGroupCommand('/ban@Other_bot','bastion')).toBeUndefined();
  expect(punishment('7д спам',0)).toEqual({until:604800,reason:'спам'});
  expect(() => punishment('0м флуд')).toThrow();
  expect(Object.keys(rpActions)).toHaveLength(20);
  expect(safeRpTemplate('{from} обнимает {to}.')).toBe(true);
  expect(safeRpTemplate('{from} <script> {to}')).toBe(false);
});
