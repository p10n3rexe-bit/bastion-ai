import { randomInt, randomBytes } from 'node:crypto';
import { InputFile, InlineKeyboard, type Context } from 'grammy';
import { existsSync } from 'node:fs';
import { ModuleManager, normalize } from './store.js';
import { activeMember, mention, target } from './telegram.js';
import { UI } from '../bot/ui.js';
import { escapeHtml } from '../services/rendering/render.js';

export const rpActions = {
  'обнять':['hug','крепко обнимает','дружески обнимает'],
  'поцеловать':['kiss','целует в щёку','посылает дружеский воздушный поцелуй для'],
  'погладить':['pat','дружески гладит по голове','легонько гладит по голове'],
  'прижать':['embrace','дружески прижимает к себе','укрывает от воображаемого ветра'],
  'укусить':['nibble','изображает шуточный кусь рядом с','показывает воображаемые зубки для'],
  'кусь':['nibble','делает шуточный «кусь» рядом с','изображает смешного зверька для'],
  'пощекотать':['tickle','шутливо щекочет','показывает воображаемое пёрышко для'],
  'шлепнуть':['slap','делает шуточный хлопок в воздухе рядом с','разыгрывает сценку с хлопушкой для'],
  'ударить':['boop','показывает игрушечный удар по воздуху рядом с','разыгрывает шуточный поединок в пантомиме для'],
  'пожать руку':['shake','пожимает руку','протягивает руку'],
  'дать пять':['five','даёт пять','поднимает ладонь для'],
  'подарить цветы':['flowers','дарит цветы','вручает воображаемый букет для'],
  'улыбнуться':['smile','улыбается','дарит улыбку для'],
  'поклониться':['bow','кланяется','делает дружеский поклон для'],
  'подмигнуть':['wink','подмигивает','дружески подмигивает'],
  'похвалить':['praise','хвалит','говорит добрые слова для'],
  'поддержать':['support','поддерживает','выражает поддержку для'],
  'успокоить':['calm','успокаивает','говорит ободряющие слова для'],
  'взять за руку':['hold','берёт за руку','протягивает ладонь для'],
  'пожелать удачи':['luck','желает удачи','скрещивает пальцы на удачу для'],
} as const;

