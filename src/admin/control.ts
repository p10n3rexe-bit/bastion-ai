import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Context, InlineKeyboard } from 'grammy';
import { setTimeout as delay } from 'node:timers/promises';
import { escapeHtml } from '../services/rendering/render.js';
import { names, supply, validateTemplate, type Prompts } from '../services/prompts/prompts.js';
import { snapshot } from '../database/backup.js';
import { downloadFile } from '../services/documents/input.js';
import { OAuthError, signInPlan } from '../providers/plan-oauth.js';
import { ProviderError } from '../providers/providers.js';
import { modules as moduleNames, normalize, type Module, type ModuleManager } from '../modules/store.js';
import { rpActions, safeRpTemplate } from '../modules/rp.js';
import { isPermission, permissions, type Access, type Permission } from '../security/access.js';
import { botDisplayName, type UI } from '../bot/ui.js';
import type { InferenceQueue } from '../services/queue/inference.js';
import { browserActions, browserControl } from './browser.js';
import type { App, User } from '../bot/bot.js';

type Dependencies = App & {
  ui: UI; profiles: Prompts; access: Access; inference: InferenceQueue; modules: ModuleManager;
  user: (id: number) => User | undefined; get: (name: string) => string | undefined;
  setting: (name: string,value: string) => unknown;
  menu: (ctx: Context,u: User) => Promise<void>;
};
type State = { action: string; resource?: string; text?: string; expires: number };
const options: Record<string,string> = {
  brand:'Название бота', slogan:'Слоган', assistant:'Имя помощника', control_name:'Название админки',
  studio_name:'Название студии', vision_name:'Название Vision', core_name:'Название ядра',
  welcome:'Приветствие', support:'Контакты поддержки', theme:'Шаблон: silver или paper',
  allowed_models:'Разрешённые ID через запятую', default_model:'Модель по умолчанию',
  daily_limit:'Запросов в сутки', medium_limit:'Medium в сутки',
};
const clean = escapeHtml;
const actions = {
  users: 'users', find: 'users', user: 'users', block: 'users', limit: 'users', rmq: 'users', rm: 'users',
  prompts: 'prompts', prompt: 'prompts', pedit: 'prompts', ptest: 'prompts', ptoggle: 'prompts',
  pversions: 'prompts', proll: 'prompts', psave: 'prompts',
  stats: 'stats', errors: 'stats', models: 'models', looks: 'looks', buttons: 'looks', icons: 'looks',
  settings: 'settings', queue: 'queue', kill: 'queue', maint: 'maintenance',
} satisfies Record<string,Permission>;
const settingPermission = (key: string): Permission =>
  ['allowed_models','default_model','medium_limit','medium'].includes(key) ? 'models'
    : key === 'daily_limit' ? 'settings' : 'looks';

