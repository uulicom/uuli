import { randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { localUrl } from '../live/turn.ts';
import { checkedFetch } from '../ai/connection-request.ts';
import { CredentialTooLarge, save, type Vault } from './store.ts';

const pending = new Map<string, { id: string; expires: number; verifier: string; link: string }>();
export function pendingLink(id: string) {
  for (const item of pending.values())
    if (item.id === id && item.expires > Date.now()) return item.link;
}
export function cancelAuth(id: string) {
  for (const [state, item] of pending)
    if (item.id === id || item.expires < Date.now()) pending.delete(state);
}
export function consume(state: string) {
  const item = pending.get(state);
  pending.delete(state);
  if (item && item.expires > Date.now()) return item;
}
export class SignIn extends Error {
  readonly link?: string;
  constructor(link?: string) {
    super('Sign in needed');
    this.link = link;
  }
}
export async function oauth(
  id: string,
  url: string,
  data: Vault,
  interactive: boolean,
  callback?: { code: string; verifier: string },
  fetchFn: typeof fetch = checkedFetch
) {
  const redirectUrl = new URL('/api/connections/callback', localUrl()).href;
  let verifier = callback?.verifier ?? '';
  const state = randomBytes(32).toString('base64url');
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: 'Uuli',
      redirect_uris: [redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: data.client?.client_secret ? 'client_secret_post' : 'none'
    },
    state: () => state,
    clientInformation: () => data.client,
    saveClientInformation: async (client) => {
      data.client = client;
      await save(id, data);
    },
    invalidateCredentials: async (scope) => {
      if (scope === 'verifier' || scope === 'all') verifier = '';
      if (scope === 'discovery' || scope === 'verifier') return;
      if (scope !== 'tokens' && !data.preregistered) delete data.client;
      delete data.tokens;
      delete data.expires;
      await save(id, data);
    },
    tokens: () => data.tokens,
    saveTokens: async (tokens) => {
      data.tokens = tokens;
      data.expires = tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined;
      await save(id, data);
    },
    codeVerifier: () => verifier,
    saveCodeVerifier: (v) => {
      verifier = v;
    },
    redirectToAuthorization: async (u) => {
      if (data.tokens && !data.tokens.refresh_token)
        await provider.invalidateCredentials?.('tokens');
      if (!interactive || u.protocol !== 'https:' || !verifier) throw new SignIn();
      cancelAuth(id);
      if (u.origin === 'https://accounts.google.com') {
        u.searchParams.set('access_type', 'offline');
        u.searchParams.set('prompt', 'consent');
      }
      pending.set(state, { id, verifier, expires: Date.now() + 600000, link: u.href });
    }
  };
  if (callback || !data.tokens || (data.expires && data.expires < Date.now() + 60000)) {
    if (!callback && !interactive && !data.tokens) throw new SignIn();
    const result = await auth(provider, {
      serverUrl: url,
      authorizationCode: callback?.code,
      fetchFn
    });
    if (result !== 'AUTHORIZED') throw new SignIn(pendingLink(id));
  }
  return provider;
}

export async function callback(url: URL) {
  const code = url.searchParams.get('code');
  const flow = consume(url.searchParams.get('state') ?? '');
  try {
    if (!code || !flow) throw Error();
    await (await import('./hub.ts')).run(flow.id, undefined, { code, verifier: flow.verifier });
    return new Response('Connected. Return to Uuli and refresh Connections.', {
      headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
    });
  } catch (e) {
    if (e instanceof CredentialTooLarge)
      return new Response(
        'This sign-in is too large for Uuli to save on Windows. Try another sign-in method.',
        { status: 413, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } }
      );
    return new Response('Sign in again in Uuli.', { status: 400 });
  }
}
