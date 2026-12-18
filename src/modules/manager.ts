import { randomBytes } from 'node:crypto';
import { InlineKeyboard, type Context } from 'grammy';
import { escapeHtml } from '../services/rendering/render.js';
import { groupSchema, ModuleManager, normalize, type Group } from './store.js';
import { activeMember, allowed, botRight, mention, target, type TelegramRight } from './telegram.js';
import { safeRpTemplate, rpActions } from './rp.js';

const aliases: Record<string,string> = {
  бан:'ban', разбан:'unban', мут:'mute', размут:'unmute', кик:'kick', варн:'warn', 'снять варн':'unwarn',
  варны:'warns', удалить:'del', очистить:'purge', закрепить:'pin', открепить:'unpin',
  правила:'rules', информация:'info', статистика:'stats', топ:'top', 'настройки группы':'settings', помощь:'help',
};
const mod = new Set(['ban','unban','mute','unmute','kick','warn','unwarn','warns','del','purge','pin','unpin']);
const commands = new Set([...Object.values(aliases),'rpedit','rpgif','cancel']);
const rights = (command:string): TelegramRight =>
  ['del','purge'].includes(command) ? 'can_delete_messages'
    : ['pin','unpin'].includes(command) ? 'can_pin_messages' : 'can_restrict_members';
export function parseGroupCommand(text:string, ownBot:string) {
  const slash = /^\/([a-z]+)(?:@([a-z0-9_]+))?(?:\s+|$)/i.exec(text.trim());
  if (slash) return (!slash[2] || slash[2].toLowerCase() === ownBot.toLowerCase()) && commands.has(slash[1].toLowerCase())
    ? {command:slash[1].toLowerCase(),arg:text.trim().slice(slash[0].length)} : undefined;
  const source = normalize(text);
  for (const [prefix,command] of Object.entries(aliases).sort(([a],[b]) => b.length-a.length)) {
    if (source === prefix || source.startsWith(prefix + ' ')) {
      const match = new RegExp('^' + prefix.split(' ').map(part => part.replaceAll('е','[её]')).join('\\s+') + '(?:\\s+|$)','iu').exec(text.trim());
      return {command,arg:text.trim().slice(match?.[0].length ?? prefix.length).trim()};
    }
  }
  return undefined;
}

export function punishment(arg:string, now = Date.now()) {
  const match = /^(\d{1,5})([мчдmhd])(?:\s+|$)/iu.exec(arg.trim());
  if (!match) return {until:0,reason:arg.trim().slice(0,250)};
  const factor = {м:60,ч:3600,д:86400,m:60,h:3600,d:86400}[match[2].toLowerCase()] ?? 0;
  const seconds = Number(match[1]) * factor;
  if (seconds < 60 || seconds > 365 * 86400) throw new Error('duration_out_of_range');
  return {until:Math.floor(now/1000) + seconds,reason:arg.trim().slice(match[0].length).slice(0,250)};
}

const sections: Record<string,[string,(keyof Group)[]]> = {
  main:['Основные настройки',['manager']],
  moderation:['Модерация',['penalty','penaltyMinutes']],
  spam:['Антиспам',['spam','repeats']],
  flood:['Антифлуд',['flood','mentions']],
  raid:['Антирейд',['raid']],
  filters:['Фильтры',['links','words','exceptions']],
  warnings:['Предупреждения',['warnLimit']],
  greet:['Приветствие',['welcome','goodbye']],
  rules:['Правила',['rules']],
  verify:['Верификация',['verify']],
  rp:['RP-команды',['rp','rpOff','rpSeconds']],
  education:['ИИ-помощник',['education']],
  replies:['Автоответы',['replies']],
  stats:['Статистика',[]],
  log:['Журнал модерации',[]],
};
const labels: Partial<Record<keyof Group,string>> = {
  education:'Обращения к ИИ',rp:'RP включён',manager:'Модерация включена',rules:'Текст правил',
  welcome:'Приветствие',goodbye:'Прощание',verify:'Проверка новых участников',
  raid:'Входов за 15 секунд до антирейда (0 — выкл.)',spam:'Эвристика рекламного спама',
  flood:'Сообщений за 10 секунд (0 — выкл.)',repeats:'Повторов за 30 секунд (0 — выкл.)',
  mentions:'Допустимо упоминаний (0 — выкл.)',links:'Фильтр ссылок',words:'Запрещённые слова',
  exceptions:'Исключения по Telegram ID',warnLimit:'Лимит предупреждений (0 — выкл.)',
  penalty:'Действие (none, mute, ban)',penaltyMinutes:'Срок наказания, мин.',
  rpSeconds:'Антифлуд RP, сек.',rpOff:'Отключённые RP-команды',replies:'Автоответы / пользовательские команды',
};
const protectedMember = (status:string) => status === 'creator' || status === 'administrator';
const verificationPrefix = 'gv:';
type Pending = {chat:number; actor:number; until:number; run:(ctx:Context)=>Promise<void>};
type Edit = {key:keyof Group; until:number};
type Recent = {at:number; text:string};

