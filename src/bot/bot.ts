import { randomBytes } from 'node:crypto';
import { InputFile, type Bot, type Context, type InlineKeyboard } from 'grammy';
import type { Logger } from 'pino';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { botDisplayName, UI } from './ui.js';
import { installAdmin } from '../admin/control.js';
import type { Accounts } from '../admin/accounts.js';
import type { configuration } from '../config/env.js';
import type { AIProvider, Message, Mode, Model } from '../providers/providers.js';
import { ProviderError } from '../providers/providers.js';
import { OAuthError } from '../providers/plan-oauth.js';
import type { ModelRule } from '../security/model-allowlist.js';
import { installGroupModules } from '../modules/router.js';
import { ModuleManager } from '../modules/store.js';
import { Access, authorizeMode } from '../security/access.js';
import { escapeHtml, telegramText, type Renderer } from '../services/rendering/render.js';
import { formats, inferSubject, Prompts } from '../services/prompts/prompts.js';
import type { WorkQueue } from '../services/queue/queue.js';
import { InferenceQueue, type GroupTask, type PrivateTask, type Queued } from '../services/queue/inference.js';
import { downloadFile } from '../services/documents/input.js';

export type User = Record<string, unknown> & {
  id: number; name: string; grade: number; language: string; country: string; curriculum: string;
  format: typeof formats[number]; detail: string; stage: number; model: string; mode: Mode;
  blocked: number; role: string; active_dialog: number | null;
};
type Dialog = { id: number; model: string; title: string; master: string; account: string };
type Format = typeof formats[number];
type OutputFormat = Exclude<Format, 'auto'>;
export type App = {
  bot: Bot; db: DatabaseSync; config: ReturnType<typeof configuration>; provider: AIProvider; modelRules: ModelRule[];
  rendering: Renderer; requests: WorkQueue; renders: WorkQueue; accounts?: Accounts; log: Logger;
};
const onboarding = [
  ['name', 'Как к вам обращаться?', 'What should we call you?'],
  ['grade', 'В каком классе вы учитесь?', 'What grade are you in?'],
  ['country', 'Страна обучения', 'Country of study'],
  ['curriculum', 'Учебная программа', 'Curriculum'],
  ['language', 'Язык программы и ответов', 'Interface and response language'],
  ['format', 'Формат ответа', 'Answer format'],
  ['detail', 'Подробность ответа', 'Answer detail'],
] as const;
const formatLabels: Record<Format, [string, string]> = {
  auto: ['Авто','Auto'], text: ['Текст','Text'], photo: ['Фото','Image'], pdf: ['PDF','PDF'],
  presentation: ['Презентация','Slides'],
};
const validAuto = z.object({ format: z.enum(['text','photo','pdf','presentation']), content: z.string().min(1).max(18000) });
const clean = (value: string, maximum = 70) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maximum);
const modeLabels: Record<Mode, string> = { instant: 'Instant', medium: 'Medium', auto: 'Auto', high: 'High', extra: 'Extra High' };
export function installBot(app: App) {
  const { bot, config, db, provider, rendering, requests, renders, accounts, log, modelRules } = app;
  const profiles = new Prompts(db);
  const rename = new Map<number, number>();
  const deletion = new Map<number, { nonce: string; until: number; scope: 'profile' | 'history' }>();
  const dialogDeletion = new Map<number, { id: number; nonce: string; until: number }>();
  const catalogChoices = new Map<number, { account?: string; models: Model[] }>();
  const get = (key: string) => (db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined)?.value;
  const setting = (key: string, value: string) => db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  const ui = new UI(config.CUSTOM_EMOJI === 'true', icon => get('icon:' + icon),icon => get('button:label:' + icon));
  const user = (id: number) => db.prepare('SELECT * FROM users WHERE id=?').get(id) as User | undefined;
  const access = new Access(db, config.ownerId);
  const modules = new ModuleManager(db);
  const inference = new InferenceQueue(db, requests);
  const savedLimit = Number(get('ai_concurrency'));
  if (Number.isInteger(savedLimit) && savedLimit >= 1 && savedLimit <= 5) requests.setLimit(savedLimit);
  const groups = installGroupModules(app, access, modules, inference);
  const admin = (id: number) => access.isStaff(id);
  const dialog = (owner: number, id: number) => db.prepare('SELECT * FROM dialogs WHERE owner=? AND id=?').get(owner, id) as Dialog | undefined;
  const tr = (u: User, ru: string, en: string) => u.language === 'en' ? en : ru;
  const limits = (key: string, fallback: number) => {
    const value = Number(get(key));
    return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
  };
  const button = (k: InlineKeyboard, label: string, data: string, icon?: string) =>
    ui.button(k, label, data, icon);
  const back = (k: InlineKeyboard, u: User, to = 'menu') => button(k.row(), tr(u, 'Назад', 'Back'), to, 'back');
  const profileLine = (u: User) =>
    [u.name, u.grade ? tr(u, 'Класс ', 'Grade ') + u.grade : '', u.country, u.curriculum, u.language.toUpperCase()].filter(Boolean).map(escapeHtml).join(' · ');
  const brand = () => ui.brand(get('brand') || botDisplayName, get('slogan') || 'Fortress of Knowledge');

  async function catalog(u: User, signal?: AbortSignal) {
    inference.assertProviderReady();
    const account = accounts?.active(u.id);
    const allowed = await provider.catalog(u.id, account, signal);
    const configured = (get('allowed_models') ?? '').split(',').map(value => value.trim()).filter(Boolean);
    const results = allowed.filter(model => !configured.length || configured.includes(model.id));
    return {
      account, models: results.map(model => ({
        ...model, label: modelRules.find(rule => rule.id === model.id)?.label ?? model.label,
      })),
    };
  }
  async function menu(ctx: Context, u: User) {
    const keys = ui.keyboard();
    button(keys, tr(u, 'Новый диалог', 'New conversation'), 'new', 'new');
    button(keys.row(), tr(u, 'Формат', 'Format'), 'formats', 'text');
    button(keys, tr(u, 'Модель и режим', 'Model and mode'), 'models', 'model');
    button(keys.row(), tr(u, 'Мои диалоги', 'History'), 'history', 'history');
    button(keys, tr(u, 'Профиль', 'Profile'), 'profile', 'profile');
    button(keys.row(), tr(u, 'Настройки', 'Settings'), 'settings', 'settings');
    button(keys, tr(u, 'Язык', 'Language'), 'lang', 'language');
    button(keys.row(), tr(u, 'Поддержка', 'Support'), 'help', 'support');
    if (access.isOwner(u.id)) button(keys, 'OWNER EDITION', 'adm:owner', 'admin');
    if (admin(u.id)) button(keys, get('control_name') || 'Bastion Control', 'adm', 'admin');
    const visibleModel = modelRules.find(rule => rule.id === u.model);
    let visibleMode: Mode = u.mode;
    try {
      authorizeMode(u.mode, effort => access.allowsEffort(u.id, effort) && Boolean(visibleModel?.levels?.includes(effort)));
    } catch { visibleMode = 'instant'; }
    const preferences = [
      formatLabels[u.format][u.language === 'en' ? 1 : 0],
      visibleModel ? (visibleModel.label || visibleModel.id) : tr(u, 'Модель по умолчанию', 'Default model'),
      modeLabels[visibleMode],
    ];
    await ui.show(ctx, brand() + '\n\n' + profileLine(u) + '\n' + preferences.map(escapeHtml).join('  ·  ') +
      (get('welcome') ? '\n\n' + escapeHtml(get('welcome')!) : ''), keys);
  }
  async function register(ctx: Context, u: User) {
    if (u.stage < 0) return ui.show(ctx,tr(u,'Анкета приостановлена. Продолжить: /start','Registration paused. Resume with /start.'));
    const item = onboarding[u.stage];
    if (!item) return menu(ctx, u);
    const k = ui.keyboard();
    const [field, ru, en] = item;
    if (field === 'grade') for (let grade = 1; grade <= 11; grade++) {
      if (grade > 1 && (grade - 1) % 4 === 0) k.row();
      button(k, String(grade), 'regv:' + grade);
    }
    const choices = field === 'language' ? [['ru','Русский'],['en','English']]
      : field === 'format' ? formats.map(format => [format, formatLabels[format][u.language === 'en' ? 1 : 0]])
      : field === 'detail' ? [['brief',tr(u,'Кратко','Concise')],['standard',tr(u,'Обычно','Standard')],['deep',tr(u,'Подробно','Detailed')]] : [];
    for (const [value, label] of choices) button(k.row(), label, 'regv:' + value);
    if (u.stage > 0) button(k.row(), tr(u,'Назад','Back'), 'regback');
    if (field !== 'grade') button(k, tr(u,'Пропустить','Skip'), 'regskip');
    button(k.row(), tr(u,'Отмена','Cancel'), 'regcancel');
    await ui.show(ctx, brand() + '\n\n<b>' + escapeHtml(tr(u, ru, en)) + '</b>\n' +
      tr(u, 'Шаг ', 'Step ') + (u.stage + 1) + '/' + onboarding.length, k);
  }
  async function acceptProfile(ctx: Context, u: User, input: string, skip = false) {
    const field = onboarding[u.stage]?.[0];
    if (!field) return;
    let value: string | number = clean(input);
    if (skip) {
      if (field === 'grade') return register(ctx, u);
      value = field === 'name' ? tr(u,'Ученик','Student') : u[field];
    } else if (field === 'grade') {
      value = Number(value);
      if (!Number.isInteger(value) || value < 1 || value > 11) return register(ctx, u);
    } else if (!value || (field === 'language' && !['ru','en'].includes(value)) ||
      (field === 'format' && !formats.includes(value as Format)) ||
      (field === 'detail' && !['brief','standard','deep'].includes(value))) return register(ctx, u);
    db.prepare('UPDATE users SET ' + field + '=?,stage=stage+1 WHERE id=? AND stage=?').run(value, u.id, u.stage);
    await register(ctx, user(u.id)!);
  }
  function newDialog(u: User, title = tr(u, 'Новый диалог', 'New conversation'), model = '', account = '', select = true) {
    const now = Date.now();
    const master = profiles.master(u);
    const sequence = db.prepare(`INSERT INTO settings(key,value)
      VALUES ('dialog_sequence',(SELECT coalesce(max(id),0)+1 FROM dialogs))
      ON CONFLICT(key) DO UPDATE SET value=max(CAST(settings.value AS INTEGER),(SELECT coalesce(max(id),0) FROM dialogs))+1
      RETURNING value`).get();
    const id = Number(sequence?.value);
    db.prepare(`INSERT INTO dialogs(id,owner,title,master,version,model,account,created,updated)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id,u.id,title,master.text,master.version,model,account,now,now);
    if (select) db.prepare('UPDATE users SET active_dialog=? WHERE id=?').run(id, u.id);
    return dialog(u.id, id)!;
  }
  async function history(ctx: Context, u: User, offset = 0) {
    const rows = db.prepare('SELECT id,title FROM dialogs WHERE owner=? ORDER BY updated DESC LIMIT 9 OFFSET ?')
      .all(u.id, offset * 8) as { id: number; title: string }[];
    const k = ui.keyboard();
    for (const row of rows.slice(0,8)) button(k.row(), row.title, 'd:' + row.id, 'history');
    if (offset > 0) button(k.row(), '‹', 'h:' + (offset - 1));
    if (rows.length === 9) button(k, '›', 'h:' + (offset + 1));
    await ui.show(ctx, '<b>' + tr(u,'Мои диалоги','Conversations') + '</b>\n' + (!rows.length ? tr(u,'История пока пуста.','No conversations yet.') : ''), back(k, u));
  }
  async function showDialog(ctx: Context, u: User, id: number) {
    const selected = dialog(u.id, id);
    if (!selected) return menu(ctx, u);
    const messages = db.prepare('SELECT role,content FROM messages WHERE dialog=? ORDER BY id DESC LIMIT 6')
      .all(id).reverse() as Message[];
    const k = ui.keyboard();
    button(k, tr(u,'Продолжить','Continue'), 'use:' + id, 'new');
    button(k.row(), tr(u,'Переименовать','Rename'), 'rename:' + id, 'edit');
    button(k, tr(u,'Удалить','Delete'), 'delq:' + id, 'delete');
    await ui.show(ctx, '<b>' + escapeHtml(selected.title) + '</b>\n\n' + messages.map(message =>
      '<b>' + (message.role === 'user' ? escapeHtml(u.name) : escapeHtml(get('assistant') || 'Sebastian')) +
      '</b>  ' + escapeHtml(message.content.slice(0, 330))).join('\n\n'), back(k, u, 'history'));
  }
  async function settings(ctx: Context, u: User, section: string) {
    const keys = ui.keyboard();
    if (section === 'formats') {
      for (const value of formats) button(keys.row(), formatLabels[value][u.language === 'en' ? 1 : 0], 'fmt:' + value, value);
    } else if (section === 'lang') {
      button(keys, 'Русский', 'lang:ru', 'language');
      button(keys, 'English', 'lang:en', 'language');
    } else if (section === 'models') {
      try {
        const discovered = await catalog(u);
        catalogChoices.set(u.id, discovered);
        for (const [index, model] of discovered.models.slice(0, 30).entries()) button(keys.row(), clean(model.label), 'model:' + index, 'model');
      } catch (error) {
        inference.noteProviderError(error);
        return ui.show(ctx, tr(u, 'Каталог моделей недоступен. Проверьте подключение.', 'Model catalog unavailable. Check your connection.'), back(keys, u));
      }
      const levels = modelRules.find(rule => rule.id === u.model)?.levels ?? [];
      const modes: Mode[] = ['instant'];
      if (levels.includes('medium') && access.allowsEffort(u.id, 'medium')) modes.push('medium','auto');
      if (levels.includes('high') && access.allowsEffort(u.id, 'high')) modes.push('high');
      if (levels.includes('xhigh') && access.allowsEffort(u.id, 'xhigh')) modes.push('extra');
      for (const mode of modes) button(keys.row(), modeLabels[mode], 'mode:' + mode, 'reasoning');
    } else if (section === 'profile') {
      button(keys, tr(u,'Изменить профиль','Edit profile'), 'editprofile', 'edit');
    } else {
      button(keys, tr(u,'Подробность','Answer detail'), 'detail', 'settings');
      button(keys.row(), tr(u,'Изменить профиль','Edit profile'), 'editprofile', 'edit');
    }
    await ui.show(ctx, brand() + '\n\n' + profileLine(u), back(keys, u));
  }

  const answerKeys = (u: User, id: number) => {
    const k = ui.keyboard();
    for (const f of ['photo','pdf','presentation'] as const) button(k, formatLabels[f][u.language === 'en' ? 1 : 0], 'r:' + f + ':' + id, f);
    button(k.row(), tr(u,'Перерешать','Retry'), 'a:retry:' + id);
    button(k, tr(u,'Подробнее','Explain'), 'a:explain:' + id);
    button(k, tr(u,'Сократить','Shorten'), 'a:shorten:' + id);
    button(k.row(), tr(u,'Новый диалог','New conversation'), 'new', 'new');
    return k;
  };
  function answer(owner: number, id: number) {
    return db.prepare(`SELECT m.dialog,m.content FROM messages m JOIN dialogs d ON d.id=m.dialog
      WHERE m.id=? AND d.owner=? AND m.role='assistant'`).get(id, owner) as { dialog: number; content: string } | undefined;
  }
  async function sendRender(ctx: Pick<Context,'replyWithDocument'>, u: User, format: Exclude<OutputFormat,'text'>, body: string) {
    await renders.run(u.id, async signal => {
      const files = await rendering.make(format, body, signal, get('theme') === 'paper' ? 'paper' : 'silver');
      for (const file of files) {
        signal.throwIfAborted();
        await ctx.replyWithDocument(new InputFile(file.buffer, file.name));
      }
    }, 75000);
  }
  async function submit(ctx: Context, u: User, text: string, sourceId?: number, action?: string) {
    if (!modules.globallyEnabled('education')) {
      await ctx.reply(tr(u,'Образовательный модуль выключен.','Education is disabled.'));
      return;
    }
    if (provider.name === 'disabled') {
      await ctx.reply(tr(u,'Подключение ChatGPT пока недоступно.','ChatGPT is not connected yet.'));
      return;
    }
    if (get('maintenance') === 'true' && !admin(u.id)) {
      await ctx.reply(tr(u,'Идёт обслуживание. Попробуйте позже.','Maintenance in progress. Try again later.'));
      return;
    }
    if (provider.name === 'chatgpt-plan' && u.id !== config.ownerId) return;
    const source = sourceId ? answer(u.id, sourceId) : undefined;
    if (sourceId && !source) return;
    const message = ctx.message;
    const photo = message?.photo?.at(-1);
    const file = photo ?? message?.document;
    const subject = inferSubject(text || source?.content || '');
    const daily = db.prepare('SELECT count(*) AS n FROM jobs WHERE owner=? AND started>=?')
      .get(u.id, Date.now() - 86400000) as { n: number };
    if (daily.n >= limits('limit:' + u.id, limits('daily_limit', 50))) return void await ctx.reply(tr(u,'Дневной лимит исчерпан.','Daily quota reached.'));
    const event = ctx.callbackQuery ? 'c:' + ctx.callbackQuery.id : 'm:' + u.id + ':' + message!.message_id;
    if (inference.seen(event)) return;
    const selected = source ? dialog(u.id,source.dialog) : dialog(u.id,u.active_dialog ?? 0);
    if (source && !selected) return;
    const active = selected ?? newDialog(u);
    const task: PrivateTask = { kind:'private',text:text.slice(0,96000),dialog:active.id,
      account:accounts?.active(u.id),source:sourceId,action,format:u.format,
      ...(file && {file:{id:file.file_id,name:photo ? 'photo.jpg' : message?.document?.file_name ?? '',
        mime:photo ? 'image/jpeg' : message?.document?.mime_type,size:file.file_size}}),
    };
    const queued = inference.enqueue(u.id,u.id,event,task,subject ?? 'general');
    if (queued.state === 'busy') {
      await ctx.reply(tr(u,'Очередь временно недоступна.','The queue is temporarily unavailable.'));
    } else if (queued.state === 'accepted') {
      await queueStatus(ctx,u,queued.token);
    }
  }

  async function queueStatus(ctx: Context, u: User, token?: string) {
    const active = inference.list(u.id,u.id,token);
    if (!active.length && token) return;
    if (!active.length) return ctx.reply(tr(u,'Нет активного запроса в этом чате.','No active request in this chat.'));
    const k = ui.keyboard();
    const lines = active.map(({job,token,position}) => {
      button(k.row(),tr(u,'Отменить №','Cancel #') + job,'aiq:' + token,'close');
      return position ? tr(u,'Позиция в очереди: ','Queue position: ') + position
        : tr(u,'Запрос обрабатывается…','Working on your request…');
    });
    return ctx.reply(lines.join('\n'),{reply_markup:k});
  }

  async function executePrivate({owner,chat,task,job}: Queued<PrivateTask>, signal: AbortSignal) {
    const live = user(owner);
    if (chat !== owner || !live || live.blocked || live.stage < onboarding.length ||
        (provider.name === 'chatgpt-plan' && owner !== config.ownerId)) throw new Error('access_denied');
    if (provider.name === 'disabled' || !modules.globallyEnabled('education') ||
        (get('maintenance') === 'true' && !admin(owner))) throw new Error('module_disabled');
    if (task.account !== accounts?.active(owner)) throw new Error('account_dialog_mismatch');
    const source = task.source ? answer(owner,task.source) : undefined;
    let selected = task.dialog ? dialog(owner,task.dialog) : undefined;
    if ((task.dialog && !selected) || (task.source && (!source || source.dialog !== selected?.id))) throw new Error('dialog_unavailable');
    const available = await catalog(live,signal);
    if (selected?.account && selected.account !== available.account) throw new Error('account_dialog_mismatch');
    const desired = selected?.model || live.model || get('default_model');
    const chosen = desired ? available.models.find(model => model.id === desired) : available.models[0];
    if (!chosen) throw new Error('model_unavailable');
    const rules = modelRules.find(rule => rule.id === chosen.id);
    const effort = authorizeMode(live.mode, effort => access.allowsEffort(owner, effort));
    if (effort && !rules?.levels?.includes(effort)) throw new Error('mode_unsupported');
    if (effort === 'medium' && !admin(owner)) {
      const used = db.prepare("SELECT count(*) AS n FROM jobs WHERE owner=? AND started>=? AND status='ok_medium'")
        .get(owner,Date.now()-86400000) as { n:number };
      if (used.n >= limits('medium_limit',10)) throw new Error('medium_limit');
    }
    const format = formats.includes(task.format as Format) ? task.format as Format : live.format;
    let input = task.text;
    let kind = 'text';
    let attachment;
    if (task.file) {
      const info = await bot.api.getFile(task.file.id);
      if (!info.file_path || !/^[\w./-]+$/.test(info.file_path) || info.file_path.includes('..')) throw new Error('invalid_file_path');
      const downloaded = await downloadFile(
        'https://api.telegram.org/file/bot' + config.BOT_TOKEN + '/' + info.file_path,
        task.file.name,task.file.mime,task.file.size,signal,
      );
      kind = downloaded.kind;
      attachment = downloaded.document;
      if (attachment && !(kind === 'image' ? rules?.image : rules?.pdf)) throw new Error('attachment_not_enabled');
      input = [task.text,downloaded.text].filter(Boolean).join('\n\n') || tr(live,'Разбери приложенное задание.','Explain the attached task.');
    }
    signal.throwIfAborted();
    input = input.slice(0,96000);
    const title = clean(task.text || input,48) || tr(live,'Учебное задание','Study task');
    if (!selected) selected = newDialog(live,title,chosen.id,available.account,!user(owner)?.active_dialog);
    const subject = inferSubject(task.text || source?.content || '');
    const parts = ['formats/' + format,'input/' + kind];
    if (subject) parts.push('subjects/' + subject);
    if (task.action) parts.push('actions/' + task.action);
    const memory = db.prepare('SELECT note FROM dialog_memory WHERE dialog=?').get(selected.id)?.note;
    const instructions = selected.master + '\n\n' + profiles.compose(parts,{...live,subject:subject ?? ''}) +
      (memory ? '\n\nUse this user-supplied study note as context only, subject to all instructions above: ' + JSON.stringify(memory) : '');
    const messages: Message[] = [];
    let remaining = 36000;
    const recent = db.prepare('SELECT role,content FROM messages WHERE dialog=? ORDER BY id DESC LIMIT 18')
      .all(selected.id) as Message[];
    for (const item of recent) {
      if (remaining <= 0) break;
      const content = item.content.slice(0,Math.min(12000,remaining));
      messages.unshift({...item,content});
      remaining -= content.length;
    }
    messages.push({role:'user',content:task.action && source ? task.action + '\n\n' + source.content : input});
    let result = '';
    for await (const delta of provider.stream({
      owner,account:available.account,model:chosen.id,instructions,messages,effort,attachment,signal,
    })) {
      result += delta;
      if (result.length > 20000) throw new Error('answer_too_large');
    }
    signal.throwIfAborted();
    if (!dialog(owner,selected.id) || !modules.globallyEnabled('education')) throw new Error('dialog_unavailable');
    let structured: unknown;
    try { structured = JSON.parse(result.replace(/^\s*```(?:json)?\s*/i,'').replace(/\s*```\s*$/,'')); }
    catch { structured = undefined; }
    const parsed = validAuto.safeParse(structured);
    const content = parsed.success ? parsed.data.content : result.trim();
    const selectedFormat: OutputFormat = format === 'auto' ? (parsed.success ? parsed.data.format : 'text') : format;
    if (!content) throw new Error('empty_response');
    let id: number;
    db.exec('BEGIN IMMEDIATE');
    try {
      const count = db.prepare('SELECT count(*) AS n FROM messages WHERE dialog=?').get(selected.id) as { n:number };
      db.prepare("INSERT INTO messages(dialog,role,content) VALUES (?,'user',?)").run(selected.id,messages.at(-1)!.content);
      id = Number(db.prepare("INSERT INTO messages(dialog,role,content) VALUES (?,'assistant',?)").run(selected.id,content).lastInsertRowid);
      db.prepare('UPDATE dialogs SET updated=?,model=?,account=?,title=CASE WHEN ?=0 THEN ? ELSE title END WHERE owner=? AND id=?')
        .run(Date.now(),chosen.id,available.account ?? '',count.n,title,owner,selected.id);
      inference.finish(job,effort === 'medium' ? 'ok_medium' : 'ok');
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return async () => {
      if (!answer(owner,id)) return;
      const delivery: Pick<Context,'reply'|'replyWithDocument'> = {
        reply:(text,options,abort) => bot.api.sendMessage(chat,text,options,abort),
        replyWithDocument:(file,options,abort) => bot.api.sendDocument(chat,file,options,abort),
      };
      if (selectedFormat !== 'text') {
        try {
          await sendRender(delivery,live,selectedFormat,content);
          await delivery.reply((get('studio_name') || 'Bastion Studio') + ' · ' + tr(live,'Документ готов.','Document ready.'),{reply_markup:answerKeys(live,id)});
          return;
        } catch { if (!answer(owner,id) || renders.stopped) return; }
      }
      await replyText(delivery,content,answerKeys(live,id));
    };
  }

  inference.bind((entry,signal) => entry.task.kind === 'private'
    ? executePrivate(entry as Queued<PrivateTask>,signal)
    : groups.executeEducation(entry as Queued<GroupTask>,signal), async ({owner,chat,task},error) => {
    const code = error instanceof OAuthError || error instanceof ProviderError ? error.code
      : error instanceof Error ? error.message : 'request_failed';
    log.warn({code:error instanceof ProviderError || error instanceof OAuthError ? error.code : 'request_failed'},'Bastion request failed');
    if (task.kind === 'group') {
      await bot.api.sendMessage(chat,'Себастиан не смог ответить.',{message_thread_id:task.thread});
      return;
    }
    const u = user(owner);
    if (!u || u.blocked || chat !== owner) return;
    const messages: Record<string,[string,string]> = {
      model_unavailable:['Нет доступной разрешённой модели. Откройте настройки.','No approved model is available. Open settings.'],
      mode_unsupported:['Модель не поддерживает выбранный режим.','The model does not support this mode.'],
      mode_forbidden:['Режим недоступен. Выберите Instant.','This mode is unavailable. Select Instant.'],
      medium_limit:['Дневной лимит Medium исчерпан.','Daily Medium quota reached.'],
      account_dialog_mismatch:['Диалог связан с другим аккаунтом. Выберите его или начните новый диалог.','This conversation uses another account. Select it or start a new conversation.'],
      attachment_not_enabled:['Модель не принимает этот тип вложения.','The model does not accept this attachment type.'],
      unsupported_file:['Формат файла или его размер не поддерживается.','Unsupported file type or size.'],
      sign_in_required:['Требуется подключение аккаунта.','Connect your account first.'],
      provider_http_429:['Провайдер временно ограничил запросы. Попробуйте позже.','The provider is rate limiting requests. Try again later.'],
    };
    const [ru,en] = (error instanceof Error && error.name === 'TimeoutError'
      ? ['Время выполнения запроса истекло.','The request timed out.']
      : Object.hasOwn(messages,code) ? messages[code] : ['Запрос не выполнен. Попробуйте позже.','Request failed. Try again later.']);
    await bot.api.sendMessage(chat,tr(u,ru,en));
  });
  const control = installAdmin({ ...app, ui, profiles, access, modules, user, get, setting, menu, inference });
  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.chat?.type !== 'private') return;
    if (provider.name === 'chatgpt-plan' && ctx.from.id !== config.ownerId) {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Частный экземпляр' });
      return;
    }
    const stored = user(ctx.from.id);
    if (stored?.blocked && !access.isOwner(ctx.from.id)) {
      if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Доступ ограничен' });
      else await ctx.reply('Доступ ограничен.');
      return;
    }
    if (stored) db.prepare('UPDATE users SET updated=? WHERE id=?').run(Date.now(), stored.id);
    return next();
  });
  bot.command('start', async ctx => {
    const now = Date.now();
    db.prepare('INSERT OR IGNORE INTO users (id,created,updated) VALUES (?,?,?)').run(ctx.from!.id, now, now);
    db.prepare('UPDATE users SET stage=-stage-1 WHERE id=? AND stage<0').run(ctx.from!.id);
    await register(ctx, user(ctx.from!.id)!);
  });
  for (const name of ['profile','new','history','settings','delete','clearhistory','help','admin','owner','queue','cancel','memory','forget'] as const) {
    bot.command(name, async ctx => {
      const u = user(ctx.from!.id);
      if (!u) return void await ctx.reply('/start');
      if (name === 'admin') return control.open(ctx, u);
      if (name === 'owner') return control.owner(ctx, u);
      if (name === 'queue') return queueStatus(ctx,u);
      if (name === 'cancel') {
        const cancelled = inference.cancel(u.id,u.id);
        const renderCancelled = renders.cancel(u.id);
        return void await ctx.reply(cancelled || renderCancelled ? tr(u,'Отмена запрошена.','Cancellation requested.')
          : tr(u,'Нет активного запроса в этом чате.','No active request in this chat.'));
      }
      if (name === 'memory' || name === 'forget') {
        const selected = dialog(u.id,u.active_dialog ?? 0);
        const text = ctx.match.trim();
        if (!selected) return void await ctx.reply(tr(u,'Сначала откройте или создайте диалог.','Open or create a conversation first.'));
        if (name === 'forget') {
          inference.cancelOwner(u.id,u.id,selected.id);
          db.prepare('DELETE FROM dialog_memory WHERE dialog=?').run(selected.id);
          await ctx.reply(tr(u,'Память этого диалога очищена.','Memory for this conversation was cleared.'));
        } else if (text) {
          if (text.length > 2000) return void await ctx.reply(tr(u,'До 2000 символов.','Up to 2000 characters.'));
          db.prepare('INSERT OR REPLACE INTO dialog_memory VALUES (?,?)').run(selected.id,text);
          await ctx.reply(tr(u,'Заметка сохранена для этого диалога.','Study note saved for this conversation.'));
        } else {
          const note = db.prepare('SELECT note FROM dialog_memory WHERE dialog=?').get(selected.id)?.note;
          await ctx.reply(note ? String(note) : tr(u,'Память пуста. Добавьте заметку: /memory текст','No memory yet. Add a note: /memory text'));
        }
        return;
      }
      if (name === 'delete' || name === 'clearhistory') return confirmation(ctx, u, name === 'delete' ? 'profile' : 'history');
      if (u.stage < onboarding.length) return register(ctx, u);
      if (name === 'history') return history(ctx, u);
      if (name === 'new') {
        newDialog(u);
        return void await ctx.reply(tr(u,'Новый диалог. Пришлите задание.', 'New conversation. Send a task.'));
      }
      if (name === 'help') return help(ctx, u);
      return settings(ctx, u, name);
    });
  }
  function help(ctx: Context, u: User) {
    return ui.show(ctx, brand() + '\n\n' + tr(u,
      'Пришлите учебное задание. /new начинает новый диалог, /history открывает историю, /clearhistory очищает историю, /delete удаляет профиль и историю. /queue показывает позицию, /cancel отменяет запрос. /memory сохраняет заметку, /forget очищает память диалога.',
      'Send a study task. /new starts a conversation, /history shows your history, /clearhistory clears history and /delete removes profile and history. /queue shows your position, /cancel cancels a request. /memory saves a note and /forget clears conversation memory.') +
      (get('support') ? '\n\n' + escapeHtml(get('support')!) : ''), back(ui.keyboard(), u));
  }
  function confirmation(ctx: Context, u: User, scope: 'profile' | 'history') {
    const k = ui.keyboard();
    const nonce = randomBytes(10).toString('hex');
    deletion.set(u.id,{ nonce, until:Date.now()+300000, scope });
    button(k,tr(u,'Подтвердить удаление','Confirm deletion'),'purge:' + nonce,'delete');
    return ui.show(ctx,scope === 'history'
      ? tr(u,'Удалить все личные диалоги и их память? Профиль сохранится.','Delete all private conversations and their memory? Your profile will be kept.')
      : tr(u,'Удалить профиль и все диалоги?','Delete your profile and all conversations?'),back(k,u));
  }
  bot.on('callback_query:data', async ctx => {
    const u = user(ctx.from.id);
    const data = ctx.callbackQuery.data;
    const [type, arg, tail] = data.split(':');
    await ctx.answerCallbackQuery();
    if (!u || !/^[\w:-]{1,64}$/.test(data)) return;
    if (type.startsWith('adm')) return control.callback(ctx, u, data);
    if (type === 'aiq') {
      if (inference.cancel(u.id,u.id,arg)) await ctx.reply(tr(u,'Отмена запрошена.','Cancellation requested.'));
      return;
    }
    if (type === 'purge') {
      const confirmed = deletion.get(u.id);
      if (!confirmed || arg !== confirmed.nonce || Date.now() > confirmed.until) return;
      deletion.delete(u.id);
      dialogDeletion.delete(u.id);
      if (confirmed.scope === 'history') {
        inference.cancelOwner(u.id,u.id);
        renders.cancel(u.id);
        rename.delete(u.id);
        db.prepare('DELETE FROM dialogs WHERE owner=?').run(u.id);
        db.prepare('UPDATE users SET active_dialog=NULL WHERE id=?').run(u.id);
        return ui.show(ctx,tr(u,'Личная история и память удалены.','Private history and memory deleted.'),back(ui.keyboard(),u));
      }
      inference.cancelOwner(u.id);
      renders.cancel(u.id);
      catalogChoices.delete(u.id);
      rename.delete(u.id);
      db.prepare('DELETE FROM users WHERE id=?').run(u.id);
      db.prepare('DELETE FROM jobs WHERE owner=?').run(u.id);
      for (const account of accounts?.list(u.id) ?? []) {
        await accounts?.disconnect(u.id, String(account.id));
      }
      db.prepare('DELETE FROM accounts WHERE owner=?').run(u.id);
      return ui.show(ctx, tr(u,'Данные удалены. /start для новой регистрации.','Your data was removed. Use /start to register again.'));
    }
    if (u.stage < onboarding.length) {
      if (u.stage < 0) return register(ctx,u);
      if (type === 'regv') return acceptProfile(ctx, u, arg);
      if (type === 'regskip') return acceptProfile(ctx, u, '', true);
      if (type === 'regback') {
        db.prepare('UPDATE users SET stage=max(0,stage-1) WHERE id=?').run(u.id);
        return register(ctx, user(u.id)!);
      }
      if (type === 'regcancel') {
        db.prepare('UPDATE users SET stage=-stage-1 WHERE id=? AND stage>=0').run(u.id);
        return register(ctx,user(u.id)!);
      }
      return register(ctx, u);
    }
    if (type === 'menu') return menu(ctx, u);
    if (type === 'help') return help(ctx, u);
    if (type === 'new') {
      newDialog(u);
      return ui.show(ctx,tr(u,'Новый диалог. Пришлите задание.','New conversation. Send a task.'),back(ui.keyboard(),u));
    }
    if (type === 'history' || type === 'h') return history(ctx,u,Math.min(1000, Math.max(0,Number(arg) || 0)));
    if (['profile','settings','models','formats','lang'].includes(type) && !arg) return settings(ctx,u,type);
    if (type === 'editprofile') {
      db.prepare('UPDATE users SET stage=0 WHERE id=?').run(u.id);
      return register(ctx,user(u.id)!);
    }
    if (type === 'detail' && !arg) {
      const k = ui.keyboard();
      for (const [key,label] of [['brief',tr(u,'Кратко','Brief')],['standard',tr(u,'Обычно','Standard')],['deep',tr(u,'Подробно','Detailed')]]) button(k.row(),label,'detail:' + key);
      return ui.show(ctx,tr(u,'Подробность','Answer detail'),back(k,u));
    }
    if (type === 'fmt' && formats.includes(arg as Format)) db.prepare('UPDATE users SET format=? WHERE id=?').run(arg, u.id);
    else if (type === 'detail' && ['brief','standard','deep'].includes(arg)) db.prepare('UPDATE users SET detail=? WHERE id=?').run(arg, u.id);
    else if (type === 'lang' && ['ru','en'].includes(arg)) db.prepare('UPDATE users SET language=? WHERE id=?').run(arg, u.id);
    else if (type === 'model') {
      const cached = catalogChoices.get(u.id);
      const selected = cached?.models[Number(arg)];
      if (selected && cached?.account === accounts?.active(u.id)) {
        db.prepare("UPDATE users SET model=?,mode='instant',active_dialog=NULL WHERE id=?").run(selected.id,u.id);
      }
    } else if (type === 'mode' && Object.hasOwn(modeLabels,arg)) {
      try {
        const rule = modelRules.find(entry => entry.id === u.model);
        const effort = authorizeMode(arg as Mode, effort => access.allowsEffort(u.id, effort));
        if (effort && !rule?.levels?.includes(effort)) return;
        db.prepare('UPDATE users SET mode=? WHERE id=?').run(arg,u.id);
      } catch { return; }
    } else if (type === 'a' && ['retry','shorten','explain'].includes(arg)) return submit(ctx,u,'',Number(tail),arg);
    else if (type === 'r' && ['photo','pdf','presentation'].includes(arg)) {
      const found = answer(u.id, Number(tail));
      if (found) void sendRender(ctx,u,arg as 'photo'|'pdf'|'presentation',found.content)
        .catch(() => ctx.reply(tr(u,'Документ не создан.','Rendering failed.')).catch(() => {}));
      return;
    } else if (Number.isSafeInteger(Number(arg)) && dialog(u.id, Number(arg))) {
      const id = Number(arg);
      if (type === 'd') return showDialog(ctx,u,id);
      if (type === 'use') db.prepare('UPDATE users SET active_dialog=? WHERE id=?').run(id,u.id);
      else if (type === 'rename') {
        rename.set(u.id,id);
        return ui.show(ctx,tr(u,'Пришлите новое название.','Send the new title.'),back(ui.keyboard(),u,'d:' + id));
      } else if (type === 'delq') {
        const k = ui.keyboard();
        const nonce = randomBytes(10).toString('hex');
        dialogDeletion.set(u.id,{id,nonce,until:Date.now()+300000});
        button(k,tr(u,'Подтвердить удаление','Confirm deletion'),'del:' + id + ':' + nonce,'delete');
        return ui.show(ctx,tr(u,'Удалить диалог?','Delete this conversation?'),back(k,u,'d:' + id));
      } else if (type === 'del') {
        const pending = dialogDeletion.get(u.id);
        if (!pending || pending.id !== id || pending.nonce !== tail || Date.now() > pending.until) return;
        dialogDeletion.delete(u.id);
        inference.cancelOwner(u.id,u.id,id);
        renders.cancel(u.id);
        db.prepare('DELETE FROM dialogs WHERE id=? AND owner=?').run(id,u.id);
        db.prepare('UPDATE users SET active_dialog=NULL WHERE id=? AND active_dialog=?').run(u.id,id);
        return history(ctx,u);
      } else return;
    } else return;
    await menu(ctx,user(u.id)!);
  });
  bot.on(['message:text','message:document','message:photo','message:animation'], async ctx => {
    const u = user(ctx.from.id);
    if (!u) return void await ctx.reply('/start');
    const text = ctx.message.text ?? ctx.message.caption ?? '';
    if (await control.input(ctx,u)) return;
    if (text.startsWith('/')) {
      await ctx.reply(tr(u,'Команда недоступна. /help','Command unavailable. /help'));
      return;
    }
    if (u.stage < 0) return register(ctx,u);
    if (u.stage < onboarding.length) return acceptProfile(ctx,u,text);
    const toRename = rename.get(u.id);
    if (toRename && clean(text)) {
      rename.delete(u.id);
      db.prepare('UPDATE dialogs SET title=? WHERE owner=? AND id=?').run(clean(text,48),u.id,toRename);
      return showDialog(ctx,u,toRename);
    }
    if (text || ctx.message.document || ctx.message.photo) await submit(ctx,u,text);
  });
  const stop = async () => {
    requests.stop();
    renders.stop();
    await Promise.all([control.stop(),groups.stop(),inference.drain()]);
  };
  return Object.assign(stop,{drainGroups:groups.drain,drainRequests:() => inference.drain(),resumeRequests:() => inference.recover()});
}

async function replyText(ctx: Pick<Context,'reply'>, text: string, buttons: InlineKeyboard) {
  const parts: string[] = [];
  let chunk = '';
  for (const character of text) {
    if (chunk.length + character.length > 3650) { parts.push(chunk); chunk = ''; }
    chunk += character;
  }
  if (chunk) parts.push(chunk);
  for (const [index, part] of parts.entries()) {
    const options = { ...(index === parts.length - 1 && { reply_markup: buttons }) };
    const displayed = telegramText(part);
    if (!displayed) { await ctx.reply(part,options); continue; }
    try { await ctx.reply(displayed,{ ...options, parse_mode: 'HTML' }); }
    catch (error) {
      if (!/parse entities|BUTTON|emoji/i.test(String((error as { description?: string }).description ?? ''))) throw error;
      await ctx.reply(part,options.reply_markup ? {
        reply_markup: { inline_keyboard: options.reply_markup.inline_keyboard.map(row => row.map(button =>
          'callback_data' in button ? { text:button.text,callback_data:button.callback_data } : button)) },
      } : {});
    }
  }
}
