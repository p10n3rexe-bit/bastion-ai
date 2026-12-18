import { z } from 'zod';

const env = z.object({
  BOT_TOKEN: z.string().default(''),
  OWNER_TELEGRAM_ID: z.string().default('').refine(value => !value || (/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)))),
  AI_PROVIDER: z.enum(['mock','openai','compatible','chatgpt-plan']).default('mock'),
  ENABLE_PAID_OPENAI: z.enum(['true','false']).default('false'),
  OPENAI_API_KEY: z.string().default(''),
  MODEL_ALLOWLIST_JSON: z.string().default(''),
  OPENAI_MODELS_JSON: z.string().default('[]'),
  ENCRYPTION_KEY: z.string().default(''),
  DATABASE_PATH: z.string().default('./data/bot.sqlite'),
  PLAN_PRIVATE_OWNER_ID: z.coerce.number().int().nonnegative().default(0),
  COMPATIBLE_BASE_URL: z.string().default('http://127.0.0.1:11434/v1'),
  COMPATIBLE_API_KEY: z.string().default(''),
  MAX_CONCURRENT_REQUESTS: z.coerce.number().int().min(1).max(10).default(3),
  MAX_CONCURRENT_RENDERS: z.coerce.number().int().min(1).max(2).default(1),
  BACKUP_INTERVAL_HOURS: z.coerce.number().int().min(0).max(168).default(24),
  BACKUP_RETENTION: z.coerce.number().int().min(1).max(30).default(7),
  METRICS_INTERVAL_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  LOG_LEVEL: z.enum(['silent','fatal','error','warn','info','debug','trace']).default('info'),
  CHROMIUM_PATH: z.string().default(''),
  CUSTOM_EMOJI: z.enum(['true','false']).default('false'),
});

export function configuration(source = process.env) {
  const result = env.safeParse(source);
  if (!result.success) throw new Error('Invalid configuration: ' + result.error.issues.map(issue => issue.path.join('.')).join(', '));
  const config = result.data;

  if (config.AI_PROVIDER === 'openai' && config.ENABLE_PAID_OPENAI !== 'true') throw new Error('Paid OpenAI is disabled');
  if (config.AI_PROVIDER === 'chatgpt-plan' && (!config.PLAN_PRIVATE_OWNER_ID || !config.ENCRYPTION_KEY)) {
    throw new Error('Private Plan Usage requires PLAN_PRIVATE_OWNER_ID and ENCRYPTION_KEY');
  }
  const ownerId = Number(config.OWNER_TELEGRAM_ID);
  if (config.AI_PROVIDER === 'chatgpt-plan' && ownerId !== config.PLAN_PRIVATE_OWNER_ID) {
    throw new Error('Plan Usage must belong to OWNER_TELEGRAM_ID');
  }
  return { ...config, ownerId };
}
