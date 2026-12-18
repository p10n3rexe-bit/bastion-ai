import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const callback = '/auth/callback';
const dynamic = 'dynamic_agent_client';
const required = ['offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'];

export const credentialsSchema = z.object({
  client: z.string().min(1).max(256).refine(client => client !== dynamic),
  subject: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  idToken: z.string().min(1),
  expires: z.number().int().positive(),
  scopes: z.array(z.string()).refine(scopes => required.every(scope => scopes.includes(scope))),
});
export type Credentials = z.infer<typeof credentialsSchema>;
const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  id_token: z.string().optional(),
  token_type: z.string().refine(value => value.toLowerCase() === 'bearer'),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
});

export class OAuthError extends Error {
  constructor(readonly code: string) { super(code); }
}

async function tokenRequest(params: Record<string, string>) {
  const response = await fetch(issuer + '/api/accounts/oauth/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    body: new URLSearchParams({ ...params, resource }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(body);
    const known = ['invalid_grant', 'invalid_client', 'invalid_scope', 'access_denied'];
    throw new OAuthError(error.success && known.includes(error.data.error)
      ? error.data.error : 'token_http_' + response.status);
  }
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) throw new OAuthError('invalid_token_response');
  return parsed.data;
}

async function discovery() {
  const response = await fetch(issuer + '/.well-known/openid-configuration', {
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new OAuthError('discovery_failed');
  return z.object({ issuer: z.literal(issuer), jwks_uri: z.url(), revocation_endpoint: z.url() })
    .parse(await response.json());
}

function trustedUrl(value: string) {
  const url = new URL(value);
  if (url.origin !== issuer || url.username || url.password) throw new OAuthError('invalid_endpoint');
  return url;
}

function assemble(client: string, subject: string, idToken: string, tokens: z.infer<typeof tokenSchema>, previousScopes: string[] = []) {
  const parsed = credentialsSchema.safeParse({
    client, subject, idToken, accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    expires: Date.now() + tokens.expires_in * 1000,
    scopes: tokens.scope?.split(/\s+/).filter(Boolean) ?? previousScopes,
  });
  if (!parsed.success) throw new OAuthError('plan_permission_missing');
  return parsed.data;
}

export async function refreshPlan(prior: Credentials) {
  const tokens = await tokenRequest({
    grant_type: 'refresh_token', client_id: prior.client, refresh_token: prior.refreshToken,
  });
  return assemble(prior.client, prior.subject, prior.idToken, tokens, prior.scopes);
}

export async function revokePlan(prior: Credentials) {
  const metadata = await discovery();
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(trustedUrl(metadata.revocation_endpoint), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ token: prior.refreshToken, token_type_hint: 'refresh_token', client_id: prior.client }),
    }).catch(() => undefined);
    if (response?.status === 200) return true;
    if (response && response.status < 500 && response.status !== 429) return false;
    await new Promise(resolve => setTimeout(resolve, 300 * 2 ** attempt));
  }
  return false;
}

export async function signInPlan(
  hostId: string, display: (url: string) => void | Promise<void>,
  prior?: { client: string; subject: string; idToken?: string },
  options: { localEntry?: boolean; signal?: AbortSignal } = {},
) {
  options.signal?.throwIfAborted();
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  let finish: (value: URL) => void;
  let fail: (error: Error) => void;
  let handled = false;
  const entryPath = options.localEntry ? '/auth/start/' + randomBytes(32).toString('base64url') : undefined;
  let authorizationUrl: string | undefined;
  const secureHeaders = { 'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff' };
  const result = new Promise<URL>((resolve, reject) => { finish = resolve; fail = reject; });
  void result.catch(() => {});
  const server = createServer((request, response) => {
    const address = server.address();
    if (!address || typeof address === 'string' || request.headers.host !== '127.0.0.1:' + address.port ||
        !request.url?.startsWith('/') || request.url.startsWith('//')) {
      response.writeHead(400,secureHeaders).end('Invalid loopback request');
      return;
    }
    const uri = new URL('http://127.0.0.1' + request.url);
    if (request.method === 'GET' && uri.pathname === entryPath && !uri.search) {
      if (!authorizationUrl || handled) { response.writeHead(410,secureHeaders).end('Sign-in link expired'); return; }
      response.writeHead(303,{...secureHeaders,Location:authorizationUrl}).end();
      authorizationUrl = undefined;
      return;
    }
    const supplied = Buffer.from(uri.searchParams.get('state') ?? '');
    const expected = Buffer.from(state);
    if (request.method !== 'GET' || uri.pathname !== callback || handled ||
        supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.writeHead(400,secureHeaders).end('Invalid callback');
      return;
    }
    handled = true;
    response.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8', ...secureHeaders,
    }).end('Return to BASTION AI to see the connection status.');
    finish(uri);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const timeout = setTimeout(() => fail(new OAuthError('callback_timeout')), 180000);
  const abort = () => fail(new OAuthError('authorization_cancelled'));
  options.signal?.addEventListener('abort',abort,{once:true});
  try {
    options.signal?.throwIfAborted();
    const address = server.address();
    if (!address || typeof address === 'string') throw new OAuthError('callback_unavailable');
    const redirect = 'http://127.0.0.1:' + address.port + callback;
    const url = new URL(issuer + '/api/accounts/authorize');
    url.search = new URLSearchParams({
      client_id: prior?.client ?? dynamic, ext_agent_host_id: hostId,
      response_type: 'code', redirect_uri: redirect, resource,
      scope: ['openid', 'profile', 'email', ...required].join(' '),
      state, nonce, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    if (!prior) url.searchParams.set('agent_name_hint', 'BASTION AI');
    if (prior?.idToken) url.searchParams.set('id_token_hint', prior.idToken);
    if (entryPath) authorizationUrl = url.href;
    const displayed = entryPath ? 'http://127.0.0.1:' + address.port + entryPath : url.href;
    const [returned] = await Promise.all([result,Promise.resolve().then(() => display(displayed))]);
    options.signal?.throwIfAborted();
    const params = returned.searchParams;
    if (params.has('error')) throw new OAuthError('authorization_denied');
    const issued = params.get('client_id');
    const client = prior?.client ?? issued;
    const code = params.get('code');
    if (!client || client === dynamic || !code || (issued && issued !== client)) throw new OAuthError('invalid_callback');
    const tokens = await tokenRequest({
      grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: redirect,
    });
    if (!tokens.id_token) throw new OAuthError('missing_id_token');
    const metadata = await discovery();
    const jwks = createRemoteJWKSet(trustedUrl(metadata.jwks_uri));
    const { payload } = await jwtVerify(tokens.id_token, jwks, {
      audience: client, issuer, algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'nonce'],
    }).catch(() => { throw new OAuthError('invalid_id_token'); });
    if (!payload.sub || payload.nonce !== nonce || (prior && payload.sub !== prior.subject)) {
      throw new OAuthError('identity_mismatch');
    }
    options.signal?.throwIfAborted();
    return assemble(client, payload.sub, tokens.id_token, tokens);
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort',abort);
    server.close();
    server.closeAllConnections();
  }
}
