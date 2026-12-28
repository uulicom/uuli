import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { recorded } from './ai/ledger.ts';
import { openGate } from './gate/index.ts';
import { record } from './diagnostics.ts';
import { macDesktop, worktreeDesktop } from './homes.ts';
import { withGithubLogin, validLogin } from './live/github-profile.ts';
import { logins, signedInUser, forgeOutput } from './live/github.ts';

const hidden = 'github-star-hidden';
const prompted = 'github-star-toast';

async function available() {
  const db = await memory();
  const access = await db.getSetting<AccessChoice>('access');
  return !!access && !access.privateMode && !(await db.getSetting<boolean>(hidden));
}

export async function starStatus() {
  if (!(await available())) return { eligible: false };
  const db = await memory();
  const { rows } = await db.db.query(
    `select 1 from chat_messages m join chats c on c.id=m.chat_id
     where m.role='uuli' and not m.failed and coalesce(m.trail->>'stopped','false') <> 'true'
     and coalesce(c.context,'') not like 'handoff:%' limit 6`
  );
  return { eligible: rows.length === 6, prompted: !!(await db.getSetting<boolean>(prompted)) };
}

const cli = {
  enabled: () => macDesktop() || worktreeDesktop(),
  logins,
  signedInUser,
  forgeOutput
};

// Keep the choice short-lived and single use. No login goes into settings or diagnostics.
export function starActions(github = cli) {
  let choice: { id: string; expires: number; accounts: string[] } | undefined;
  let writing = false;
  let claimed = false;
  async function tracked<T>(bytes: number, run: () => Promise<T>) {
    const gate = await openGate('github-star');
    const row = await recorded(
      { gate, to: 'GitHub', profile: null, model: null, tools: false, bytes, pieces: 1 },
      async () => {
        if (!(await available())) throw Error('Unavailable');
        return { ok: true, tokens: null, value: await run() };
      }
    );
    if (!('out' in row)) throw Error('Unavailable');
    return row.out.value;
  }
  return async (
    body:
      { action: 'dismiss' | 'idle' | 'accounts' } | { action: 'star'; login: string; id: string }
  ) => {
    const db = await memory();
    if (body.action === 'dismiss') {
      choice = undefined;
      await db.setSetting(hidden, true);
      return { ok: true };
    }
    const status = await starStatus();
    if (!status.eligible) return { ok: false };
    if (body.action === 'idle') {
      if (status.prompted || claimed) return { ok: false };
      claimed = true;
      try {
        await db.setSetting(prompted, true);
      } finally {
        claimed = false;
      }
      return { ok: true };
    }
    if (!github.enabled() || writing) return { ok: false };
    if (body.action === 'accounts') {
      choice = undefined;
      try {
        const accounts = (await tracked(0, github.logins)).map((a) => a.login).filter(validLogin);
        if (accounts.length) {
          const id = randomUUID();
          choice = { id, accounts, expires: Date.now() + 120000 };
          setTimeout(() => {
            if (choice?.id === id) choice = undefined;
          }, 120000).unref();
          return { ok: true, id, accounts };
        }
      } catch {
        /* The browser works without gh. */
      }
      record('github.star', { outcome: 'unavailable' });
      return { ok: false };
    }
    if (
      body.action !== 'star' ||
      !choice ||
      choice.expires <= Date.now() ||
      body.id !== choice.id ||
      !choice.accounts.includes(body.login)
    )
      return { ok: false };
    choice = undefined;
    writing = true;
    try {
      const path = 'user/starred/uulicom/uuli';
      await tracked(0, () =>
        withGithubLogin(body.login, github.signedInUser, async () => {
          await tracked(path.length, () =>
            github.forgeOutput('gh', [
              'api',
              '--hostname',
              'github.com',
              '--method',
              'PUT',
              path,
              '--silent'
            ])
          );
        })
      );
      record('github.star', { outcome: 'confirmed' });
      await db
        .setSetting(hidden, true)
        .catch(() => record('github.star', { outcome: 'preference-failed' }, 'warn'));
      return { ok: true };
    } catch {
      record('github.star', { outcome: 'failed' }, 'warn');
      return { ok: false };
    } finally {
      writing = false;
    }
  };
}
