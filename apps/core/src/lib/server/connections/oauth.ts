import { randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { localUrl } from '../live/turn.ts';
import { checkedFetch } from '../ai/connection-request.ts';
import { save, type Vault } from './store.ts';

const pending = new Map<string, { id: string; expires: number; verifier: string }>();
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
  let link: string | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: 'Uuli',
      redirect_uris: [redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    },
    state: () => state,
    clientInformation: () =>
      data.values.client_id && data.values.client_secret
        ? { client_id: data.values.client_id, client_secret: data.values.client_secret }
        : data.client,
    saveClientInformation: async (client) => {
      data.client = client;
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
    redirectToAuthorization: (u) => {
      if (!interactive || u.protocol !== 'https:' || !verifier) throw new SignIn();
      cancelAuth(id);
      pending.set(state, { id, verifier, expires: Date.now() + 600000 });
      link = u.href;
    }
  };
  if (callback || !data.tokens || (data.expires && data.expires < Date.now() + 60000)) {
    if (!callback && !interactive && !data.tokens) throw new SignIn();
    const result = await auth(provider, {
      serverUrl: url,
      authorizationCode: callback?.code,
      fetchFn
    });
    if (result !== 'AUTHORIZED') throw new SignIn(link);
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
  } catch {
    return new Response('Sign in again in Uuli.', { status: 400 });
  }
}
