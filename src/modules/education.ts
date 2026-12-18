import type { Context } from 'grammy';
import type { App } from '../bot/bot.js';
import type { Message, Request } from '../providers/providers.js';
import { Access } from '../security/access.js';
import { ModuleManager } from './store.js';

export function educationPrompt(ctx: Context, store: ModuleManager, input: string) {
  const slash = /^\/ai(?:@([a-z0-9_]+))?(?:\s+|$)/i.exec(input);
  if (slash) return !slash[1] || slash[1].toLowerCase() === (ctx.me.username ?? '').toLowerCase()
    ? input.slice(slash[0].length).trim() : undefined;
  const name = /^(?:(?:flash|фл[еэ]ш)[ \t]+ai|бастион|себастиан|bastion|sebastian)(?:[,!:]\s*|\s+)/iu.exec(input);
  if (name) return input.slice(name[0].length).trim();
  const entities = ctx.message?.entities ?? [];
  const mention = entities.find(entity => entity.type === 'mention' &&
    input.slice(entity.offset,entity.offset+entity.length).toLowerCase() === '@' + (ctx.me.username ?? '').toLowerCase());
  if (mention) return (input.slice(0,mention.offset) + input.slice(mention.offset+mention.length)).trim();
  const reply = ctx.message?.reply_to_message;
  if (reply?.from?.id === ctx.me.id && store.db.prepare('SELECT 1 FROM group_ai_answers WHERE chat=? AND message=?')
    .get(ctx.chat!.id,reply.message_id)) return input.trim();
  return undefined;
}

export function createEducation(store: ModuleManager,app: App,access: Access) {
  async function handle(ctx:Context,prompt:string) {
    const chat = ctx.chat!.id, owner = ctx.from!.id;
    if (!store.enabled(chat,'education') || app.provider.name === 'chatgpt-plan') return;
    if (store.db.prepare('SELECT blocked FROM users WHERE id=?').get(owner)?.blocked && !access.isOwner(owner)) return;
    if (app.provider.name === 'disabled') { await ctx.reply('Подключение ChatGPT пока недоступно.'); return; }
    if (!prompt) { await ctx.reply('Напишите учебный вопрос после /ai.'); return; }
    const match = /^(instant|medium|high|extra high)(?=\s*:)/i.exec(prompt);
    const effort: Request['effort'] = match && match[1].toLowerCase() !== 'instant'
      ? (match[1].toLowerCase() === 'extra high' ? 'xhigh' : match[1].toLowerCase() as 'medium'|'high') : undefined;
    if (match) prompt = prompt.slice(prompt.indexOf(':')+1).trim();
    if (!prompt) { await ctx.reply('Укажите учебный вопрос.'); return; }
    if (effort && !access.allowsEffort(owner,effort)) { await ctx.reply('Режим недоступен.'); return; }
    const key = owner;
    if (app.requests.has(key)) { await ctx.reply('Дождитесь текущего ответа.'); return; }
    const hours = Date.now() - 86400000;
    if (effort === 'medium' && !access.isStaff(owner)) {
      const used = Number(store.db.prepare("SELECT count(*) AS n FROM jobs WHERE owner=? AND started>=? AND status='ok_medium'").get(owner,hours)?.n);
      const maximum = Number(store.db.prepare("SELECT value FROM settings WHERE key='medium_limit'").get()?.value ?? 10);
      if (used >= maximum) { await ctx.reply('Дневной лимит Medium исчерпан.'); return; }
    }
    const queueCount = Number(store.db.prepare('SELECT count(*) AS n FROM jobs WHERE owner=? AND started>=?').get(owner,hours)?.n);
    const configuredLimit = store.db.prepare('SELECT value FROM settings WHERE key IN (?,?) ORDER BY key DESC LIMIT 1')
      .get('limit:' + owner,'daily_limit')?.value;
    if (queueCount >= Number(configuredLimit ?? 50)) { await ctx.reply('Дневной лимит исчерпан.'); return; }
    const job = store.db.prepare("INSERT INTO jobs(owner,status,format,subject,started) VALUES (?,'queued','text','group',?)")
      .run(owner,Date.now()).lastInsertRowid;
    const question = prompt.slice(0,4000);
    void app.requests.run(key,async signal => {
      if (!store.enabled(chat,'education') || (effort && !access.allowsEffort(owner,effort))) throw new Error('module_disabled');
      store.db.prepare("UPDATE jobs SET status='running' WHERE id=?").run(job);
      const account = app.accounts?.active(owner);
      const models = await app.provider.catalog(owner,account);
      const allowed = String(store.db.prepare("SELECT value FROM settings WHERE key='allowed_models'").get()?.value ?? '')
        .split(',').map(value => value.trim()).filter(Boolean);
      const model = models.find(candidate => (!allowed.length || allowed.includes(candidate.id)) &&
        (!effort || app.modelRules.find(rule => rule.id === candidate.id)?.levels?.includes(effort)));
      if (!model) throw new Error('model_unavailable');
      const previous = store.db.prepare('SELECT question,answer FROM group_ai_turns WHERE chat=? AND user=? ORDER BY id DESC LIMIT 4')
        .all(chat,owner).reverse();
      const messages: Message[] = previous.flatMap(turn => [
        {role:'user',content:String(turn.question)},{role:'assistant',content:String(turn.answer)},
      ]);
      messages.push({role:'user',content:question});
      let answer = '';
      for await (const chunk of app.provider.stream({
        owner,account,model:model.id,instructions:'Ты образовательный помощник Себастиан. Ответ виден группе. Объясняй школьные задачи и не запрашивай личные данные. Не используй инструменты, программы или внешние действия.',
        messages,effort,signal,
      })) {
        if (answer.length+chunk.length > 12000) throw new Error('output_limit');
        answer += chunk;
      }
      signal.throwIfAborted();
      try {
        const parsed = JSON.parse(answer);
        if (typeof parsed.content === 'string') answer = parsed.content;
      } catch {}
      if (!answer.trim() || !store.enabled(chat,'education')) throw new Error('no_answer');
      const shown = Array.from(answer).slice(0,1900).join('');
      const sent = await ctx.reply(shown,{reply_parameters:{message_id:ctx.message!.message_id,allow_sending_without_reply:true}});
      store.db.prepare('INSERT INTO group_ai_answers VALUES (?,?,?,?)').run(chat,sent.message_id,owner,Date.now());
      store.db.prepare('DELETE FROM group_ai_answers WHERE at<?').run(Date.now()-7*86400000);
      store.db.prepare('INSERT INTO group_ai_turns(chat,user,question,answer) VALUES (?,?,?,?)').run(chat,owner,question,shown);
      store.db.prepare('DELETE FROM group_ai_turns WHERE chat=? AND user=? AND id NOT IN (SELECT id FROM group_ai_turns WHERE chat=? AND user=? ORDER BY id DESC LIMIT 4)')
        .run(chat,owner,chat,owner);
      store.db.prepare("UPDATE jobs SET status=? WHERE id=?").run(effort === 'medium' ? 'ok_medium' : 'ok',job);
    }).catch(async error => {
      store.db.prepare("UPDATE jobs SET status=? WHERE id=?").run(error?.name === 'AbortError' ? 'cancelled' : 'failed',job);
      app.log.warn({chat, module:'education', event:'group_request_failed'});
      await ctx.reply('Себастиан не смог ответить.').catch(() => {});
    });
  }
  return { handle };
}
