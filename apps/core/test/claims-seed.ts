// Lines a test writes straight into memory as claims, the way Uuli's writers keep them: the user's
// own lines as theirs, a learned line as the chat's, the rest as their writer's, each under its
// seed id as its handle (a topic under its subject), an ended one ended, and a corrected one
// replaced by the user's words. A vector the test gives goes on the claim, so recall orders claims
// by meaning as the test means it.
//
// Everything else is imported when first used, so a test file can import this before it sets its
// throwaway home: a module that reads the home when loaded must load after.
import type { ClaimId, Confidence, EventId } from '@uuli/contract';
import type { NewClaim } from '../src/lib/server/truth/apply.ts';

/** One line a test seeds: its id is its handle, `by` its writer ('you' for the user's own). */
export interface SeedLine {
  id: string;
  statement: string;
  about: string[];
  kind: 'fact' | 'trait' | 'habit' | 'relationship' | 'interest' | 'pattern';
  confidence: Confidence;
  /** Heard stands; confirmed the user said it holds; corrected they replaced it; ended it stopped. */
  status: 'heard' | 'confirmed' | 'corrected' | 'ended';
  evidence: EventId[];
  since: string;
  until?: string;
  lastConfirmed: string;
  /** The user's correction, word for word, or their own words. */
  yourWords?: string;
  receipts: { source: string; detail: string }[];
  by: string;
  embedding?: number[] | null;
}

const memory = async () => (await import('@uuli/memory')).memory();
const apply: typeof import('../src/lib/server/truth/apply.ts').apply = async (...args) =>
  (await import('../src/lib/server/truth/apply.ts')).apply(...args);
/** The source a chat's learned lines are written as (`LEARNED_BY` in learned.ts). */
const LEARNED_BY = 'uuli.chat';

/** The claim each seeded line stands as now: its own, or the user's word that replaced it. */
const seeded = new Map<string, ClaimId>();

async function vectorOn(id: ClaimId, v: number[] | undefined): Promise<void> {
  if (!v) return;
  await (
    await memory()
  ).db.query(`update claims set embedding = $2::vector where id = $1`, [id, JSON.stringify(v)]);
}

/** Writes each line as a claim. */
export async function seedBeliefs(lines: SeedLine[]): Promise<void> {
  for (const b of lines) {
    const mine = b.by === 'you';
    const subject = b.by === 'uuli.topics' ? (`topic:${b.id}` as const) : 'self';
    const claim: NewClaim = {
      subject,
      about: b.about,
      text: b.statement,
      ...(mine ? { words: b.yourWords ?? b.statement, wordsBy: 'you' as const } : {}),
      source: mine ? 'you' : b.by === LEARNED_BY ? LEARNED_BY : (b.by as NewClaim['source']),
      force: mine ? 'settles' : 'states',
      bound: 'sure',
      saidAt: b.lastConfirmed,
      validFrom: mine ? null : b.since,
      validTo: mine ? null : (b.until ?? null),
      handle: b.by === 'uuli.topics' ? subject : b.id
    };
    const [id] = (await apply('test', [{ op: 'add', claim }])).added;
    if (!id) continue;
    await vectorOn(id, b.embedding ?? undefined);
    seeded.set(b.id, id);
    if (mine || b.by === LEARNED_BY) toldCites.add(id);
    if (b.status === 'ended') await apply('test', [{ op: 'end', target: id }]);
    // Confirmed: the user said it still holds ("Still right?" yes), or made a learned line theirs.
    if (b.status === 'confirmed' && !mine) {
      const made = await apply('test', [
        b.by === LEARNED_BY
          ? {
              op: 'supersede',
              target: id,
              claim: {
                ...claim,
                source: 'you',
                force: 'settles',
                bound: 'exact',
                receipts: [{ source: 'chat', detail: 'learned' }]
              }
            }
          : {
              op: 'answer',
              target: id,
              claim: {
                subject: claim.subject,
                text: `You said this still holds: ${b.statement}`,
                source: 'you',
                force: 'settles',
                bound: 'exact'
              }
            }
      ]);
      // A learned line made theirs stands as the user's claim now.
      if (b.by === LEARNED_BY && made.added[0]) {
        seeded.set(b.id, made.added[0]);
        toldCites.add(made.added[0]);
        await vectorOn(made.added[0], b.embedding ?? undefined);
      }
    }
    if (b.status === 'corrected') {
      const words = b.yourWords ?? `Not true: ${b.statement}`;
      const [fix] = (
        await apply('test', [
          {
            op: 'supersede',
            target: id,
            claim: {
              subject: claim.subject,
              text: words,
              words,
              wordsBy: 'you',
              source: 'you',
              force: 'settles',
              bound: 'exact',
              saidAt: b.lastConfirmed
            }
          }
        ])
      ).added;
      if (fix) {
        seeded.set(b.id, fix);
        toldCites.add(fix);
        await vectorOn(fix, b.embedding ?? undefined);
      }
    }
  }
}

