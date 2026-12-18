import type { Context } from 'grammy';
import type { App } from '../bot/bot.js';
import type { Access } from '../security/access.js';
import { createEducation, educationPrompt } from './education.js';
import { createManager } from './manager.js';
import { createRp } from './rp.js';
import { ModuleManager, normalize } from './store.js';

export function installGroupModules(app:App,access:Access,store:ModuleManager) {
  const manager = createManager(store), rp = createRp(store,app.config.CUSTOM_EMOJI === 'true'), ai = createEducation(store,app,access);
  const chains = new Map<number,Promise<void>>();
  const queued = new Map<number,number>();
  let total = 0, stopping = false;

  async function route(ctx:Context) {
    const chat = ctx.chat!.id;
    const callback = ctx.callbackQuery?.data;
    if (callback) {
      if (callback.startsWith('rp:')) await rp.callback(ctx,callback);
      else if (/^(?:gm|gv):/.test(callback)) await manager.callback(ctx,callback);
      else await ctx.answerCallbackQuery({text:'Действие недоступно в группе.'});
      return;
    }
    const message = ctx.message;
    if (!message) return;
    if (message.new_chat_members || message.left_chat_member) await manager.membership(ctx);
    if (!ctx.from || ctx.from.is_bot || message.sender_chat) return;
    const text = message.text ?? message.caption;
    if (!text) return;
    store.observe(chat,ctx.from,store.enabled(chat,'manager'));
    const reply = message.reply_to_message;
    if (reply?.from && !reply.sender_chat && !reply.from.is_bot) store.observe(chat,reply.from);
    const command = manager.parse(text,(ctx.me.username ?? ''));
    if (command) {
      await manager.handle(ctx,command.command,command.arg);
      return;
    }
    if (await manager.edit(ctx,text)) return;
    if (await manager.filter(ctx,text)) return;
    if (app.db.prepare('SELECT blocked FROM users WHERE id=?').get(ctx.from.id)?.blocked && !access.isOwner(ctx.from.id)) return;
    if (await rp.handle(ctx,text.replace(/^\/(rp_on|rp_off)@([a-z0-9_]+)$/i,(full,base:string,username:string) =>
      username.toLowerCase() === (ctx.me.username ?? '').toLowerCase() ? '/' + base : full))) return;
    const prompt = message.text === undefined ? undefined : educationPrompt(ctx,store,text);
    if (prompt !== undefined) {
      await ai.handle(ctx,prompt);
      return;
    }
    if (store.enabled(chat,'manager')) {
      const replies = store.load(chat).replies, trigger = normalize(text);
      if (Object.hasOwn(replies,trigger)) await ctx.reply(replies[trigger]);
    }
  }

  app.bot.use(async (ctx,next) => {
    if (ctx.chat?.type !== 'group' && ctx.chat?.type !== 'supergroup') return next();
    const chat = ctx.chat.id;
    if (stopping || total >= 300 || (queued.get(chat) ?? 0) >= 50) {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({text:'Очередь группы занята.'}).catch(() => {});
      return;
    }
    total++;
    queued.set(chat,(queued.get(chat) ?? 0) + 1);
    const task = (chains.get(chat) ?? Promise.resolve()).then(() => stopping ? undefined : route(ctx))
      .catch(async () => {
        app.log.warn({chat,module:'groups',event:'handler_failed'});
        if (ctx.callbackQuery) await ctx.answerCallbackQuery({text:'Действие не выполнено.'}).catch(() => {});
        else if (ctx.message?.text && manager.parse(ctx.message.text,(ctx.me.username ?? ''))) await ctx.reply('Действие не выполнено. Проверьте права бота и параметры.').catch(() => {});
      }).finally(() => {
        total--;
        const remaining = (queued.get(chat) ?? 1)-1;
        if (remaining) queued.set(chat,remaining);
        else queued.delete(chat);
        if (chains.get(chat) === task) chains.delete(chat);
      });
    chains.set(chat,task);
  });
  return {
    drain: () => Promise.allSettled(chains.values()),
    stop: () => { stopping = true; return Promise.allSettled(chains.values()); },
  };
}
