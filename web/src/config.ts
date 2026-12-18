import { isIP } from 'node:net';

export const publicEnv = [
  'PORT','PUBLIC_BASE_URL','TELEGRAM_BOT_USERNAME','CONTACT_EMAIL','PROJECT_OWNER_NAME',
  'OPENAI_OAUTH_ENABLED','OPENAI_CLIENT_ID','OPENAI_REDIRECT_URI','WEB_TRUST_PROXY_IPS',
] as const;

export function readWebConfig(env: NodeJS.ProcessEnv = process.env) {
  function httpsUrl(value: string, key: string, callback = false) {
    if (!value) return undefined;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
          url.pathname !== (callback ? '/auth/openai/callback' : '/')) throw new Error();
      return url;
    } catch { throw new Error('Invalid ' + key); }
  }
  const base = httpsUrl(env.PUBLIC_BASE_URL?.trim() ?? '', 'PUBLIC_BASE_URL');
  const redirect = httpsUrl(env.OPENAI_REDIRECT_URI?.trim() ?? '', 'OPENAI_REDIRECT_URI', true);
  if (redirect && (!base || redirect.origin !== base.origin)) throw new Error('Invalid OPENAI_REDIRECT_URI origin');
  const username = (env.TELEGRAM_BOT_USERNAME ?? '').trim().replace(/^@/,'');
  if (username && !/^[A-Za-z][A-Za-z0-9_]{1,28}bot$/i.test(username)) throw new Error('Invalid TELEGRAM_BOT_USERNAME');
  const contact = (env.CONTACT_EMAIL ?? '').trim();
  if (contact && (contact.length > 254 || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(contact))) {
    throw new Error('Invalid CONTACT_EMAIL');
  }
  const owner = (env.PROJECT_OWNER_NAME ?? '').trim();
  if (owner.length > 140 || /[\u0000-\u001f\u007f]/.test(owner)) throw new Error('Invalid PROJECT_OWNER_NAME');
  const oauth = (env.OPENAI_OAUTH_ENABLED ?? 'false').trim() || 'false';
  if (!['false','true'].includes(oauth)) throw new Error('Invalid OPENAI_OAUTH_ENABLED');
  const client = (env.OPENAI_CLIENT_ID ?? '').trim();
  if (client && !/^[A-Za-z0-9_.:-]{1,256}$/.test(client)) throw new Error('Invalid OPENAI_CLIENT_ID');
  const rawPort = env.PORT?.trim() || '3000';
  if (!/^\d{1,5}$/.test(rawPort) || Number(rawPort) > 65535) throw new Error('Invalid PORT');
  const proxy = (env.WEB_TRUST_PROXY_IPS ?? '').split(',').map(ip=>ip.trim()).filter(Boolean);
  if (proxy.length > 20 || proxy.some(ip => !isIP(ip))) throw new Error('Invalid WEB_TRUST_PROXY_IPS');
  return {
    port: Number(rawPort), base: base?.origin, contact, owner, username,
    telegramUrl: username ? 'https://t.me/' + username : undefined,
    oauthRequested: oauth === 'true', oauthClientConfigured: Boolean(client && redirect),
    proxy: new Set(proxy.map(ip => ip.replace(/^::ffff:/i,''))),
  };
}
export type WebConfig = ReturnType<typeof readWebConfig>;
