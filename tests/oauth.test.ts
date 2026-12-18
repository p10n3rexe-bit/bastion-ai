import { createHash } from 'node:crypto';
import { get } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, expect, it, vi } from 'vitest';
import { signInPlan } from '../src/providers/plan-oauth.js';

afterEach(() => vi.unstubAllGlobals());

it.each([false,true])('registers through PKCE and verifies plan scopes (local launcher: %s)', async localEntry => {
  const keys = await generateKeyPair('RS256');
  const issuer = 'https://auth.openai.com';
  let authorization: URL;
  const tokenUrl = issuer + '/api/accounts/oauth/token';
  const client = 'oaiapp_mock_only';
  const grant = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
  const jwk = { ...await exportJWK(keys.publicKey), alg:'RS256',kid:'mock' };
  const api = vi.fn(async (request: string | URL, init?: RequestInit) => {
    const url = String(request);
    if (url === tokenUrl) {
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('client_id')).toBe(client);
      expect(body.get('resource')).toBe('https://api.openai.com/v1');
      expect(body.get('redirect_uri')).toBe(authorization.searchParams.get('redirect_uri'));
      const proof = createHash('sha256').update(body.get('code_verifier')!).digest('base64url');
      expect(proof).toBe(authorization.searchParams.get('code_challenge'));
      const idToken = await new SignJWT({ nonce:authorization.searchParams.get('nonce') })
        .setProtectedHeader({ alg:'RS256',kid:'mock' }).setIssuer(issuer).setAudience(client)
        .setSubject('test-subject').setExpirationTime('5m').sign(keys.privateKey);
      return Response.json({ access_token:'mock-access',refresh_token:'mock-refresh',
        id_token:idToken,expires_in:3600,scope:grant,token_type:'Bearer' });
    }
    if (url.endsWith('openid-configuration')) return Response.json({
      issuer,jwks_uri:issuer+'/jwks',revocation_endpoint:issuer+'/revoke',
    });
    if (url === issuer + '/jwks') return Response.json({ keys:[jwk] });
    throw new Error('Unplanned external request');
  });
  vi.stubGlobal('fetch',api);
  const call = (url: URL) => new Promise<{status:number; location?:string; cache?:string}>((resolve,reject) => {
    get(url,res => {
      res.resume();
      resolve({status:res.statusCode ?? 0,location:res.headers.location,cache:res.headers['cache-control']});
    }).on('error',reject);
  });
  const auth = await signInPlan('urn:uuid:test-host', async raw => {
    const target = new URL(raw);
    if (localEntry) {
      expect(target.hostname).toBe('127.0.0.1');
      expect(target.pathname).toMatch(/^\/auth\/start\/[A-Za-z0-9_-]{43}$/);
      expect(target.search).toBe('');
      expect((await call(new URL('/auth/start/wrong',target))).status).toBe(400);
      const launched = await call(target);
      expect(launched.status).toBe(303);
      expect(launched.cache).toBe('no-store');
      authorization = new URL(launched.location!);
      expect((await call(target)).status).toBe(410);
    } else authorization = target;
    expect(authorization.origin).toBe(issuer);
    expect(authorization.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(authorization.searchParams.get('agent_name_hint')).toBe('BASTION AI');
    expect(authorization.searchParams.get('ext_agent_host_id')).toBe('urn:uuid:test-host');
    const callback = new URL(authorization.searchParams.get('redirect_uri')!);
    expect(callback.hostname).toBe('127.0.0.1');
    callback.search = new URLSearchParams({state:'invalid',code:'example',client_id:client}).toString();
    expect((await call(callback)).status).toBe(400);
    expect(api).not.toHaveBeenCalled();
    callback.searchParams.set('state',authorization.searchParams.get('state')!);
    expect((await call(callback)).status).toBe(200);
  },undefined,{localEntry});
  expect(auth.subject).toBe('test-subject');
  expect(auth.client).toBe(client);
  expect(auth.scopes).toContain('chatgpt.tokens.use.direct');
});