export function safeRpTemplate(text: string) {
  return text.length <= 160 && text.includes('{from}') && text.includes('{to}') &&
    /^[\p{L}\p{M} .,!?«»—–'{}-]+$/u.test(text) &&
    !/[{}]/.test(text.replaceAll('{from}','').replaceAll('{to}','')) &&
    !/\b(?:sex|porn|nude)\b|секс|обнаж|интим|порно|изнасил|убива|истяз|калеч/iu.test(text);
}

type Return = {chat:number; sender:number; recipient:number; command:string; until:number};
export function createRp(store: ModuleManager, customEmoji: boolean) {
  const ui = new UI(customEmoji,icon => {
    const value = store.db.prepare('SELECT value FROM settings WHERE key=?').get('icon:' + icon)?.value;
    return typeof value === 'string' ? value : undefined;
  });
  const returns = new Map<string,Return>();
  const db = store.db;
  const privacy = (chat:number,user:number) => !!db.prepare('SELECT 1 FROM group_rp_privacy WHERE chat=? AND user=?').get(chat,user);
  function config(chat:number, command:string) {
    const global = db.prepare('SELECT templates,gifs FROM group_rp_commands WHERE chat=0 AND command=?').get(command);
    const local = db.prepare('SELECT templates,gifs FROM group_rp_commands WHERE chat=? AND command=?').get(chat,command);
    const preset = Object.hasOwn(rpActions,command) ? rpActions[command as keyof typeof rpActions] : undefined;
    if (!preset && !local && !global) return undefined;
    const templates: string[] = local ? JSON.parse(String(local.templates)) : global
      ? JSON.parse(String(global.templates)) : preset!.slice(1).map(verb => '{from} ' + verb + ' {to}.');
    const gifs: string[] = local ? JSON.parse(String(local.gifs)) : global ? JSON.parse(String(global.gifs)) : [];
    return {templates,gifs,asset:preset?.[0]};
  }
  async function send(ctx:Context,command:string,user:{id:number;label:string}) {
    const chat = ctx.chat!.id, from = ctx.from!;
    if (!store.enabled(chat,'rp') || from.id === user.id || privacy(chat,from.id) || privacy(chat,user.id)) return;
    if (store.load(chat).rpOff.map(normalize).includes(command)) return;
    const actor = await ctx.api.getChatMember(chat,from.id).catch(() => undefined);
    if (!activeMember(actor) || actor?.status === 'restricted') return;
    const action = config(chat,command);
    if (!action?.templates.length) return;
    const now = Date.now(), limit = store.load(chat).rpSeconds * 1000;
    const changed = db.prepare(`INSERT INTO group_rp_cooldown VALUES (?,?,?)
      ON CONFLICT(chat,user) DO UPDATE SET at=excluded.at WHERE group_rp_cooldown.at<=?`).run(chat,from.id,now,now-limit);
    if (!changed.changes) return;
    for (const [id,state] of returns) if (state.until < now) returns.delete(id);
    if (returns.size >= 3000) returns.delete(returns.keys().next().value!);
    const nonce = randomBytes(12).toString('hex');
    returns.set(nonce,{chat,sender:from.id,recipient:user.id,command,until:now+600000});
    const keyboard = ui.button(ui.keyboard(),'Ответить взаимностью','rp:' + nonce,'connect');
    const text = escapeHtml(action.templates[randomInt(action.templates.length)])
      .replace(/\{(from|to)\}/g,(_,name) => name === 'from' ? mention(from.id,from.first_name) : mention(user.id,user.label));
    const options = {parse_mode:'HTML' as const,reply_markup:keyboard};
    const asset = action.asset ? action.asset + '-' + randomInt(2) : undefined;
    const cached = asset && db.prepare('SELECT file_id FROM group_rp_media WHERE chat=? AND asset=?').get(chat,asset)?.file_id;
    const path = asset && 'assets/rp/' + asset + '.gif';
    const animation = action.gifs.length ? action.gifs[randomInt(action.gifs.length)] : cached
      ? String(cached) : path && existsSync(path) ? new InputFile(path) : undefined;
    if (animation) {
      try {
        const sent = await ctx.replyWithAnimation(animation,{...options,caption:text});
        if (!action.gifs.length && asset && sent.animation) db.prepare('INSERT OR REPLACE INTO group_rp_media VALUES (?,?,?)')
          .run(chat,asset,sent.animation.file_id);
      } catch {
        await ctx.reply(text,{...options,reply_markup:new InlineKeyboard().text('Ответить взаимностью','rp:' + nonce)});
      }
    } else await ctx.reply(text,options);
    db.prepare(`INSERT INTO group_rp_stats VALUES (?,?,1)
      ON CONFLICT(chat,command) DO UPDATE SET count=count+1`).run(chat,command);
  }

  return {
    async callback(ctx:Context,data:string) {
      const key = data.slice(3);
      const state = returns.get(key);
      if (!state || state.chat !== ctx.chat?.id || state.recipient !== ctx.from?.id || state.until < Date.now()) {
        await ctx.answerCallbackQuery({text:'Кнопка доступна адресату взаимодействия.'});
        return;
      }
      returns.delete(key);
      await ctx.answerCallbackQuery();
      const member = await ctx.api.getChatMember(state.chat,state.sender).catch(() => undefined);
      if (member && activeMember(member)) await send(ctx,state.command,{id:member.user.id,label:member.user.first_name});
    },
    async handle(ctx:Context,text:string) {
      const chat = ctx.chat!.id, actor = ctx.from!;
      const command = normalize(text);
      if (['/rp_off','/rp_on','рп выкл','рп вкл'].includes(command)) {
        const off = command.endsWith('off') || command.endsWith('выкл');
        if (off) db.prepare('INSERT OR IGNORE INTO group_rp_privacy VALUES (?,?)').run(chat,actor.id);
        else db.prepare('DELETE FROM group_rp_privacy WHERE chat=? AND user=?').run(chat,actor.id);
        await ctx.reply(off ? 'Ваши RP-взаимодействия в этой группе закрыты.' : 'Ваши RP-взаимодействия в этой группе открыты.');
        return true;
      }
      if (!store.enabled(chat,'rp')) return false;
      const match = /^(.*?)(?:\s+(@[a-z0-9_]{5,32}))?$/i.exec(text.trim());
      const name = normalize(match?.[1] ?? '');
      if (!config(chat,name)) return false;
      const selected = await target(ctx,store,match?.[2] ?? '');
      if (!selected.member || selected.member.membership.user.is_bot || selected.member.membership.status === 'restricted') {
        await ctx.reply('Ответьте на сообщение доступного участника или укажите его известный @username.');
        return true;
      }
      if (privacy(chat,actor.id) || privacy(chat,selected.member.id)) {
        await ctx.reply('RP-взаимодействие недоступно.');
        return true;
      }
      await send(ctx,name,selected.member);
      return true;
    },
  };
}
