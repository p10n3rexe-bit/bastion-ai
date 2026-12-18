import { InlineKeyboard, type Context } from 'grammy';
import type { App } from '../bot/bot.js';
import type { Message, Request } from '../providers/providers.js';
import { Access } from '../security/access.js';
import { ModuleManager } from './store.js';
import type { GroupTask, InferenceQueue, Queued } from '../services/queue/inference.js';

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

export function createEducation(store: ModuleManager,app: App,access: Access,inference: InferenceQueue) {
  function allowed(chat: number, owner: number) {
    return store.enabled(chat,'education') && app.provider.name !== 'chatgpt-plan' &&
      (!store.db.prepare('SELECT blocked FROM users WHERE id=?').get(owner)?.blocked || access.isOwner(owner));
  }

  async function handle(ctx:Context,prompt:string) {
    const chat = ctx.chat!.id, owner = ctx.from!.id;
    if (!allowed(chat,owner)) return;
    if (app.provider.name === 'disabled') { await ctx.reply('Подключение ChatGPT пока недоступно.'); return; }
    if (!prompt) { await ctx.reply('Напишите учебный вопрос после /ai.'); return; }
    const match = /^(instant|medium|high|extra high)(?=\s*:)/i.exec(prompt);
    const effort: Request['effort'] = match && match[1].toLowerCase() !== 'instant'
      ? (match[1].toLowerCase() === 'extra high' ? 'xhigh' : match[1].toLowerCase() as 'medium'|'high') : undefined;
    if (match) prompt = prompt.slice(prompt.indexOf(':')+1).trim();
    if (!prompt) { await ctx.reply('Укажите учебный вопрос.'); return; }
    if (effort && !access.allowsEffort(owner,effort)) { await ctx.reply('Режим недоступен.'); return; }
    const hours = Date.now() - 86400000;
    const queueCount = Number(store.db.prepare('SELECT count(*) AS n FROM jobs WHERE owner=? AND started>=?').get(owner,hours)?.n);
    const configuredLimit = store.db.prepare('SELECT value FROM settings WHERE key IN (?,?) ORDER BY key DESC LIMIT 1')
      .get('limit:' + owner,'daily_limit')?.value;
    if (queueCount >= Number(configuredLimit ?? 50)) { await ctx.reply('Дневной лимит исчерпан.'); return; }
    const message = ctx.message!;
    const queued = inference.enqueue(owner,chat,'m:' + chat + ':' + message.message_id,{
      kind:'group',text:prompt.slice(0,4000),effort,message:message.message_id,thread:message.message_thread_id,
    },'group');
    if (queued.state === 'busy') { await ctx.reply('Очередь временно недоступна.'); return; }
    if (queued.state !== 'accepted') return;
    const position = inference.current(owner,chat,queued.token)?.position;
    if (position) void ctx.reply('Позиция в очереди: ' + position,{
      reply_markup:new InlineKeyboard().text('Отменить','aiq:' + queued.token),
    }).catch(() => {});
  }

  async function execute({chat,owner,task,job}: Queued<GroupTask>, signal: AbortSignal) {
    if (!allowed(chat,owner) || app.provider.name === 'disabled' ||
      (task.effort && !access.allowsEffort(owner,task.effort))) throw new Error('module_disabled');
    if (task.effort === 'medium' && !access.isStaff(owner)) {
      const used = Number(store.db.prepare("SELECT count(*) AS n FROM jobs WHERE owner=? AND started>=? AND status='ok_medium'")
        .get(owner,Date.now()-86400000)?.n);
      const maximum = Number(store.db.prepare("SELECT value FROM settings WHERE key='medium_limit'").get()?.value ?? 10);
      if (used >= maximum) throw new Error('medium_limit');
    }
    const models = await app.provider.catalog(owner,undefined,signal);
    const enabled = String(store.db.prepare("SELECT value FROM settings WHERE key='allowed_models'").get()?.value ?? '')
      .split(',').map(value => value.trim()).filter(Boolean);
    const model = models.find(candidate => (!enabled.length || enabled.includes(candidate.id)) &&
      (!task.effort || app.modelRules.find(rule => rule.id === candidate.id)?.levels?.includes(task.effort)));
    if (!model) throw new Error('model_unavailable');
    const previous = store.db.prepare('SELECT question,answer FROM group_ai_turns WHERE chat=? AND user=? ORDER BY id DESC LIMIT 4')
      .all(chat,owner).reverse();
    const messages: Message[] = previous.flatMap(turn => [
      {role:'user',content:String(turn.question)},{role:'assistant',content:String(turn.answer)},
    ]);
    messages.push({role:'user',content:task.text});
    let answer = '';
    signal.throwIfAborted();
    for await (const chunk of app.provider.stream({
      owner,model:model.id,instructions:'Ты образовательный помощник Себастиан. Ответ виден группе. Объясняй школьные задачи и не запрашивай личные данные. Не используй инструменты, программы или внешние действия.',
      messages,effort:task.effort,signal,
    })) {
      if (answer.length+chunk.length > 12000) throw new Error('output_limit');
      answer += chunk;
    }
    signal.throwIfAborted();
    try {
      const parsed = JSON.parse(answer);
      if (typeof parsed.content === 'string') answer = parsed.content;
    } catch {}
    if (!answer.trim() || !allowed(chat,owner)) throw new Error('no_answer');
    const shown = Array.from(answer).slice(0,1900).join('');
    store.db.exec('BEGIN IMMEDIATE');
    try {
      store.db.prepare('INSERT INTO group_ai_turns(chat,user,question,answer) VALUES (?,?,?,?)').run(chat,owner,task.text,shown);
      store.db.prepare('DELETE FROM group_ai_turns WHERE chat=? AND user=? AND id NOT IN (SELECT id FROM group_ai_turns WHERE chat=? AND user=? ORDER BY id DESC LIMIT 4)')
        .run(chat,owner,chat,owner);
      inference.finish(job,task.effort === 'medium' ? 'ok_medium' : 'ok');
      store.db.exec('COMMIT');
    } catch (error) { store.db.exec('ROLLBACK'); throw error; }
    return async () => {
      if (!allowed(chat,owner)) return;
      const sent = await app.bot.api.sendMessage(chat,shown,{message_thread_id:task.thread,
        reply_parameters:{message_id:task.message,allow_sending_without_reply:true}});
      store.db.prepare('INSERT INTO group_ai_answers VALUES (?,?,?,?)').run(chat,sent.message_id,owner,Date.now());
      store.db.prepare('DELETE FROM group_ai_answers WHERE at<?').run(Date.now()-7*86400000);
    };
  }
  return { handle, execute };
}