export function installAdmin(app: Dependencies) {
  const { db, ui, provider, get, setting, access, modules, user, profiles, accounts, requests, renders, log, config, inference } = app;
  const states = new Map<number, State>();
  const browser = browserControl(config.ownerId);
  let broadcasting = false;
  const shutdown = new AbortController();
  let delivery: Promise<void> | undefined;
  let signIn: Promise<void> | undefined;
  const browserOperations = new Set<Promise<void>>();
  let cpu = process.cpuUsage(), sampledAt = process.hrtime.bigint();
  function queueStatus() {
    const metrics = inference.metrics();
    const now = process.hrtime.bigint();
    const diff = process.cpuUsage(cpu);
    const interval = Number(now-sampledAt)/1000;
    cpu = process.cpuUsage();
    sampledAt = now;
    const duration = (ms: unknown) => ms == null ? '—' : (Number(ms)/1000).toFixed(2) + ' с';
    const account = accounts?.list(config.ownerId).find(item => item.active);
    const state = provider.name === 'disabled' ? 'выключен'
      : provider.name === 'chatgpt-plan' ? (account?.state === 'ready' ? 'аккаунт подключён' : 'требуется авторизация')
      : provider.name;
    return [
      'Активные задачи: ' + requests.running + '/' + requests.limit,
      'Ожидают: ' + requests.pending + ' · Рендеринг: ' + renders.running + '/' + renders.limit + ' · ждут: ' + renders.pending,
      'Среднее время ответа: ' + duration(metrics?.response),
      'Среднее время ожидания: ' + duration(metrics?.waiting),
      'За сутки — успешные: ' + metrics?.successful + ' · неудачные: ' + metrics?.failed,
      'RAM процесса: ' + (process.memoryUsage.rss()/1048576).toFixed(1) + ' МиБ',
      'CPU процесса: ' + (interval > 0 ? ((diff.user+diff.system)/interval*100).toFixed(1) : '0.0') + '%',
      'Провайдер: ' + state + (inference.status() ? ' · ' + inference.status() : ''),
    ].map(clean).join('\n');
  }
  const mark = (id: number, action: string, resource?: string, text?: string) =>
    states.set(id, { action, resource, text, expires: Date.now() + 15 * 60 * 1000 });
  const button = (keys: InlineKeyboard,label: string,data: string,icon?: string) =>
    ui.button(keys,label,data,icon);
  const keys = () => ui.keyboard();
  const view = (ctx: Context,title: string,body = '',keyboard = keys()) =>
    ui.show(ctx,'<b>' + clean(title) + '</b>' + (body ? '\n\n' + body : ''),button(keyboard.row(),root(ctx.from?.id ?? 0) ? 'OWNER EDITION' : 'Bastion Control',root(ctx.from?.id ?? 0) ? 'adm:owner' : 'adm','back'));
  const root = (id: number) => access.isOwner(id);
  const admin = (id: number) => access.isStaff(id);
  db.exec(`CREATE TABLE IF NOT EXISTS audit (actor INTEGER, action TEXT, time INTEGER);
    CREATE TABLE IF NOT EXISTS broadcasts (id TEXT PRIMARY KEY, actor INTEGER, state TEXT, delivered INTEGER, failed INTEGER, time INTEGER);
    UPDATE broadcasts SET state='interrupted' WHERE state='sending';`);
  const audit = (actor: number, action: string) =>
    db.prepare('INSERT INTO audit VALUES (?,?,?)').run(actor,action,Date.now());
  const getUsers = (query: string) => db.prepare(`SELECT id,name,blocked FROM users
    WHERE ?='' OR CAST(id AS TEXT)=? OR instr(lower(name),lower(?))>0 ORDER BY updated DESC LIMIT 20`).all(query,query,query);

  const sections = [
    ['Пользователи','users','users'],['Промпты','prompts','prompts'],['Статистика','stats','stats'],
    ['Модели','models','model'],['Подключения','connections','connect'],['Очередь','queue','queue'],
    ['Оформление','looks','settings'],['Настройки','settings','settings'],['Рассылка','broadcast','broadcast'],
    ['Ошибки','errors','error'],['Резервные копии','backup','backup'],['Обслуживание','maint','database'],
  ] as const;
  function can(id: number, action: string, arg = '') {
    if (root(id)) return true;
    if (action === 'set') return Object.hasOwn(options,arg) && access.has(id,settingPermission(arg));
    if (action === 'toggle') return arg === 'medium' ? access.has(id,'models')
      : arg === 'maintenance' && access.has(id,'maintenance');
    const permission = Object.hasOwn(actions,action) ? actions[action as keyof typeof actions] : undefined;
    return permission !== undefined && access.has(id,permission);
  }
  async function panel(ctx: Context, u: User, ownerEdition: boolean) {
    if (ownerEdition ? !root(u.id) : !admin(u.id)) return;
    states.delete(u.id);
    const k = keys();
    for (const [index,[label,action,icon]] of sections.filter(([,action]) => can(u.id,action)).entries()) {
      if (index && index % 2 === 0) k.row();
      button(k,label,'adm:' + action,icon);
    }
    if (root(u.id)) {
      if (ownerEdition) {
        button(k.row(),'Bastion Browser','adm:browser','connect');
        button(k.row(),'Администраторы и разрешения','adm:manager','users');
        button(k.row(),'Модули и глобальные RP-шаблоны','adm:modules','settings');
        button(k.row(),'Системный журнал','adm:audit','history');
      }
      else button(k.row(),'OWNER EDITION','adm:owner','admin');
    }
    button(k.row(),'Главное меню','menu','back');
    await ui.show(ctx,ui.brand(ownerEdition ? 'BASTION CONTROL OWNER EDITION' : get('control_name') || 'Bastion Control',
      get('brand') || botDisplayName), k);
  }
  async function open(ctx: Context, u: User) { return panel(ctx,u,false); }
  async function owner(ctx: Context, u: User) { return panel(ctx,u,true); }

  async function manager(ctx: Context) {
    const k = keys();
    button(k,'Найти пользователя','adm:find','users');
    const admins = db.prepare("SELECT id,name FROM users WHERE role='admin' ORDER BY updated DESC LIMIT 20").all();
    for (const current of admins) {
      if (!root(Number(current.id))) button(k.row(),String(current.name).slice(0,40) + ' · ' + current.id,
        'adm:perms:' + current.id,'users');
    }
    return view(ctx,'Администраторы','Назначайте администратора в карточке пользователя. Права выдаются отдельно.',k);
  }
  async function permissionPanel(ctx: Context,id: number) {
    const target = user(id);
    if (!target || target.role !== 'admin' || root(id)) return;
    const k = keys();
    for (const [permission,label] of Object.entries(permissions)) {
      if (!isPermission(permission)) continue;
      const enabled = access.granted(id,permission);
      button(k.row(),label + (enabled ? ' · разрешено' : ' · закрыто'),
        'adm:grant:' + id + ':' + permission + ':' + Number(!enabled));
    }
    button(k.row(),'Отозвать роль ADMIN','adm:roleq:' + id + ':0');
    return view(ctx,'Разрешения администратора',clean(target.name) + ' · ' + id,k);
  }
  async function listUsers(ctx: Context, query = '') {
    const k = keys();
    button(k,'Поиск','adm:find','users');
    for (const row of getUsers(query)) button(k.row(),String(row.id) + ' · ' + String(row.name).slice(0,40) +
      (row.blocked ? ' · ограничен' : ''),'adm:user:' + row.id);
    return view(ctx,'Пользователи',query ? 'Поиск: ' + clean(query) : '',k);
  }
  async function showUser(ctx: Context, u: User, id: number) {
    const selected = user(id);
    if (!selected) return view(ctx,'Пользователь не найден');
    const k = keys();
    if (access.mayManage(u.id,id)) {
      button(k,selected.blocked ? 'Разблокировать' : 'Заблокировать','adm:block:' + id,'users');
      if (root(u.id)) {
        if (selected.role === 'admin') button(k.row(),'Разрешения администратора','adm:perms:' + id);
        else button(k.row(),'Назначить администратором','adm:roleq:' + id + ':1');
      }
      button(k.row(),'Лимит','adm:limit:' + id);
      button(k,'Удалить','adm:rmq:' + id,'delete');
    }
    const count = db.prepare('SELECT count(*) AS n FROM jobs WHERE owner=?').get(id);
    return view(ctx,'Профиль пользователя',[
      selected.name, String(id), 'Класс ' + selected.grade, (root(id) ? 'OWNER' : selected.role.toUpperCase()), 'Запросы ' + count?.n,
      'Лимит ' + (get('limit:' + id) ?? get('daily_limit') ?? '50'),
    ].map(clean).join('\n'),k);
  }
  async function promptView(ctx: Context, index: number) {
    const name = names[index];
    if (!name) return;
    const k = keys();
    const current = profiles.get(name);
    button(k,'Редактировать','adm:pedit:' + index,'edit');
    button(k,'Предпросмотр','adm:ptest:' + index);
    button(k.row(),current ? 'Отключить' : 'Включить','adm:ptoggle:' + index);
    button(k,'Версии','adm:pversions:' + index);
    return view(ctx,name,clean(current.slice(0,2200)) || 'Отключён',k);
  }
  async function connections(ctx: Context, u: User) {
    if (!root(u.id)) return;
    const k = keys();
    if (!accounts) return view(ctx,'Подключения',
      'ChatGPT отключён в этой установке. Публичный вход пока недоступен. Для личной установки используйте инструкцию OPENAI_AUTH.md.',k);
    const entries = accounts.list(u.id);
    let body = entries.some(item => item.active) ? 'ChatGPT Plan Usage · личная установка' : 'ChatGPT ещё не подключён.';
    if (config.PLAN_LOCAL_SIGNIN_ENABLED) button(k,'Войти через OpenAI','adm:plansignin','connect');
    else body += '\nДля первого входа на своём компьютере выполните <code>npm run plan -- signin</code>.';
    if (entries.some(item => item.active)) button(k.row(),'Проверить каталог','adm:probe','connect');
    for (const item of entries.slice(0,14)) {
      const id = String(item.id);
      button(k.row(),id.slice(0,8) + ' · ' + item.state + (item.active ? ' · активен' : ''),'adm:acct:' + id,'connect');
    }
    return view(ctx,'Подключения',body,k);
  }

  async function browserPanel(ctx: Context, u: User, action?: string, nonce?: string) {
    if (!root(u.id) || ctx.chat?.type !== 'private' || ctx.chat.id !== config.ownerId || shutdown.signal.aborted) return;
    if (!browser) return view(ctx,'Bastion Browser','Удалённый браузер выключен. Для включения нужны Docker stack и доверенный HTTPS-прокси.');
    const k = keys();
    for (const [label,id] of [
      ['Запустить браузер','start'],['Открыть ChatGPT','open'],['Открыть удалённый экран','pair'],
      ['Проверить состояние браузера','status'],['Остановить браузер','stop'],['Завершить сессию','end'],
      ['Удалить профиль браузера','confirm'],
    ]) button(k.row(),label,'adm:browser:' + id,'connect');
    if (!action) return view(ctx,'Bastion Browser','Ручная работа в браузере для OWNER.',k);
    if (action === 'confirm') {
      const confirmation = randomUUID();
      mark(u.id,'browser-remove',confirmation);
      const confirmKeys = keys();
      button(confirmKeys,'Подтвердить удаление профиля','adm:browser:remove:' + confirmation,'delete');
      return view(ctx,'Удалить браузерный профиль?','Сохранённые в браузере сеансы входа будут удалены.',confirmKeys);
    }
    if (action === 'remove') {
      const state = states.get(u.id);
      if (state?.action !== 'browser-remove' || state.resource !== nonce || state.expires < Date.now()) return;
      states.delete(u.id);
    }
    if (!browserActions.includes(action as typeof browserActions[number])) return;
    if (browserOperations.size >= 3) return view(ctx,'Bastion Browser','Подождите завершения текущей операции.',k);
    const operation = (async () => {
      try {
        const result = await browser(action as typeof browserActions[number],shutdown.signal);
        if (shutdown.signal.aborted) return;
        audit(u.id,'browser_' + action);
        if (action === 'pair' && result.url && /^https:\/\/[a-z0-9.:-]+\/owner\/browser$/i.test(result.url) && /^\d{10}$/.test(result.code ?? '')) {
          await ctx.reply('Код для удалённого экрана действует две минуты: <code>' + clean(result.code!) + '</code>',{
            parse_mode:'HTML',link_preview_options:{is_disabled:true},
            reply_markup:k.row().url('Открыть HTTPS-экран',result.url),
          });
          return;
        }
        if (action === 'status') {
          const flag = (value: boolean | undefined) => value ? 'да' : 'нет';
          const mib = (bytes: number | null | undefined) => bytes == null ? '—' : Math.round(bytes/1048576) + ' МиБ';
          return view(ctx,'Bastion Browser',[
            'Chromium: ' + flag(result.chromium),'Экран Xvfb: ' + flag(result.display),
            'WebSocket: ' + flag(result.bridge) + ' · подключённый экран: ' + flag(result.viewer),
            'Профиль: ' + flag(result.profile) + ' · свободно на томе: ' + mib(result.storage),
            'RAM контейнера: ' + mib(result.memory) + ' · Chromium RSS: ' + mib(result.chromiumRssKiB == null ? null : result.chromiumRssKiB*1024),
            'CPU контейнера: ' + (result.cpuPercent == null ? '—' : result.cpuPercent + '% одного ядра'),
          ].map(clean).join('\n'),k);
        }
        const message:Record<string,string> = {
          start:'Браузер запущен.',open:'ChatGPT открыт в удалённом браузере.',
          stop:'Браузер остановлен.',end:'Сессия закрыта.',remove:'Профиль удалён.',
        };
        return view(ctx,'Bastion Browser',message[action] ?? 'Операция завершена.',k);
      } catch (error) {
        if (shutdown.signal.aborted) return;
        return view(ctx,'Bastion Browser',error instanceof Error && error.message === 'browser_not_started'
          ? 'Сначала запустите браузер.' : 'Браузер недоступен. Проверьте конфигурацию и состояние контейнера.',k);
      }
    })().catch(() => {}).finally(() => browserOperations.delete(operation));
    browserOperations.add(operation);
  }

  async function beginPlanSignIn(ctx: Context, u: User) {
    if (!root(u.id) || ctx.chat?.type !== 'private' || ctx.chat.id !== config.ownerId ||
        !accounts || provider.name !== 'chatgpt-plan' || !config.PLAN_LOCAL_SIGNIN_ENABLED || shutdown.signal.aborted) return;
    if (signIn) { await ctx.reply('Вход уже начат. Ссылка действует три минуты.'); return; }
    const controller = accounts;
    signIn = (async () => {
      try {
        const credentials = await signInPlan(controller.hostId(),async url => {
          await ctx.reply('Скопируйте адрес и откройте его в браузере на компьютере, где запущен Flash AI. Ссылка действует три минуты.\n\n<code>' +
            clean(url) + '</code>',{parse_mode:'HTML',link_preview_options:{is_disabled:true}});
        },undefined,{localEntry:true,signal:shutdown.signal});
        shutdown.signal.throwIfAborted();
        const account = controller.save(u.id,credentials);
        inference.cancelOwner(u.id);
        controller.select(u.id,account);
        audit(u.id,'chatgpt_oauth_connected');
        await ctx.reply(app.modelRules.length
          ? 'ChatGPT подключён. Проверьте каталог в разделе «Подключения».'
          : 'ChatGPT подключён. Добавьте разрешённые модели в MODEL_ALLOWLIST_JSON. Их ID показывает локальная команда npm run plan -- catalog.');
      } catch (error) {
        if (shutdown.signal.aborted) return;
        const code = error instanceof OAuthError ? error.code : 'authorization_failed';
        log.warn({code},'Local ChatGPT authorization failed');
        await ctx.reply(code === 'callback_timeout'
          ? 'Ссылка входа истекла. Начните вход заново.'
          : 'OpenAI не завершил вход (' + code + ').').catch(() => {});
      } finally { signIn = undefined; }
    })();
  }
  async function confirmBroadcast(ctx: Context, u: User, state: State) {
    if (shutdown.signal.aborted || !root(u.id) || broadcasting || !state.text || !state.resource) return;
    const inserted = db.prepare("INSERT OR IGNORE INTO broadcasts VALUES (?,?,'sending',0,0,?)")
      .run(state.resource,u.id,Date.now());
    if (!inserted.changes) return;
    states.delete(u.id);
    broadcasting = true;
    const id = state.resource;
    const recipients = db.prepare('SELECT id FROM users WHERE blocked=0 AND stage>=7').all();
    await view(ctx,'Рассылка запущена','Получателей: ' + recipients.length);
    delivery = (async () => {
      let delivered = 0;
      let failed = 0;
      try {
        for (const row of recipients) {
          if (shutdown.signal.aborted || !admin(u.id) || get('broadcast:' + id) === 'stop') break;
          try { await ctx.api.sendMessage(Number(row.id),state.text!); delivered++; }
          catch (error) {
            const retry = Number((error as { parameters?: { retry_after?: number } }).parameters?.retry_after);
            if (retry > 0 && retry <= 60) {
              await delay(retry * 1000,undefined,{signal:shutdown.signal});
              try { await ctx.api.sendMessage(Number(row.id),state.text!); delivered++; }
              catch { failed++; }
            } else failed++;
          }
          db.prepare('UPDATE broadcasts SET delivered=?,failed=? WHERE id=?').run(delivered,failed,id);
          await delay(120,undefined,{signal:shutdown.signal});
        }
        db.prepare('UPDATE broadcasts SET state=? WHERE id=?').run(delivered + failed === recipients.length ? 'complete' : 'stopped',id);
        if (!shutdown.signal.aborted) await ctx.reply('Доставлено: ' + delivered + ' · Ошибок: ' + failed).catch(() => {});
      } catch {
        db.prepare("UPDATE broadcasts SET state='interrupted' WHERE id=?").run(id);
        log.warn('Broadcast delivery interrupted');
      } finally { broadcasting = false; }
    })();
  }
  async function callback(ctx: Context, u: User, data: string) {
    if (!admin(u.id)) return;
    const [, action, arg, detail, flag] = data.split(':');
    if (!action) return open(ctx,u);
    if (!can(u.id, action, arg)) return;
    if (['users','prompts','models','settings','looks','connections','broadcast','maint'].includes(action)) states.delete(u.id);
    const id = Number(arg);
    const selected = Number.isSafeInteger(id) ? user(id) : undefined;
    const keyboard = keys();
    switch (action) {
      case 'owner': return owner(ctx,u);
      case 'browser': return browserPanel(ctx,u,arg,detail);
      case 'audit': {
        const events = db.prepare(`SELECT time,actor,action,NULL AS chat FROM audit
          UNION ALL SELECT at,actor,action,chat FROM group_log
          ORDER BY time DESC LIMIT 20`).all();
        return view(ctx,'Системный журнал',events.map(event => clean(
          new Date(Number(event.time)).toISOString().slice(0,16) + ' · ' + event.actor + ' · ' + event.action +
          (event.chat ? ' · ' + event.chat : ''),
        )).join('\n') || 'Событий пока нет.');
      }
      case 'modules':
        for (const module of moduleNames) button(keyboard.row(),module + (modules.globallyEnabled(module) ? ' · вкл.' : ' · выкл.'),'adm:modtoggle:' + module);
        button(keyboard.row(),'Политика безопасности групп','adm:groupsecurity');
        button(keyboard.row(),'Глобальный RP-шаблон','adm:globalrp');
        button(keyboard.row(),'Глобальная RP-анимация','adm:globalgif');
        return view(ctx,'Модули','Настройки отдельных групп применяются, когда модуль включён глобально.',keyboard);
      case 'modtoggle':
        if (!moduleNames.includes(arg as Module)) return;
        modules.setGlobal(arg as Module,!modules.globallyEnabled(arg as Module));
        audit(u.id,'module_' + arg);
        return callback(ctx,u,'adm:modules');
      case 'groupsecurity':
        mark(u.id,'groupsecurity');
        return view(ctx,'Безопасность групп','Настройки по умолчанию для групп. Пришлите JSON, например <code>{"spam":true,"flood":6,"warnLimit":3}</code>. Пустой объект сбрасывает значения.\n\n' + clean(JSON.stringify(modules.globalDefaults())));
      case 'globalrp':
        mark(u.id,'globalrp');
        return view(ctx,'Глобальный RP-шаблон','Формат: команда | {from} … {to} | второй вариант');
      case 'globalgif':
        mark(u.id,'globalgif');
        return view(ctx,'Глобальная RP-анимация','Пришлите GIF с названием существующей RP-команды в подписи.');
      case 'manager': states.delete(u.id); return manager(ctx);
      case 'perms': return permissionPanel(ctx,id);
      case 'grant':
        if (detail && isPermission(detail) && (flag === '0' || flag === '1') &&
            access.setPermission(u.id,id,detail,flag === '1')) {
          if (detail === 'high' && flag === '0') {
            db.prepare("UPDATE users SET mode='instant' WHERE id=? AND mode='high'").run(id);
            inference.cancelOwner(id);
          }
          audit(u.id,'permission_' + detail + '_' + flag + '_user_' + id);
        }
        return permissionPanel(ctx,id);
      case 'users': return listUsers(ctx);
      case 'find':
        mark(u.id,'find');
        return view(ctx,'Поиск','Пришлите ID или имя.');
      case 'user': return showUser(ctx,u,id);
      case 'block':
        if (selected && access.mayManage(u.id,id)) {
          db.prepare('UPDATE users SET blocked=? WHERE id=?').run(Number(!selected.blocked),id);
          inference.cancelOwner(id);
          audit(u.id,'user_block');
        }
        return showUser(ctx,u,id);
      case 'roleq': {
        if (!root(u.id) || !access.mayManage(u.id,id) || !['0','1'].includes(detail)) return;
        const nonce = randomUUID().replaceAll('-','').slice(0,12);
        mark(u.id,'role',nonce,String(id) + ':' + detail);
        button(keyboard,'Подтвердить','adm:role:' + id + ':' + detail + ':' + nonce);
        return view(ctx,detail === '1' ? 'Назначить ADMIN?' : 'Отозвать роль ADMIN?',String(id),keyboard);
      }
      case 'role': {
        const pending = states.get(u.id);
        if (pending?.action !== 'role' || pending.resource !== flag || pending.text !== id + ':' + detail || pending.expires < Date.now()) return;
        states.delete(u.id);
        if ((detail === '0' || detail === '1') && access.setAdmin(u.id,id,detail === '1')) {
          states.delete(id);
          inference.cancelOwner(id);
          audit(u.id,'user_role_' + detail + '_user_' + id);
        }
        return detail === '1' ? permissionPanel(ctx,id) : showUser(ctx,u,id);
      }
      case 'limit':
        if (!selected || !access.mayManage(u.id,id)) return;
        mark(u.id,'limit',String(id));
        return view(ctx,'Индивидуальный лимит','Пришлите число запросов в сутки.');
      case 'rmq':
        if (!selected || !access.mayManage(u.id,id)) return;
        mark(u.id,'remove',String(id));
        button(keyboard,'Подтвердить удаление','adm:rm:' + id,'delete');
        return view(ctx,'Удалить профиль и диалоги?',clean(selected.name),keyboard);
      case 'rm': {
        const state = states.get(u.id);
        if (!state || state.expires < Date.now() || state.action !== 'remove' || state.resource !== String(id) ||
          !selected || !access.mayManage(u.id,id)) return;
        states.delete(u.id);
        inference.cancelOwner(id);
        renders.cancel(id);
        db.prepare('DELETE FROM users WHERE id=?').run(id);
        db.prepare('DELETE FROM jobs WHERE owner=?').run(id);
        audit(u.id,'user_removed');
        return listUsers(ctx);
      }
      case 'prompts':
        for (const [index,name] of names.entries()) {
          if (index && index % 2 === 0) keyboard.row();
          button(keyboard,name,'adm:prompt:' + index);
        }
        return view(ctx,'Промпты','',keyboard);
      case 'prompt': return promptView(ctx,id);
      case 'pedit':
        if (!names[id]) return;
        mark(u.id,'pedit',String(id));
        return view(ctx,'Новая версия','Пришлите текст или TXT. Затем подтвердите сохранение.');
      case 'ptest':
        if (!names[id]) return;
        return view(ctx,'Предпросмотр шаблона',clean(supply(profiles.get(names[id]) || 'Отключён', {
          name:'Анна',grade:7,country:'Казахстан',curriculum:'Школьная',language:'ru',format:'pdf',detail:'standard',subject:'math',
        }).slice(0,2600)));
      case 'ptoggle': {
        const name = names[id];
        if (!name) return;
        const body = profiles.get(name);
        const previous = db.prepare('SELECT body FROM prompt_versions WHERE name=? AND enabled=1 ORDER BY id DESC LIMIT 1').get(name);
        if (!body && !previous?.body) {
          const disabled = db.prepare('SELECT body FROM prompt_versions WHERE name=? ORDER BY id DESC LIMIT 1').get(name);
          profiles.update(name,String(disabled?.body),u.id,true);
        } else profiles.update(name,body || String(previous?.body),u.id,!body);
        audit(u.id,'prompt_toggle');
        return promptView(ctx,id);
      }
      case 'pversions': {
        if (!names[id]) return;
        const versions = db.prepare('SELECT id,enabled,created FROM prompt_versions WHERE name=? ORDER BY id DESC LIMIT 12').all(names[id]);
        for (const version of versions) button(keyboard.row(),'Версия ' + version.id + ' · ' + new Date(Number(version.created)).toLocaleDateString('ru'),'adm:proll:' + version.id);
        return view(ctx,'Версии',versions.length ? 'Выберите версию для отката.' : 'Сохранённых правок пока нет.',keyboard);
      }
      case 'proll': {
        const version = db.prepare('SELECT name,body,enabled FROM prompt_versions WHERE id=?').get(id);
        if (!version) return;
        profiles.update(String(version.name),String(version.body),u.id,!!version.enabled);
        audit(u.id,'prompt_rollback');
        return promptView(ctx,names.indexOf(String(version.name)));
      }
      case 'psave': {
        const state = states.get(u.id);
        if (!state || state.action !== 'psave' || state.expires < Date.now() || !state.text || state.resource !== arg || !names[id]) return;
        states.delete(u.id);
        profiles.update(names[id],state.text,u.id);
        audit(u.id,'prompt_saved');
        return promptView(ctx,id);
      }
      case 'stats': {
        const now = Date.now();
        const stats = db.prepare(`SELECT count(*) AS total,
          sum(CASE WHEN updated>=? THEN 1 ELSE 0 END) AS active FROM users`).get(now - 86400000);
        const period = db.prepare('SELECT count(*) AS n FROM jobs WHERE started>=?');
        const aggregates = db.prepare('SELECT subject,format,count(*) AS n FROM jobs WHERE started>=? GROUP BY subject,format ORDER BY n DESC LIMIT 12')
          .all(now - 30 * 86400000);
        return view(ctx,'Статистика',[
          'Пользователи ' + stats?.total + ' · Активные за сутки ' + (stats?.active ?? 0),
          'Запросы (сутки / неделя / месяц) ' + [1,7,30].map(days => period.get(now - days * 86400000)?.n).join(' / '),
          ...aggregates.map(item => item.subject + ' / ' + item.format + ': ' + item.n),
        ].map(clean).join('\n') + '\n\n' + queueStatus());
      }
      case 'errors': {
        const rows = db.prepare("SELECT status,count(*) AS n FROM jobs WHERE status IN ('failed','cancelled','interrupted') GROUP BY status").all();
        return view(ctx,'Ошибки',rows.map(row => clean(row.status + ' · ' + row.n)).join('\n') || 'Нет зарегистрированных событий.');
      }
      case 'models':
        for (const [key,label] of [['allowed_models',options.allowed_models],['default_model',options.default_model],['medium_limit',options.medium_limit]]) {
          button(keyboard.row(),label,'adm:set:' + key);
        }
        button(keyboard.row(),'Medium ученикам: ' + (get('medium') === 'true' ? 'да' : 'нет'),'adm:toggle:medium');
        if (root(u.id)) {
          button(keyboard.row(),'Разрешения High','adm:manager','users');
          button(keyboard.row(),'Каталог','adm:probe');
        }
        return view(ctx,'Модели','',keyboard);
      case 'looks':
        for (const [key,label] of Object.entries(options).slice(0,10)) button(keyboard.row(),label,'adm:set:' + key);
        button(keyboard.row(),'ID иконок','adm:icons');
        button(keyboard,'Кнопки','adm:buttons');
        return view(ctx,'Оформление','',keyboard);
      case 'buttons':
        mark(u.id,'buttons');
        return view(ctx,'Кнопки','Пришлите имя иконки и текст. Пример: <code>new Учебный диалог</code>. Для сброса текста укажите дефис.');
      case 'icons':
        mark(u.id,'icons');
        return view(ctx,'ID иконок','Пришлите имя иконки и ID через пробел. Для сброса укажите 0.');
      case 'settings':
        button(keyboard,'Запросов в сутки','adm:set:daily_limit');
        return view(ctx,'Настройки','',keyboard);
      case 'set':
        if (!Object.hasOwn(options,arg)) return;
        mark(u.id,'set',arg);
        return view(ctx,options[arg],clean(get(arg) ?? 'Пришлите значение.'));
      case 'connections': return connections(ctx,u);
      case 'plansignin': return beginPlanSignIn(ctx,u);
      case 'probe':
        if (!accounts?.active(u.id)) return connections(ctx,u);
        try {
          inference.assertProviderReady();
          const models = await provider.catalog(u.id,accounts?.active(u.id));
          return view(ctx,'Каталог доступен',models.slice(0,18).map(model => clean(model.label.slice(0,100) + ' · ' + model.id.slice(0,100))).join('\n') || 'Нет разрешённых моделей. Проверьте MODEL_ALLOWLIST_JSON.');
        } catch (error) {
          inference.noteProviderError(error);
          const code = error instanceof OAuthError || error instanceof ProviderError ? error.code : 'catalog_unavailable';
          const hint = code === 'sign_in_required' || code === 'provider_http_401'
            ? 'Выберите подключение или повторите авторизацию.'
            : code === 'provider_http_429' ? 'Провайдер ограничил частоту. Повторите позже с тем же аккаунтом.'
            : 'Проверьте конфигурацию, сеть и право доступа к каталогу.';
          return view(ctx,'Диагностика',clean(code + ' · ' + hint));
        }
      case 'acct': {
        const item = accounts?.list(u.id).find(account => account.id === arg);
        if (!item) return;
        button(keyboard,'Использовать','adm:asel:' + arg,'connect');
        button(keyboard,'Отключить','adm:discq:' + arg,'close');
        return view(ctx,'Multi-Account Manager',clean(String(item.state)) + '\n' +
          (item.expires ? new Date(Number(item.expires)).toISOString() : 'Нет активного токена'),keyboard);
      }
      case 'asel':
        try { accounts?.select(u.id,arg); }
        catch { return view(ctx,'Требуется повторная авторизация'); }
        return connections(ctx,u);
      case 'discq':
        if (!accounts?.list(u.id).some(item => item.id === arg)) return;
        mark(u.id,'disconnect',arg);
        button(keyboard,'Подтвердить отключение','adm:disc:' + arg,'close');
        return view(ctx,'Отключить аккаунт?','',keyboard);
      case 'disc': {
        const state = states.get(u.id);
        if (!accounts || state?.action !== 'disconnect' || state.resource !== arg || state.expires < Date.now()) return;
        states.delete(u.id);
        inference.cancelOwner(u.id);
        const revoked = await accounts.disconnect(u.id,arg).catch(() => false);
        return view(ctx,'Аккаунт отключён',revoked ? 'Отзыв подтверждён.' : 'Проверьте отзыв в ChatGPT Settings.');
      }
      case 'queue': {
        const jobs = db.prepare("SELECT owner,status,id FROM jobs WHERE status IN ('queued','running') ORDER BY id LIMIT 15").all();
        for (const job of jobs) {
          if (root(u.id) || access.mayManage(u.id,Number(job.owner))) button(keyboard.row(),'Отменить №' + job.id,'adm:kill:' + job.id,'close');
        }
        if (root(u.id)) button(keyboard.row(),'Изменить лимит ИИ','adm:queuelimit');
        return view(ctx,'Очередь',queueStatus(),keyboard);
      }
      case 'queuelimit':
        mark(u.id,'queuelimit');
        return view(ctx,'Параллельность ИИ','Пришлите число от 1 до 5. Текущее значение: ' + requests.limit);
      case 'kill': {
        const job = db.prepare(`SELECT j.owner FROM jobs j JOIN ai_requests r ON r.job=j.id
          WHERE j.id=? AND j.status IN ('queued','running') AND r.payload IS NOT NULL`).get(id);
        if (!job || (!root(u.id) && !access.mayManage(u.id,Number(job.owner)))) return view(ctx,'Запрос недоступен');
        inference.cancelJob(id);
        return view(ctx,'Отмена запрошена');
      }
      case 'maint':
        button(keyboard,get('maintenance') === 'true' ? 'Возобновить приём' : 'Приостановить приём','adm:toggle:maintenance');
        return view(ctx,'Обслуживание','',keyboard);
      case 'toggle':
        if (!['maintenance','medium'].includes(arg)) return;
        setting(arg,String(get(arg) !== 'true'));
        audit(u.id,'setting_' + arg);
        return view(ctx,'Настройка сохранена');
      case 'backup':
        if (!root(u.id)) return;
        button(keyboard,'Создать локальную копию','adm:snapshot','backup');
        return view(ctx,'Резервное копирование','Копия остаётся на диске сервера.',keyboard);
      case 'snapshot': {
        if (!root(u.id)) return;
        const file = join(dirname(config.DATABASE_PATH),'backups','bastion-' + Date.now() + '-' + randomUUID().slice(0,8) + '.sqlite');
        await snapshot(db,file);
        audit(u.id,'backup_created');
        return view(ctx,'Резервная копия создана',clean(file));
      }
      case 'broadcast': {
        if (!root(u.id)) return;
        mark(u.id,'broadcast');
        const last = db.prepare('SELECT id,state,delivered,failed FROM broadcasts ORDER BY time DESC LIMIT 1').get();
        if (last?.state === 'sending') button(keyboard,'Остановить','adm:bcstop:' + last.id,'close');
        return view(ctx,'Рассылка','Пришлите сообщение для предпросмотра.' +
          (last ? '\nПоследняя: ' + clean(last.state + ' · ' + last.delivered + ' / ' + last.failed) : ''),keyboard);
      }
      case 'bcsend': {
        const state = states.get(u.id);
        if (state?.action === 'broadcast_preview' && state.resource === arg && state.expires >= Date.now()) {
          return confirmBroadcast(ctx,u,state);
        }
        return;
      }
      case 'bcstop':
        if (root(u.id) && db.prepare("SELECT id FROM broadcasts WHERE id=? AND state='sending'").get(arg)) setting('broadcast:' + arg,'stop');
        return view(ctx,'Остановка запрошена');
    }
  }

  async function input(ctx: Context, u: User) {
    const state = states.get(u.id);
    if (!state || !admin(u.id) || state.expires < Date.now()) return false;
    if (!can(u.id,state.action,state.resource)) {
      states.delete(u.id);
      return false;
    }
    const text = (ctx.message?.text ?? ctx.message?.caption ?? '').trim();
    if (text.startsWith('/')) return false;
    if (state.action === 'queuelimit') {
      if (!/^[1-5]$/.test(text)) { await ctx.reply('Укажите целое число от 1 до 5.'); return true; }
      states.delete(u.id);
      setting('ai_concurrency',text);
      requests.setLimit(Number(text));
      audit(u.id,'ai_concurrency_changed');
      await view(ctx,'Параллельность сохранена',queueStatus());
      return true;
    }
    if (state.action === 'groupsecurity') {
      try { modules.setSecurityDefaults(JSON.parse(text)); }
      catch { await ctx.reply('JSON не соответствует формату групповых настроек безопасности.'); return true; }
      states.delete(u.id);
      audit(u.id,'group_security_defaults');
      await view(ctx,'Политика безопасности сохранена');
      return true;
    }
    if (state.action === 'globalrp' || state.action === 'globalgif') {
      const [raw,...templates] = text.split('|');
      const name = normalize(raw);
      if (!/^[\p{L}\p{M} -]{1,60}$/u.test(name)) { await ctx.reply('Проверьте название RP-команды.'); return true; }
      const current = db.prepare('SELECT templates,gifs FROM group_rp_commands WHERE chat=0 AND command=?').get(name);
      const preset = Object.hasOwn(rpActions,name) ? rpActions[name as keyof typeof rpActions] : undefined;
      let variants: string[] = current ? JSON.parse(String(current.templates)) : preset?.slice(1).map(verb => '{from} ' + verb + ' {to}.') ?? [];
      let gifs: string[] = current ? JSON.parse(String(current.gifs)) : [];
      if (state.action === 'globalrp') {
        variants = templates.map(item => item.trim());
        if (!variants.length || variants.length > 8 || variants.some(item => !safeRpTemplate(item))) {
          await ctx.reply('Укажите от 1 до 8 безопасных шаблонов с {from} и {to}.');
          return true;
        }
      } else {
        const animation = ctx.message?.animation;
        if (!animation || !variants.length) { await ctx.reply('Нужны GIF и существующая команда.'); return true; }
        gifs = [...new Set([animation.file_id,...gifs])].slice(0,8);
      }
      db.prepare('INSERT OR REPLACE INTO group_rp_commands VALUES (0,?,?,?)').run(name,JSON.stringify(variants),JSON.stringify(gifs));
      states.delete(u.id);
      audit(u.id,'global_rp');
      await view(ctx,'Глобальная RP-команда обновлена');
      return true;
    }
    if (state.action === 'find' && text) {
      states.delete(u.id);
      await listUsers(ctx,text.slice(0,70));
    } else if (state.action === 'pedit') {
      let body = text;
      const file = ctx.message?.document;
      try {
        if (file) {
          if (!(file.file_name ?? '').toLowerCase().endsWith('.txt')) throw new Error('invalid_file');
          const metadata = await ctx.api.getFile(file.file_id);
          if (!metadata.file_path || !/^[\w./-]+$/.test(metadata.file_path) || metadata.file_path.includes('..')) throw new Error('invalid_path');
          body = (await downloadFile('https://api.telegram.org/file/bot' + config.BOT_TOKEN + '/' + metadata.file_path,
            'prompt.txt',file.mime_type,file.file_size,AbortSignal.timeout(15000))).text ?? '';
        }
        validateTemplate(body);
      } catch { await ctx.reply('Проверьте формат TXT, размер и переменные шаблона.'); return true; }
      mark(u.id,'psave',state.resource,body);
      const k = keys();
      button(k,'Сохранить','adm:psave:' + state.resource,'confirm');
      await view(ctx,'Предпросмотр',clean(body.slice(0,2500)),k);
    } else if (state.action === 'broadcast' && text && root(u.id)) {
      const id = randomUUID();
      mark(u.id,'broadcast_preview',id,text.slice(0,3000));
      const k = keys();
      button(k,'Подтвердить рассылку','adm:bcsend:' + id,'confirm');
      await view(ctx,'Предпросмотр',clean(text.slice(0,3000)),k);
    } else if (state.action === 'set' && text) {
      const key = state.resource!;
      const number = ['daily_limit','medium_limit'].includes(key);
      if (['allowed_models','default_model'].includes(key) && text !== '-') {
        const ids = text.split(',').map(id => id.trim());
        if ((key === 'default_model' && ids.length !== 1) || ids.some(id => !app.modelRules.some(rule => rule.id === id))) {
          await ctx.reply('Укажите ID из серверного списка разрешённых моделей или дефис для сброса.');
          return true;
        }
      }
      if ((number && !/^\d{1,5}$/.test(text)) || (key === 'theme' && !['silver','paper'].includes(text))) {
        await ctx.reply('Недопустимое значение.');
        return true;
      }
      states.delete(u.id);
      setting(key,text === '-' && ['allowed_models','default_model'].includes(key) ? '' : text.slice(0,500));
      audit(u.id,'setting_edited');
      await view(ctx,'Настройка сохранена');
    } else if (state.action === 'limit' && /^\d{1,5}$/.test(text) && access.mayManage(u.id,Number(state.resource))) {
      states.delete(u.id);
      setting('limit:' + state.resource,text);
      audit(u.id,'user_limit');
      await showUser(ctx,u,Number(state.resource));
    } else if (state.action === 'buttons') {
      const match = /^([a-z_]+) (.{1,60})$/.exec(text);
      if (!match) { await ctx.reply('Проверьте имя и текст кнопки.'); return true; }
      states.delete(u.id);
      setting('button:label:' + match[1],match[2] === '-' ? '' : match[2]);
      audit(u.id,'button_edited');
      await view(ctx,'Кнопка обновлена');
    } else if (state.action === 'icons' && /^[a-z_]+ (?:0|\d{10,24})$/.test(text)) {
      const [name,id] = text.split(' ');
      states.delete(u.id);
      setting('icon:' + name,id === '0' ? '' : id);
      audit(u.id,'icon_edited');
      await view(ctx,'Иконка обновлена');
    }
    return true;
  }
  return { open, owner, callback, input, stop: async () => {
    shutdown.abort();
    await Promise.allSettled([delivery,signIn,...browserOperations]);
  } };
}
