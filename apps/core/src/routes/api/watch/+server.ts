import { os } from '@uuli/platform';
import { isLocalProvider } from '#lib/server/gate/provider.ts';
import { providerNotice } from '#lib/server/ai/health.ts';
import { textLimit } from '#lib/server/mcp-grants.ts';
import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { linuxDaySource } from '#lib/flow/day-choice.ts';
import { aiReads, isAiReads } from '#lib/switches.ts';
import { listRows } from '#lib/server/truth/list.ts';
import {
  collecting,
  setAiSort,
  setReads,
  setWatch,
  sweepNow,
  watchState
} from '#lib/server/watch/sweep.ts';

/** Whether Uuli is noting your day, any breather, and what the last sweep did. */
export async function GET() {
  const s = await watchState();
  const mem = await memory();
  const db = mem.db;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const noted = await db.query<{ moments: number }>(
    `select count(*)::int as moments from moments where at >= $1`,
    [today.toISOString()]
  );
  // The list as the truth layer holds it: what is open, and what asks the user to check it.
  const open = await listRows({ status: 'open' });
  const counts = {
    rows: [
      {
        moments: noted.rows[0]?.moments ?? 0,
        open: open.length,
        check: open.filter((k) => k.ask_again || k.asks.length > 0).length
      }
    ]
  };
  const paused = s.on && !!s.pausedUntil && new Date(s.pausedUntil) > new Date();
  const access = await mem.getSetting<AccessChoice>('access');
  return json({
    provider: providerNotice(access),
    // The desktop's local-only entry points need no account names or login probes.
    chatSetup:
      os !== 'linux'
        ? undefined
        : access?.privateMode && !isLocalProvider(access.agent?.cli)
          ? 'private-mode'
          : !access?.agent
            ? 'connect'
            : undefined,
    on: s.on,
    // Private tasks can run with a local model. Balanced mode also checks
    // the chosen profile's access for loopback providers, as callAi does.
    taskLimit:
      os === 'linux' && access?.agent && !access.privateMode
        ? await textLimit(access, access.agent)
        : undefined,
    daySource: os === 'linux' ? linuxDaySource(access) : undefined,
    collecting: collecting(s),
    paused,
    pausedUntil: paused && !s.pausedUntil!.startsWith('9999') ? s.pausedUntil : null,
    pausedIndefinitely: paused && s.pausedUntil!.startsWith('9999'),
    aiSort: s.aiSort,
    messages: !!access?.deep?.messages,
    calendar: !!access?.deep?.calendar,
    mail: !!access?.deep?.mail,
    ai: aiReads(access?.deep),
    lastSweep: s.lastSweep ?? null,
    started: s.started ?? null,
    last: s.last ?? null,
    ...counts.rows[0]
  });
}

/**
 * { action: 'on' | 'off' | 'pause' | 'resume', minutes? } or { aiSort } or { sweep: true }, or the
 * reads Settings switches: { messages }, { calendar }, { mail }, { ai: 'off' | 'first' | 'all' }.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    action?: 'on' | 'off' | 'pause' | 'resume';
    minutes?: number | null;
    aiSort?: boolean;
    sweep?: boolean;
    messages?: boolean;
    calendar?: boolean;
    mail?: boolean;
    ai?: unknown;
  };
  if (body.ai !== undefined && !isAiReads(body.ai))
    return json({ error: "ai is 'off', 'first' or 'all'" }, { status: 400 });
  const ai = isAiReads(body.ai) ? body.ai : undefined;
  if (
    typeof body.messages === 'boolean' ||
    typeof body.calendar === 'boolean' ||
    typeof body.mail === 'boolean' ||
    ai
  )
    await setReads({ messages: body.messages, calendar: body.calendar, mail: body.mail, ai });
  if (typeof body.aiSort === 'boolean') await setAiSort(body.aiSort);
  if (body.action) await setWatch(body.action, body.minutes ?? null);
  if (body.sweep) await sweepNow();
  return json({ ok: true });
}
