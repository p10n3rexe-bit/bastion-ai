import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

type Pending = { browser: string; state: string; verifier: string; nonce: string; expires: number };
const challenge = (value:string) => createHash('sha256').update(value).digest('base64url');

function equal(a:string,b:string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x,y);
}

// The future approved adapter can use this in a private, server-side transaction store.
// No public routes allocate these transactions in the current release.
export function createOAuthTransactions(ttl = 300000, capacity = 256) {
  const pending = new Map<string,Pending>();
  return {
    begin(browser:string, now = Date.now()) {
      if (!/^[A-Za-z0-9_-]{32,128}$/.test(browser)) throw new Error('Invalid browser binding');
      for (const [key,item] of pending) if (item.expires <= now) pending.delete(key);
      if (pending.size >= capacity) throw new Error('OAuth transaction capacity');
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(48).toString('base64url');
      const nonce = randomBytes(32).toString('base64url');
      pending.set(state,{browser:challenge(browser), state, verifier, nonce, expires:now+ttl});
      return {state,nonce,codeChallenge:challenge(verifier),codeChallengeMethod:'S256' as const};
    },
    consume(browser:string,state:string,now = Date.now()) {
      const item = pending.get(state);
      if (!item || item.expires <= now || !equal(item.browser,challenge(browser)) || !equal(item.state,state)) return undefined;
      pending.delete(state);
      return {verifier:item.verifier,nonce:item.nonce};
    },
  };
}

export const oauthStatus = {
  enabled: false,
  state: 'disabled',
  message: 'Public integration is not active.',
} as const;