/**
 * The cite recall gives the claim a seeded line stands as: `told:` for what the user said (their
 * own line, a learned line, a correction), else `claim:`. Known when seeded, so it holds after a
 * test clears the claims.
 */
export async function citeFor(seedId: string): Promise<string> {
  const id = seeded.get(seedId);
  if (!id) return `missing:${seedId}`;
  return `${toldCites.has(id) ? 'told' : 'claim'}:${id}`;
}

/** The seeded claims recall cites as told lines. */
const toldCites = new Set<string>();

/** The claim id a seeded line stands as. */
export const claimFor = (seedId: string): ClaimId | undefined => seeded.get(seedId);

/**
 * Calendar nodes a test writes, read into the calendar ahead as the calendar's processor would:
 * one occurrence per node, tied to it, so the truth layer's agenda has them. A read that covers
 * `from` to `to` (two days back to 120 ahead of `now` when not given).
 */
export async function nodesAsCalendar(
  nodes: {
    id: string;
    label: string;
    at?: string | null;
    facts?: Record<string, unknown>;
  }[],
  now: Date,
  read: { from?: Date; to?: Date } = {}
): Promise<void> {
  const mem = await memory();
  const from = read.from ?? new Date(now.getTime() - 2 * 86_400_000);
  const to = read.to ?? new Date(now.getTime() + 120 * 86_400_000);
  await mem.replaceCalendarAhead({
    from: from.toISOString(),
    to: to.toISOString(),
    readAt: now.toISOString(),
    rows: nodes.flatMap((n) => {
      if (!n.at) return [];
      const at = new Date(n.at);
      const allDay = n.facts?.allDay === true;
      const minutes = typeof n.facts?.minutes === 'number' ? n.facts.minutes : 60;
      const local = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return [
        {
          id: `ev:${n.id}`,
          series: null,
          title: n.label,
          at: at.toISOString(),
          end: allDay
            ? new Date(at.getTime() + 86_400_000).toISOString()
            : new Date(at.getTime() + minutes * 60_000).toISOString(),
          allDay,
          day: allDay ? (local(at) as `${number}-${number}-${number}`) : null,
          calendar: 'Home',
          location: null,
          invited: n.facts?.invited !== false,
          cancelled: false,
          people: 0,
          readAt: now.toISOString(),
          node: n.id
        }
      ];
    })
  });
}

/**
 * Every coming calendar node in memory, read into the calendar ahead (`nodesAsCalendar`): for a
 * test that writes calendar nodes the way the scan does and then reads what is coming.
 */
export async function calendarFromNodes(
  now: Date,
  read: { from?: Date; to?: Date } = {}
): Promise<void> {
  const mem = await memory();
  const nodes = (await mem.nodes({ type: 'item' })).filter(
    (n) => n.source === 'calendar' && n.kind === 'upcoming' && n.at
  );
  await nodesAsCalendar(
    nodes.map((n) => ({
      id: n.id,
      label: n.label,
      at: n.at!.toISOString(),
      facts: n.facts as Record<string, unknown>
    })),
    now,
    read
  );
}