export function createManager(store: ModuleManager) {
  const db = store.db;
  const pending = new Map<string,Pending>(), edits = new Map<string,Edit>();
  const recent = new Map<string,Recent[]>(), joins = new Map<number,number[]>();
  const warnings = new Map<string,number>();
  const scope = (ctx:Context) => ctx.chat!.id + ':' + ctx.from!.id;
  function bounded<K,V>(map:Map<K,V>,key:K,value:V,cap=3000) {
    if (!map.has(key) && map.size >= cap) map.delete(map.keys().next().value!);
    map.set(key,value);
  }
  async function confirmation(ctx:Context,label:string,work:Pending['run']) {
    const id = randomBytes(12).toString('hex');
    for (const [key,item] of pending) if (item.until < Date.now()) pending.delete(key);
    bounded(pending,id,{chat:ctx.chat!.id,actor:ctx.from!.id,until:Date.now()+120000,run:work});
    await ctx.reply(label + '\nПодтвердите действие в течение двух минут.',
      {reply_markup:new InlineKeyboard().text('Подтвердить','gm:confirm:' + id)});
  }
  async function panel(ctx:Context, section?:string) {
    const k = new InlineKeyboard();
    const chat = ctx.chat!.id;
    let title = 'BASTION MANAGER', body = '';
    if (section && Object.hasOwn(sections,section)) {
      const [name,keys] = sections[section], group = store.load(chat);
      title += ' · ' + name;
      for (const key of keys) {
        const value = group[key];
        const summary = typeof value === 'boolean' ? (value ? ' · вкл.' : ' · выкл.')
          : typeof value === 'number' ? ' · ' + value : '';
        k.text((labels[key] ?? key) + summary,'gm:edit:' + key).row();
      }
      if (section === 'main') body = 'Глобальный выключатель любого модуля имеет приоритет.';
      if (section === 'rp') body = 'Текст группы: /rpedit команда | {from} … {to} | второй вариант. GIF — ответьте /rpgif команда на анимацию.';
      if (section === 'stats') body = stats(chat) + '\n' + rpStats(chat);
      if (section === 'log') body = db.prepare('SELECT actor,target,action,reason,at FROM group_log WHERE chat=? ORDER BY id DESC LIMIT 10').all(chat)
        .map(row => new Date(Number(row.at)).toISOString().slice(0,16).replace('T',' ') + ' · ' + row.action + ' · ' + row.actor + ' → ' + row.target + ' ' + String(row.reason).slice(0,90)).join('\n') || 'Записей пока нет.';
      k.text('Назад','gm:panel');
    } else {
      for (const [key,[name]] of Object.entries(sections)) k.text(name,'gm:section:' + key).row();
    }
    const message = '<b>' + escapeHtml(title) + '</b>' + (body ? '\n\n' + escapeHtml(body) : '');
    if (ctx.callbackQuery) await ctx.editMessageText(message,{parse_mode:'HTML',reply_markup:k});
    else await ctx.reply(message,{parse_mode:'HTML',reply_markup:k});
  }
  function stats(chat:number) {
    const row = db.prepare('SELECT count(*) AS users,coalesce(sum(total),0) AS messages FROM group_members WHERE chat=?').get(chat);
    return 'Наблюдаемые участники: ' + row?.users + '\nСообщения: ' + row?.messages;
  }
  function rpStats(chat:number) {
    const rows = db.prepare('SELECT command,count FROM group_rp_stats WHERE chat=? ORDER BY count DESC LIMIT 10').all(chat);
    return rows.length ? 'RP:\n' + rows.map(row => row.command + ': ' + row.count).join('\n') : 'RP: взаимодействий пока нет.';
  }
  async function apply(ctx:Context,chat:number,id:number,action:string,until:number) {
    if (action === 'ban' || action === 'kick') {
      await ctx.api.banChatMember(chat,id,until ? {until_date:until} : {});
      if (action === 'kick') await ctx.api.unbanChatMember(chat,id,{only_if_banned:true});
    } else if (action === 'unban') await ctx.api.unbanChatMember(chat,id,{only_if_banned:true});
    else if (action === 'mute') await ctx.api.restrictChatMember(chat,id,{can_send_messages:false},
      {use_independent_chat_permissions:true,...(until ? {until_date:until} : {})});
    else if (action === 'unmute') {
      const info = await ctx.api.getChat(chat);
      if (info.type !== 'supergroup') throw new Error('supergroup_required');
      // Clear the individual restriction; the chat's own default permissions still apply.
      await ctx.api.restrictChatMember(chat,id,{
        can_send_messages:true,can_send_audios:true,can_send_documents:true,can_send_photos:true,
        can_send_videos:true,can_send_video_notes:true,can_send_voice_notes:true,can_send_polls:true,
        can_send_other_messages:true,can_add_web_page_previews:true,can_change_info:true,
        can_invite_users:true,can_pin_messages:true,can_manage_topics:true,
      },{use_independent_chat_permissions:true});
    }
  }
  async function warn(ctx:Context,id:number,actor:number,reason:string) {
    const chat = ctx.chat!.id, settings = store.load(chat);
    db.prepare('INSERT INTO group_warns(chat,user,actor,reason,at) VALUES (?,?,?,?,?)').run(chat,id,actor,reason,Date.now());
    store.log(chat,actor,id,'warn',reason);
    const count = Number(db.prepare('SELECT count(*) AS n FROM group_warns WHERE chat=? AND user=?').get(chat,id)?.n);
    if (settings.warnLimit && count >= settings.warnLimit && settings.penalty !== 'none' && await botRight(ctx,'can_restrict_members')) {
      const current = await ctx.api.getChatMember(chat,id).catch(() => undefined);
      if (current && !protectedMember(current.status) && activeMember(current) && !current.user.is_bot &&
          (settings.penalty !== 'mute' || ctx.chat!.type === 'supergroup')) {
        await apply(ctx,chat,id,settings.penalty,Math.floor(Date.now()/1000)+settings.penaltyMinutes*60);
        store.log(chat,0,id,'limit_' + settings.penalty,'warn_limit');
        db.prepare('DELETE FROM group_warns WHERE chat=? AND user=?').run(chat,id);
      }
    }
    return count;
  }
  async function moderate(ctx:Context,command:string,arg:string) {
    const right = rights(command), chat = ctx.chat!.id, actor = ctx.from!.id;
    const sendsModeration = !['warn','unwarn','warns'].includes(command);
    if (!await allowed(ctx,right,sendsModeration)) {
      await ctx.reply('Недостаточно прав Telegram у вас или бота.');
      return;
    }
    if (['del','purge','pin','unpin'].includes(command)) {
      const message = ctx.message?.reply_to_message?.message_id;
      const end = ctx.message?.message_id;
      if (!message || !end) { await ctx.reply('Ответьте на сообщение.'); return; }
      if (command === 'pin') {
        await ctx.api.pinChatMessage(chat,message,{disable_notification:true});
        store.log(chat,actor,0,command);
        return;
      }
      if (command === 'unpin') {
        await ctx.api.unpinChatMessage(chat,message);
        store.log(chat,actor,0,command);
        return;
      }
      if (command === 'purge' && ctx.message?.is_topic_message) {
        await ctx.reply('В теме удаляйте отдельные сообщения командой /del.');
        return;
      }
      const count = command === 'del' ? 1 : end - message;
      if (count < 1 || count > 100) { await ctx.reply('Выберите диапазон от 1 до 100 сообщений.'); return; }
      await confirmation(ctx,'Удалить сообщения: ' + count + '?',async confirmed => {
        if (!store.enabled(chat,'manager') || !await allowed(confirmed,right,true)) return;
        const ids = Array.from({length:count},(_,index) => message+index);
        await confirmed.api.deleteMessages(chat,ids);
        store.log(chat,actor,0,command,'message IDs ' + message + '–' + (message+count-1));
        await confirmed.reply('Запрос на удаление выполнен.');
      });
      return;
    }
    const selected = await target(ctx,store,arg,command === 'unban');
    const member = selected.member;
    if (!member || member.membership.user.is_bot) { await ctx.reply('Ответьте участнику или укажите его известный @username.'); return; }
    if (protectedMember(member.membership.status) || member.id === actor) { await ctx.reply('Этот участник защищён от действия.'); return; }
    if (['mute','unmute'].includes(command) && ctx.chat!.type !== 'supergroup') {
      await ctx.reply('Ограничение сообщений доступно в супергруппе.'); return;
    }
    if (command === 'warns') {
      const rows = db.prepare('SELECT reason FROM group_warns WHERE chat=? AND user=? ORDER BY id DESC LIMIT 10').all(chat,member.id);
      await ctx.reply('Предупреждения: ' + (rows.map(row => String(row.reason || 'без причины')).join(' · ') || 'нет'));
      return;
    }
    const period = punishment(selected.rest);
    if (command === 'warn') {
      const count = await warn(ctx,member.id,actor,selected.rest);
      await ctx.reply('Предупреждение записано · ' + count);
      return;
    }
    if (command === 'unwarn') {
      db.prepare('DELETE FROM group_warns WHERE id=(SELECT id FROM group_warns WHERE chat=? AND user=? ORDER BY id DESC LIMIT 1)').run(chat,member.id);
      store.log(chat,actor,member.id,'unwarn',period.reason);
      await ctx.reply('Последнее предупреждение снято, если оно было.');
      return;
    }
    const action = async (confirmed:Context) => {
      if (!store.enabled(chat,'manager') || !await allowed(confirmed,right,true)) return;
      const current = await confirmed.api.getChatMember(chat,member.id).catch(() => undefined);
      if (!current || protectedMember(current.status) || (command !== 'unban' && !activeMember(current))) return;
      const until = period.until && period.until - Math.floor(Date.now()/1000) < 31 ? 0 : period.until;
      if (period.until && !until) { await confirmed.reply('Срок наказания уже истёк.'); return; }
      await apply(confirmed,chat,member.id,command,command === 'kick' ? 0 : until);
      store.log(chat,actor,member.id,command,(until ? 'до ' + new Date(until * 1000).toISOString() + ' · ' : '') + period.reason);
      await confirmed.reply('Действие выполнено.');
    };
    if (['ban','mute','kick'].includes(command)) await confirmation(ctx,'Применить «' + command + '» к ' + member.label + '?',action);
    else await action(ctx);
  }
  async function edit(ctx:Context,text:string) {
    const state = edits.get(scope(ctx));
    if (!state || state.until < Date.now() || text.startsWith('/')) return false;
    edits.delete(scope(ctx));
    if (!await allowed(ctx)) return true;
    const {key} = state, chat = ctx.chat!.id;
    if (key !== 'manager' && !store.enabled(chat,'manager')) return true;
    let value: unknown = text === '-' ? '' : text;
    if (['raid','mentions','flood','repeats','warnLimit','rpSeconds','penaltyMinutes'].includes(key)) value = /^\d+$/.test(text) ? Number(text) : null;
    if (['words','rpOff'].includes(key)) value = text === '-' ? [] : text.split(',').map(normalize).filter(Boolean);
    if (key === 'exceptions') value = text === '-' ? [] : text.split(',').map(id => /^\d+$/.test(id.trim()) ? Number(id) : null);
    if (key === 'replies') {
      const separator = text.indexOf('|');
      if (separator <= 0) { await ctx.reply('Формат: команда | ответ. Для удаления: команда | -'); return true; }
      const trigger = normalize(text.slice(0,separator)), reply = text.slice(separator+1).trim();
      const old = store.load(chat).replies;
      if (!trigger || trigger.length > 80 || reply.length > 800 || Object.keys(old).length >= 100 && !Object.hasOwn(old,trigger) ||
          ['__proto__','constructor','prototype'].includes(trigger)) { await ctx.reply('Команда или ответ слишком длинные.'); return true; }
      const next = Object.fromEntries(Object.entries(old).filter(([candidate]) => candidate !== trigger));
      if (reply !== '-') next[trigger] = reply;
      value = next;
    }
    const test = groupSchema.safeParse({...store.load(chat),[key]:value});
    if (!test.success) { await ctx.reply('Недопустимое значение. Откройте настройку и повторите.'); return true; }
    store.save(chat,{[key]:value});
    store.log(chat,ctx.from!.id,0,'setting_' + key);
    await ctx.reply('Настройка сохранена.');
    return true;
  }
  async function rpEdit(ctx:Context,command:string,arg:string) {
    if (!await allowed(ctx) || !store.globallyEnabled('rp')) return;
    const chat = ctx.chat!.id;
    const name = normalize(arg.split('|')[0]);
    if (!/^[\p{L}\p{M} -]{1,60}$/u.test(name)) { await ctx.reply('Укажите название RP-команды (1–60 букв, пробелы или дефисы).'); return; }
    const old = db.prepare('SELECT templates,gifs FROM group_rp_commands WHERE chat=? AND command=?').get(chat,name);
    if (!old && Number(db.prepare('SELECT count(*) AS n FROM group_rp_commands WHERE chat=?').get(chat)?.n) >= 100) return;
    if (command === 'rpedit') {
      const variants = arg.split('|').slice(1).map(text => text.trim());
      if (variants.length < 1 || variants.length > 8 || variants.some(template => !safeRpTemplate(template))) {
        await ctx.reply('Укажите 1–8 подходящих школьной аудитории шаблонов с {from} и {to}, разделяя их через |.');
        return;
      }
      db.prepare('INSERT OR REPLACE INTO group_rp_commands VALUES (?,?,?,?)').run(chat,name,JSON.stringify(variants),String(old?.gifs ?? '[]'));
    } else {
      const animation = ctx.message?.reply_to_message?.animation;
      const preset = Object.hasOwn(rpActions,name) ? rpActions[name as keyof typeof rpActions] : undefined;
      if (!animation || (!old && !preset)) { await ctx.reply('Ответьте на безопасную GIF-анимацию и укажите существующую RP-команду.'); return; }
      const gifs: string[] = old ? JSON.parse(String(old.gifs)) : [];
      const templates = old?.templates ?? JSON.stringify(preset!.slice(1).map(verb => '{from} ' + verb + ' {to}.'));
      db.prepare('INSERT OR REPLACE INTO group_rp_commands VALUES (?,?,?,?)').run(chat,name,String(templates),JSON.stringify([...new Set([animation.file_id,...gifs])].slice(0,8)));
    }
    store.log(chat,ctx.from!.id,0,command,name);
    await ctx.reply('RP-команда обновлена.');
  }
  async function filter(ctx:Context,text:string) {
    const chat = ctx.chat!.id, id = ctx.from!.id, settings = store.load(chat);
    if (!store.enabled(chat,'manager') || settings.exceptions.includes(id)) return false;
    const { flood,repeats,links,spam,mentions,words } = settings;
    if (!flood && !repeats && !links && !spam && !mentions && !words.length) return false;
    const now = Date.now(), key = scope(ctx), normalized = normalize(text).slice(0,2000);
    const history = (recent.get(key) ?? []).filter(entry => now-entry.at < 30000);
    history.push({at:now,text:normalized});
    bounded(recent,key,history.slice(-52));
    const entities = ctx.message?.entities ?? ctx.message?.caption_entities ?? [];
    const urls = entities.filter(entity => entity.type === 'url' || entity.type === 'text_link').length;
    const tags = entities.filter(entity => entity.type === 'mention' || entity.type === 'text_mention').length;
    const tokens: string[] = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
    const reason = links && urls ? 'links'
      : mentions && tags > mentions ? 'mentions'
      : words.some(word => word.includes(' ') ? (' ' + tokens.join(' ') + ' ').includes(' ' + word + ' ') : tokens.includes(word)) ? 'words'
      : spam && (urls >= 3 || (urls >= 1 && /заработок|промокод|cashback|выигрыш/iu.test(normalized))) ? 'spam'
      : flood && history.filter(entry => now-entry.at < 10000).length > flood ? 'flood'
      : repeats && normalized.length > 3 && history.filter(entry => entry.text === normalized).length > repeats ? 'repeat' : '';
    if (!reason) return false;
    const member = await ctx.api.getChatMember(chat,id).catch(() => undefined);
    // Fail open on identity uncertainty to avoid automatically punishing a moderator.
    if (!member || protectedMember(member.status) || member.user.is_bot || !await botRight(ctx,'can_delete_messages')) return false;
    await ctx.deleteMessage();
    store.log(chat,0,id,'filter_' + reason);
    if (now-(warnings.get(key) ?? 0) > 30000) {
      bounded(warnings,key,now);
      await warn(ctx,id,0,'Автофильтр: ' + reason);
      await ctx.reply('Сообщение удалено фильтром. Правила группы: /rules.');
    }
    return true;
  }
  async function membership(ctx:Context) {
    const chat = ctx.chat!.id, settings = store.load(chat);
    const departed = ctx.message?.left_chat_member;
    if (departed) {
      db.prepare('UPDATE group_members SET active=0 WHERE chat=? AND user=?').run(chat,departed.id);
      db.prepare('DELETE FROM group_verify WHERE chat=? AND user=?').run(chat,departed.id);
      if (store.enabled(chat,'manager') && !departed.is_bot && settings.goodbye) await ctx.reply(settings.goodbye.replaceAll('{name}',departed.first_name));
    }
    if (!store.enabled(chat,'manager')) return;
    for (const member of ctx.message?.new_chat_members ?? []) {
      if (member.is_bot) continue;
      store.observe(chat,member);
      const now = Date.now(), current = (joins.get(chat) ?? []).filter(at => now-at < 15000);
      current.push(now);
      bounded(joins,chat,current.slice(-101),1000);
      if (settings.verify || (settings.raid && current.length >= settings.raid)) {
        const nonce = randomBytes(12).toString('hex');
        const status = await ctx.api.getChatMember(chat,member.id).catch(() => undefined);
        const restricted = ctx.chat?.type === 'supergroup' && status?.status === 'member' &&
          await botRight(ctx,'can_restrict_members');
        const expires = now+600000;
        if (restricted) await apply(ctx,chat,member.id,'mute',Math.floor(expires/1000));
        db.prepare('INSERT OR REPLACE INTO group_verify VALUES (?,?,?,?,?)').run(chat,member.id,nonce,expires,Number(restricted));
        await ctx.reply((settings.welcome || 'Подтвердите участие, {name}.').replaceAll('{name}',member.first_name),
          { reply_markup:new InlineKeyboard().text('Подтвердить участие',verificationPrefix + nonce) });
      } else if (settings.welcome) await ctx.reply(settings.welcome.replaceAll('{name}',member.first_name));
    }
  }

  return {
    parse: parseGroupCommand, filter, membership, edit,
    async callback(ctx:Context,data:string) {
      const chat = ctx.chat!.id, actor = ctx.from!.id;
      if (data.startsWith(verificationPrefix)) {
        const row = db.prepare('SELECT * FROM group_verify WHERE chat=? AND user=? AND token=?').get(chat,actor,data.slice(3));
        if (!row || Number(row.expires) <= Date.now() || !store.enabled(chat,'manager')) {
          await ctx.answerCallbackQuery({text:'Подтверждение недоступно.'});
          return;
        }
        if (row.restricted) {
          const status = await ctx.api.getChatMember(chat,actor).catch(() => undefined);
          if (!await botRight(ctx,'can_restrict_members') || !status || status.status !== 'restricted' ||
              Math.abs(status.until_date*1000 - Number(row.expires)) > 1500) {
            await ctx.answerCallbackQuery({text:'Ограничение изменено. Обратитесь к администратору.'});
            return;
          }
          await apply(ctx,chat,actor,'unmute',0);
        }
        db.prepare('DELETE FROM group_verify WHERE chat=? AND user=?').run(chat,actor);
        store.log(chat,actor,actor,'verified');
        await ctx.answerCallbackQuery({text:'Участие подтверждено.'});
        return;
      }
      const [,action,arg] = data.split(':');
      if (action === 'confirm') {
        const state = pending.get(arg);
        if (!state || state.chat !== chat || state.actor !== actor || state.until <= Date.now()) {
          await ctx.answerCallbackQuery({text:'Это подтверждение вам недоступно.'});
          return;
        }
        pending.delete(arg);
        await ctx.answerCallbackQuery();
        await state.run(ctx);
        return;
      }
      if (!await allowed(ctx)) {
        await ctx.answerCallbackQuery({text:'Требуются права администратора Telegram.'});
        return;
      }
      await ctx.answerCallbackQuery();
      if (action === 'panel') return panel(ctx);
      if (action === 'section') return panel(ctx,arg);
      if (action !== 'edit' || !Object.hasOwn(labels,arg)) return;
      const key = arg as keyof Group;
      if (!store.enabled(chat,'manager') && !['manager','rp','education'].includes(key)) return;
      const value = store.load(chat)[key];
      if (typeof value === 'boolean') {
        store.save(chat,{[key]:!value});
        store.log(chat,actor,0,'setting_' + key);
        const section = Object.keys(sections).find(id => sections[id][1].includes(key));
        try { await panel(ctx,section); } catch { await ctx.reply('Настройка сохранена.'); }
      } else {
        bounded(edits,scope(ctx),{key,until:Date.now()+120000});
        await ctx.reply((labels[key] ?? key) + '. Пришлите значение в течение двух минут. Для отмены — /cancel.' +
          (['words','exceptions','rpOff'].includes(key) ? ' Разделяйте значения запятыми. Дефис очищает список.' : ''));
      }
    },
    async handle(ctx:Context,command:string,arg:string) {
      const chat = ctx.chat!.id, group = store.load(chat);
      if (command === 'cancel') { edits.delete(scope(ctx)); return; }
      if (command === 'settings') {
        if (await allowed(ctx)) await panel(ctx);
        else await ctx.reply('Настройки доступны администраторам Telegram.');
        return;
      }
      if (!store.enabled(chat,'manager')) return;
      if (mod.has(command)) return moderate(ctx,command,arg);
      if (command === 'rpedit' || command === 'rpgif') return rpEdit(ctx,command,arg);
      if (command === 'rules') { await ctx.reply(group.rules || 'Правила группы ещё не заданы.'); return; }
      if (command === 'info') {
        const who = arg || ctx.message?.reply_to_message ? (await target(ctx,store,arg)).member : undefined;
        if (who) await ctx.reply(mention(who.id,who.label) + ' · ' + escapeHtml(who.membership.status),{parse_mode:'HTML'});
        else await ctx.reply('BASTION AI · ' + ('title' in ctx.chat! ? ctx.chat!.title : '') + '\nEducation: ' + Number(store.enabled(chat,'education')) + ' · RP: ' + Number(store.enabled(chat,'rp')));
        return;
      }
      if (command === 'stats') { await ctx.reply(stats(chat) + '\n' + rpStats(chat)); return; }
      if (command === 'top') {
        const top = db.prepare('SELECT user,label,total FROM group_members WHERE chat=? AND active=1 AND total>0 ORDER BY total DESC,user LIMIT 10').all(chat);
        await ctx.reply(top.map((row,index) => (index+1) + '. ' + mention(Number(row.user),String(row.label)) + ' · ' + row.total).join('\n') || 'Список пока пуст.',{parse_mode:'HTML'});
        return;
      }
      if (command === 'help') await ctx.reply('BASTION MANAGER\n/rules · /info · /stats · /top · /settings\n/ban · /unban · /mute · /unmute · /kick · /warn · /unwarn · /warns · /del · /purge · /pin · /unpin\nУкажите @username или ответьте на сообщение. Срок ограничения: 30м, 2ч, 7д.');
    },
  };
}
