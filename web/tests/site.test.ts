import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createWebServer } from '../src/server.ts';
import { readWebConfig } from '../src/config.ts';
import { createOAuthTransactions } from '../src/oauth.ts';
import { publicPaths } from '../src/pages.ts';

const settings = readWebConfig({
  PUBLIC_BASE_URL:'https://bastion.example', TELEGRAM_BOT_USERNAME:'@Bastion_test_bot',
  CONTACT_EMAIL:'operator@example.test', PROJECT_OWNER_NAME:'<script>Example operator</script>',
  OPENAI_OAUTH_ENABLED:'true', OPENAI_CLIENT_ID:'test-client-id-not-public',
  OPENAI_REDIRECT_URI:'https://bastion.example/auth/openai/callback',
  ENCRYPTION_KEY:'test-private-canary', BOT_TOKEN:'test-private-token',
});
const server = createWebServer(settings);
let origin = '';
const get = (path:string,init?:RequestInit) => fetch(origin + path,init);
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(()=>resolve()));
});

describe('BASTION WEB', () => {
  it('serves every public page in RU and EN with metadata, navigation and no secret values',async () => {
    for (const path of publicPaths) {
      for (const locale of ['ru','en']) {
        const response = await get(path + (locale === 'en' ? '?lang=en':''));
        const content = await response.text();
        expect(response.status).toBe(200);
        expect(response.headers.get('content-language')).toBe(locale);
        expect(content).toContain('<html lang="' + locale + '">');
        expect(content).toContain('<meta property="og:title"');
        expect(content).toContain('hreflang="x-default"');
        expect(content).toContain('https://t.me/Bastion_test_bot');
        if (path === '/') expect(content).toContain('<strong>Flash AI</strong>');
        expect(content).not.toContain('test-private-');
        expect(content).not.toContain('test-client-id-not-public');
        expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
        expect(response.headers.get('strict-transport-security')).toContain('max-age=');
        expect(response.headers.get('set-cookie')).toBeNull();
      }
    }
    const contact = await (await get('/contact')).text();
    expect(contact).toContain('mailto:operator@example.test');
    expect(contact).toContain('&lt;script&gt;Example operator&lt;/script&gt;');
    expect(contact).not.toContain('<script>');
  });

  it('caches and compresses pages and exposes only intended assets',async () => {
    const response = await get('/',{headers:{'accept-encoding':'br, gzip;q=0.5'}});
    expect(response.headers.get('content-encoding')).toBe('br');
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    const page = await response.text();
    const css = page.match(/\/static\/v\/[a-f0-9]+\/site\.css/)?.[0];
    expect(css).toBeTruthy();
    expect((await get(css!)).headers.get('cache-control')).toContain('immutable');
    const none = await get('/',{headers:{'if-none-match':response.headers.get('etag')!}});
    expect(none.status).toBe(304);
    const head = await get('/features',{method:'HEAD'});
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect((await get('/robots.txt')).status).toBe(200);
    const sitemap = await (await get('/sitemap.xml')).text();
    expect((sitemap.match(/<loc>/g) ?? []).length).toBe(18);
    expect((await get('/healthz')).status).toBe(200);
    for (const path of ['/admin','/control','/bastion-control','/admin/api','/logs','/.env','/data/bot.sqlite',
      '/static/.env','/static/%2e%2e/.env','/static/icons/%2F..%2F.env','/web/src/config.ts']) {
      const result = await get(path);
      expect(result.status,path).toBe(404);
      expect(await result.text()).not.toContain('test-private-');
    }
    expect((await get('/?lang=<script>')).status).toBe(400);
    expect((await get('/?lang=en&lang=ru')).status).toBe(400);
  });

  it('does not redirect, accept credentials or activate OAuth from flags',async () => {
    for (const path of ['/auth/openai/start','/auth/openai/callback?code=secret-placeholder&state=state-placeholder','/auth/openai/status']) {
      const response = await get(path);
      expect(response.status).toBe(path.endsWith('/status') ? 200 : 503);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).not.toContain('secret-placeholder');
    }
    expect((await get('/auth/openai/start',{method:'POST',body:'token=fake'})).status).toBe(405);
    expect(() => readWebConfig({PUBLIC_BASE_URL:'http://bastion.example'})).toThrow('PUBLIC_BASE_URL');
    expect(() => readWebConfig({TELEGRAM_BOT_USERNAME:'<img onerror=alert(1)>'})).toThrow('TELEGRAM_BOT_USERNAME');
    expect(() => readWebConfig({CONTACT_EMAIL:'x@example.test?token=x'})).toThrow('CONTACT_EMAIL');
    expect(() => readWebConfig({PUBLIC_BASE_URL:'https://bastion.example',OPENAI_REDIRECT_URI:'https://unrelated.example/auth/openai/callback'}))
      .toThrow('OPENAI_REDIRECT_URI origin');
  });

  it('limits unauthenticated OAuth calls without trusting injected forwarding addresses',async () => {
    let blocked: Response | undefined;
    for (let i=0;i<45;i++) {
      const response = await get('/auth/openai/status',{headers:{'x-forwarded-for':'198.51.100.' + i}});
      if (response.status === 429) { blocked = response; break; }
    }
    expect(blocked?.headers.get('retry-after')).toMatch(/^\d+$/);
    expect((await get('/healthz')).status).toBe(200);
  });

  it('binds future PKCE state to its browser and expiry, with one-time consumption',() => {
    const pool = createOAuthTransactions(100,2);
    const browser = 'A'.repeat(43);
    const issue = pool.begin(browser,1000);
    expect(issue.codeChallengeMethod).toBe('S256');
    expect(pool.consume('B'.repeat(43),issue.state,1001)).toBeUndefined();
    const result = pool.consume(browser,issue.state,1002)!;
    expect(result.nonce).toBe(issue.nonce);
    expect(createHash('sha256').update(result.verifier).digest('base64url')).toBe(issue.codeChallenge);
    expect(pool.consume(browser,issue.state,1003)).toBeUndefined();
    const expired = pool.begin(browser,2000);
    expect(pool.consume(browser,expired.state,2100)).toBeUndefined();
  });
});
