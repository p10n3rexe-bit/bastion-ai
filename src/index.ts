import { setTimeout as delay } from 'node:timers/promises';
import { Bot } from 'grammy';
import pino from 'pino';
import { configuration } from './config/env.js';
import { openStore, lockPlanRuntime } from './database/store.js';
import { modelAllowlist, RestrictedProvider } from './security/model-allowlist.js';
import { Access } from './security/access.js';
import { Vault } from './security/vault.js';
import { Accounts } from './admin/accounts.js';
import { ChatGPTPlanProvider, CompatibleProvider, OpenAIAPIProvider, MockProvider } from './providers/providers.js';
import { Renderer } from './services/rendering/render.js';
import { WorkQueue } from './services/queue/queue.js';
import { operations } from './services/operations.js';
import { installBot } from './bot/bot.js';

const config = configuration();
process.umask(0o077);
if (!config.ownerId) throw new Error('Set OWNER_TELEGRAM_ID before starting Telegram polling');
if (!config.BOT_TOKEN) throw new Error('Set BOT_TOKEN before starting Telegram polling');
const log = pino({ level: config.LOG_LEVEL });
const lock = config.AI_PROVIDER === 'chatgpt-plan' ? lockPlanRuntime(config.DATABASE_PATH) : undefined;
const db = openStore(config.DATABASE_PATH);
const accounts = config.AI_PROVIDER === 'chatgpt-plan' ? new Accounts(db, new Vault(config.ENCRYPTION_KEY)) : undefined;
const upstream = config.AI_PROVIDER === 'openai' ? new OpenAIAPIProvider(config.OPENAI_API_KEY)
  : config.AI_PROVIDER === 'compatible' ? new CompatibleProvider(config.COMPATIBLE_BASE_URL, config.COMPATIBLE_API_KEY)
  : accounts ? new ChatGPTPlanProvider(accounts, config.PLAN_PRIVATE_OWNER_ID) : new MockProvider();
const modelRules = modelAllowlist(config.MODEL_ALLOWLIST_JSON || config.OPENAI_MODELS_JSON, upstream.name);
const access = new Access(db, config.ownerId);
const provider = new RestrictedProvider(upstream, modelRules, (id, effort) => access.allowsEffort(id, effort));
const rendering = new Renderer(config.CHROMIUM_PATH);
const requests = new WorkQueue(config.MAX_CONCURRENT_REQUESTS);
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
    onStart: () => log.info({ provider: provider.name }, 'Bastion Core started'),
  });
} catch {
  log.error('Telegram polling failed');
  process.exitCode = 1;
  await stop();
}
