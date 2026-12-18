import { z } from 'zod';

const env = z.object({
  BOT_TOKEN: z.string().default(''),
  OWNER_TELEGRAM_ID: z.string().default('').refine(value => !value || (/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)))),
  PLAN_USAGE_ENABLED: z.enum(['true','false']).default('false').transform(value => value === 'true'),
  PLAN_LOCAL_SIGNIN_ENABLED: z.enum(['true','false']).default('false').transform(value => value === 'true'),
  MODEL_ALLOWLIST_JSON: z.string().trim().default('[]').transform(value => value || '[]'),
  ENCRYPTION_KEY: z.string().default(''),
  DATABASE_PATH: z.string().default('./data/bot.sqlite'),
  AI_MAX_CONCURRENT_TASKS: z.coerce.number().int().min(1).max(5).default(5),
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

  const ownerId = Number(config.OWNER_TELEGRAM_ID);
  if (config.PLAN_USAGE_ENABLED && (!ownerId || !config.ENCRYPTION_KEY)) {
    throw new Error('Personal Plan Usage requires OWNER_TELEGRAM_ID and ENCRYPTION_KEY');
  }
  if (config.PLAN_LOCAL_SIGNIN_ENABLED && !config.PLAN_USAGE_ENABLED) {
    throw new Error('Local sign-in requires personal ChatGPT Plan Usage');
  }
  return { ...config, ownerId };
}
