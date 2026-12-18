import { setTimeout as delay } from 'node:timers/promises';
import { Bot } from 'grammy';
import pino from 'pino';
import { configuration } from './config/env.js';
import { openStore, lockPlanRuntime } from './database/store.js';
import { modelAllowlist, RestrictedProvider } from './security/model-allowlist.js';
import { Access } from './security/access.js';
import { Vault } from './security/vault.js';
import { Accounts } from './admin/accounts.js';
import { ChatGPTPlanProvider, DisabledProvider } from './providers/providers.js';
import { Renderer } from './services/rendering/render.js';
import { WorkQueue } from './services/queue/queue.js';
import { operations } from './services/operations.js';
import { installBot } from './bot/bot.js';

const config = configuration();
process.umask(0o077);
if (!config.ownerId) throw new Error('Set OWNER_TELEGRAM_ID before starting Telegram polling');
if (!config.BOT_TOKEN) throw new Error('Set BOT_TOKEN before starting Telegram polling');
const log = pino({ level: config.LOG_LEVEL });
const vault = config.PLAN_USAGE_ENABLED ? new Vault(config.ENCRYPTION_KEY) : undefined;
const modelRules = modelAllowlist(config.MODEL_ALLOWLIST_JSON, 'chatgpt-plan');
const lock = config.DATABASE_PATH === ':memory:' ? undefined : lockPlanRuntime(config.DATABASE_PATH);
const db = openStore(config.DATABASE_PATH);
const accounts = vault ? new Accounts(db, vault) : undefined;
const upstream = accounts ? new ChatGPTPlanProvider(accounts, config.ownerId) : new DisabledProvider();
const access = new Access(db, config.ownerId);
const provider = new RestrictedProvider(upstream, modelRules, (id, effort) => access.allowsEffort(id, effort));
const rendering = new Renderer(config.CHROMIUM_PATH);
const requests = new WorkQueue(config.AI_MAX_CONCURRENT_TASKS, Infinity);
const renders = new WorkQueue(config.MAX_CONCURRENT_RENDERS);
const bot = new Bot(config.BOT_TOKEN, { client: { timeoutSeconds: 30 } });
bot.api.config.use(async (previous,method,payload,signal) => {
  const response = await previous(method,payload,signal);
  if (!response.ok && response.error_code === 429) {
    const seconds = response.parameters?.retry_after ?? 0;
    if (seconds > 0 && seconds <= 12) {
      await delay(seconds * 1000);
      if (!signal?.aborted) return previous(method,payload,signal);
    }
  }
  return response;
});
const stopControl = installBot({ bot, db, config, provider, modelRules, rendering, requests, renders, accounts, log });
bot.catch(error => log.warn({ code: error.error instanceof Error ? error.error.name : 'unknown' }, 'Telegram update failed'));

const stopOperations = operations({
  db, databasePath: config.DATABASE_PATH, logger: log, backupHours: config.BACKUP_INTERVAL_HOURS,
  retention: config.BACKUP_RETENTION, metricSeconds: config.METRICS_INTERVAL_SECONDS,
  status: () => ({ queued: requests.size, rendering: renders.size }),
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  requests.stop();
  renders.stop();
  await Promise.allSettled([bot.stop(), rendering.close(), requests.drain(), renders.drain(), stopOperations(), stopControl()]);
  db.close();
  lock?.close();
}
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });

try {
  await bot.start({
    timeout: 20,
    allowed_updates: ['message','callback_query'],
    onStart: () => {
      stopControl.resumeRequests();
      log.info({ provider: provider.name }, 'Bastion Core started');
    },
  });
} catch {
  log.error('Telegram polling failed');
  process.exitCode = 1;
  await stop();
}
