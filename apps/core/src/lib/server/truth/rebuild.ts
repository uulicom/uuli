// Built text made again when what it rests on changed (docs/decisions/2026-12-07_one-truth-layer.md).
// A reader that finds a rendering stale queues one rebuild of that rendering, held
// `REBUILD_HOLD_MS`, so several corrections make one rebuild. Until it runs, and when it cannot
// (no AI picked, or the AI did not answer), the stale parts stay hidden and the claims that replaced
// them show in their place. Only a part whose own claim still stands is written again: a part the
// user said is wrong gets its clean rewrite with the next reveal or Mirror look. A belief whose list
// item moved since it was written is written again too, once a run (`queueMovedBeliefs`).
import {
  dayOf,
  daysBetween,
  dueDay,
  longDateWords,
  type AccessChoice,
  type Claim,
  type ClaimId,
  type RenderingPart
} from '@uuli/contract';
import { memory } from '@uuli/memory';
import { callAi } from '../ai/call.ts';
import { outsideCallLog } from '../ai/call-log.ts';
import { openGate } from '../gate/index.ts';
import type { OutboundLine } from '../gate/types.ts';
import { forgetsSoFar } from '../run-turn.ts';
import { apply, type TruthOp } from './apply.ts';
import type { KeeperNow } from './list.ts';

/** How long a stale rendering waits before it is built again, so corrections batch. */
export const REBUILD_HOLD_MS = 60_000;

/** Builds one rendering again. It reads what stands itself and writes the rendering when done. */
export type Builder = (key: string) => Promise<void>;

interface Queue {
  hold: number;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  /** The truth change each key was last tried at, so a rebuild that could not run is not retried. */
  tried: Map<string, number>;
  builders: Map<string, Builder>;
  /** The beliefs whose list items moved, waiting under `MOVED`, and the run's clock they were found at. */
  moved?: { ids: Set<ClaimId>; now: Date };
}

// On globalThis, so a development reload keeps one queue.
const g = globalThis as unknown as { uuliRebuild?: Queue };
const q: Queue = (g.uuliRebuild ??= {
  hold: REBUILD_HOLD_MS,
  timers: new Map(),
  tried: new Map(),
  builders: new Map()
});

/**
 * The key a corrected belief is written again under: `belief:<its handle>` (round 2, decision 6).
 * Not built text: the belief is a claim, and its rewrite is `rewriteBelief`.
 */
export const BELIEF = 'belief:';

/**
 * The one key every belief whose list item moved is written again under (round 2b, Shape P part 4,
 * decision 8): one AI call for all of them, so a run queues one at most.
 */
export const MOVED = 'moved:';

/** Each kind of built text and its builder, by key prefix, loaded when first needed. */
const BUILT: [string, () => Promise<Builder>][] = [
  ['reveal:', async () => (await import('../reveal/rebuild.ts')).rebuildReveal],
  ['mirror:', async () => (await import('../mirror.ts')).rebuildMirror],
  [BELIEF, async () => async (key) => void (await rewriteBelief(key.slice(BELIEF.length)))],
  [MOVED, async () => async () => void (await rewriteMoved())]
];

/** Sets the builder for keys starting with `prefix` (tests), or puts the built-in one back (null). */
export function rebuildWith(prefix: string, build: Builder | null): void {
  if (build) q.builders.set(prefix, build);
  else q.builders.delete(prefix);
}

/** How long a rebuild is held, in ms (tests shorten it). */
export function rebuildHold(ms = REBUILD_HOLD_MS): void {
  q.hold = ms;
}

async function builderOf(key: string): Promise<Builder | null> {
  for (const [prefix, build] of q.builders) if (key.startsWith(prefix)) return build;
  const found = BUILT.find(([prefix]) => key.startsWith(prefix));
  return found ? found[1]() : null;
}

/** The keys waiting to be built again. */
export const queuedRebuilds = (): string[] => [...q.timers.keys()];

/** Drops every queued rebuild and what was tried (tests, reset). */
export function clearRebuilds(): void {
  for (const t of q.timers.values()) clearTimeout(t);
  q.timers.clear();
  q.tried.clear();
  q.moved = undefined;
}

/**
 * Queues one rebuild of `key`, held so corrections batch. Gives false when it is already queued.
 * The timer never keeps the process alive.
 */
export function queueRebuild(key: string): boolean {
  if (q.timers.has(key)) return false;
  const t = setTimeout(() => {
    q.timers.delete(key);
    // A chat turn that queued it does not trace it as its own call.
    void outsideCallLog(() => rebuildNow(key)).catch((e: unknown) =>
      console.error(`uuli: could not build ${key} again`, e)
    );
  }, q.hold);
  t.unref?.();
  q.timers.set(key, t);
  return true;
}

/**
 * Builds `key` again now, if it is still stale and was not already tried at this state of the
 * truth. Gives whether its builder ran.
 */
export async function rebuildNow(key: string): Promise<boolean> {
  const mem = await memory();
  if (!key.startsWith(BELIEF) && !key.startsWith(MOVED)) {
    const r = await mem.rendering(key);
    if (!r) return false;
    const ids = [...new Set(r.parts.flatMap((p) => p.rests_on))];
    const held = ids.length ? await mem.claims({ ids, statuses: ['standing'] }) : [];
    if (held.length === ids.length) return false;
  }
  const seq = await mem.truthSeq();
  if (q.tried.get(key) === seq) return false;
  q.tried.set(key, seq);
  const build = await builderOf(key);
  if (!build) return false;
  await build(key);
  return true;
}

/** A list item's subject, as a claim's `about` names it: `item:<id>`. */
const ITEM = 'item:';

/** The ids of the list items a claim is about. */
const itemsOf = (c: Pick<Claim, 'about'>): string[] =>
  c.about.filter((a) => a.startsWith(ITEM)).map((a) => a.slice(ITEM.length));

/** The list items these claims are about, as the list stands now (`listRows`), by id. */
async function itemsAbout(claims: readonly Claim[], now: Date): Promise<Map<string, KeeperNow>> {
  const ids = [...new Set(claims.flatMap(itemsOf))];
  if (!ids.length) return new Map();
  const { listRows } = await import('./list.ts');
  return new Map((await listRows({ ids }, { now })).map((k) => [k.id, k]));
}

/**
 * Where the list items each claim is about stand today, in the words the reveal's evidence lines
 * use ("their list: open, they said they would, due Thu 10 Dec, 2 days ahead"), by claim id. Only
 * the user's own list state: no title and no name. A claim about no item has none.
 */
async function listAsides(claims: readonly Claim[], now: Date): Promise<Map<ClaimId, string>> {
  const out = new Map<ClaimId, string>();
  const rows = await itemsAbout(claims, now);
  if (!rows.size) return out;
  const { itemAside } = await import('../passages/item-aside.ts');
  for (const c of claims) {
    const said = itemsOf(c).flatMap((id) => {
      const k = rows.get(id);
      return k ? [itemAside(k, now)] : [];
    });
    if (said.length) out.set(c.id, said.join('; '));
  }
  return out;
}

/**
 * The claims standing in for retired ones under the same handle and writer: a belief written again
 * (its list item moved, or a correction) takes its old claim's place in what cites it.
 */
async function writtenAgain(gone: readonly ClaimId[]): Promise<ClaimId[]> {
  if (!gone.length) return [];
  const mem = await memory();
  const retired = (await mem.claims({ ids: [...new Set(gone)], statuses: ['retired'] })).filter(
    (c) => c.handle
  );
  if (!retired.length) return [];
  const writer = new Map(retired.map((c) => [c.handle!, c.source]));
  return (await mem.claims({ handles: [...writer.keys()], statuses: ['standing'] }))
    .filter((c) => writer.get(c.handle!) === c.source)
    .map((c) => c.id);
}

/** How a part is written again: the writer's exit, its voice, and the claim a new part forms. */
export interface Rewrite {
  exit: 'reveal' | 'mirror';
  /** What the text is, in a few words: "the headline of their reveal". */
  what: string;
  /**
   * A part's first `rests_on` is its own claim (a headline sentence, a Mirror insight): new words
   * get a new claim under the old one's handle, and the old one is retired.
   */
  ownClaim?: boolean;
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['parts'],
  properties: {
    parts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['part', 'text', 'rests_on'],
        properties: {
          part: { type: 'integer' },
          text: { type: 'string' },
          rests_on: { type: 'array', items: { type: 'integer' } }
        }
      }
    }
  }
};

const SYSTEM = (what: string) =>
  `You are Uuli. Some parts of ${what} rest on lines that changed. Write each part listed again, from the numbered lines only. A line the user told Uuli is true and wins over anything else. Say nothing a line does not say, never say again what a line marks as not right, and never call an item their list marks open done. Keep Uuli's voice: second person, plain words, short, warm, no em-dashes. For each part give "part" (its number), "text" (one or two sentences, or "" when nothing is left to say) and "rests_on" (the numbers of the lines it rests on, at least one).`;

/**
 * Writes the stale parts of one rendering again with the user's AI, through `exit`'s gate and
 * ledger, from the claims that still stand under them and the claims that replaced them. Parts
 * whose own claim was replaced are left as they are. Nothing happens with no AI picked, or when the
 * AI does not answer; a Forget while it was asked drops the answer.
 */
export async function rewriteStale(key: string, how: Rewrite): Promise<boolean> {
  const mem = await memory();
  const choice = await mem.getSetting<AccessChoice>('access');
  if (!choice?.agent) return false;
  const { rendering } = await import('./now.ts');
  const now = await rendering(key);
  if (!now || now.fresh) return false;
  const down = now.parts.map((p, n) => ({ p, n })).filter(({ p }) => !p.stands);
  const standing = new Set(
    (
      await mem.claims({
        ids: [...new Set(down.flatMap(({ p }) => p.rests_on))],
        statuses: ['standing']
      })
    ).map((c) => c.id)
  );
  // A part the user said is wrong waits for the next look: its own claim no longer stands.
  const stale = down.filter(({ p }) => !how.ownClaim || standing.has(p.rests_on[0]));
  if (!stale.length) return false;
  // Not a part's own old words: they may say what changed.
  const cited = (keep: (id: ClaimId) => boolean) =>
    stale.flatMap(({ p }) => p.rests_on.filter((id, i) => keep(id) && !(how.ownClaim && i === 0)));
  const pool = await mem.claims({
    ids: [
      ...new Set([
        ...cited((id) => standing.has(id)),
        ...stale.flatMap(({ p }) => p.replacedBy.map((x) => x.claim)),
        ...(await writtenAgain(cited((id) => !standing.has(id))))
      ])
    ]
  });
  if (!pool.length) return false;
  // A line about a list item says where the item stands today, as the reveal's evidence says it.
  const today = new Date();
  const asides = await listAsides(pool, today);
  const lines: OutboundLine[] = pool.map((c, i) => ({
    text: `[${i + 1}] ${c.source === 'you' ? 'You told Uuli: ' : ''}${c.text}${asides.has(c.id) ? ` (${asides.get(c.id)})` : ''}`,
    ...(c.source === 'you' ? { mine: true as const } : {})
  }));
  const forgets = forgetsSoFar();
  const gate = await openGate(how.exit);
  const request = await gate.seal({
    system: [SYSTEM(how.what)],
    prompt: [
      ...(asides.size ? [{ heading: 'Today', lines: [longDateWords(today)] }] : []),
      { heading: 'Lines', lines },
      {
        heading: 'Parts to write again',
        lines: stale.map(({ n }) => `Part ${n + 1}`)
      }
    ]
  });
  const r = await callAi<{ parts: { part: number; text: string; rests_on: number[] }[] }>({
    ...request,
    agent: choice.agent,
    schema: SCHEMA,
    ms: 120_000
  });
  if (!r.ok || forgetsSoFar() !== forgets) return false;
  const fresh = new Set(
    (await mem.claims({ ids: pool.map((c) => c.id), statuses: ['standing'] })).map((c) => c.id)
  );
  const written = new Map<number, RenderingPart>();
  for (const a of r.value.parts ?? []) {
    const n = a.part - 1;
    if (!stale.some((s) => s.n === n) || written.has(n)) continue;
    const rests = [
      ...new Set(a.rests_on.map((i) => pool[i - 1]?.id).filter((id) => id && fresh.has(id)))
    ] as ClaimId[];
    // A part must cite what it rests on, and only what still stands.
    if (!a.text.trim() || !rests.length) continue;
    written.set(n, {
      text: a.text.trim(),
      rests_on: rests,
      ...(now.parts[n].id ? { id: now.parts[n].id } : {})
    });
  }
  // Each rewritten part with an own claim gets a new one; the old one is retired.
  const ops: TruthOp[] = [];
  const own = new Map<number, string>();
  if (how.ownClaim) {
    const olds = new Map(
      (await mem.claims({ ids: [...written.keys()].map((n) => now.parts[n].rests_on[0]) })).map(
        (c) => [c.id, c]
      )
    );
    for (const [n, part] of written) {
      const old = olds.get(now.parts[n].rests_on[0]);
      if (!old?.handle) continue;
      ops.push({ op: 'retire', target: old.id });
      own.set(n, old.handle);
      ops.push({
        op: 'add',
        claim: {
          subject: old.subject,
          about: old.about,
          text: part.text,
          source: old.source,
          force: old.force,
          bound: 'sure',
          confidence: old.confidence,
          receipts: old.receipts,
          handle: old.handle
        }
      });
    }
  }
  const done = ops.length ? await apply('rebuild', ops) : null;
  const added = done ? await mem.claims({ ids: done.added }) : [];
  const parts: RenderingPart[] = [];
  now.parts.forEach((p, n) => {
    const w = written.get(n);
    if (!w) {
      // A stale part not written again stays as it was: hidden, its replacement shown.
      parts.push({ text: p.text, rests_on: p.rests_on, ...(p.id ? { id: p.id } : {}) });
      return;
    }
    const mine = added.find((c) => c.handle === own.get(n));
    parts.push(mine ? { ...w, rests_on: [mine.id, ...w.rests_on] } : w);
  });
  await mem.setRendering({
    key,
    parts,
    builtSeq: await mem.truthSeq(),
    builtAt: new Date().toISOString()
  });
  return true;
}

// ---------------------------------------------------------------------------------------------
// A corrected belief, written again (round 2, Shape B, decision 6).

const BELIEF_SYSTEM = `You are Uuli. The user corrected one of the things you believed about them. Write that belief again as one or two sentences, from the numbered lines only. What the user told Uuli is true and wins over anything else. Say it in your own words, as what you now understand, never as a quote of theirs, and never say again anything the correction says is wrong. Keep Uuli's voice: second person, plain words, short, warm, no em-dashes. Give "text", or "" when nothing is left to say.`;

const BELIEF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: { text: { type: 'string' } }
};

/** The key a rewrite keeps on its new claim, naming the correction it was written from. */
const rewroteKey = (claim: string) => `rewrote:${claim}`;

/**
 * Writes one corrected belief of Uuli's again with the user's AI, through its writer's gate (the
 * reveal's or the Mirror's) and ledger row, one call per correction: from the parts of it the user
 * kept and what they told Uuli in its place. The new belief is a claim of the same writer under the
 * same handle; the part kept until now is retired, so the line in the belief's place is Uuli's,
 * never the user's words, which show under it as "You corrected". Nothing is sent with no AI
 * picked, when the user gave no words, when a never-say rule covers the belief, what they kept or
 * what they said, or when this correction was already written. A Forget while it was asked drops
 * the answer.
 */
export async function rewriteBelief(handle: string): Promise<boolean> {
  const mem = await memory();
  const choice = await mem.getSetting<AccessChoice>('access');
  if (!choice?.agent) return false;
  const { heldUnder } = await import('./now.ts');
  const held = (await heldUnder([handle])).get(handle);
  if (!held || held.stands) return false;
  const first = held.claim;
  if (first.source !== 'uuli.reveal' && first.source !== 'uuli.mirror') return false;
  const said = held.replacedBy.filter((r) => r.mine && r.worded);
  if (!said.length) return false;
  const told = await mem.claims({ ids: said.map((r) => r.claim), statuses: ['standing'] });
  if (!told.length) return false;
  // One call per correction: a belief already written from these words is not written again.
  const done = rewroteKey(told.map((c) => c.id).join('+'));
  if (held.kept.some((c) => c.keys?.includes(done))) return false;
  const exit = first.source === 'uuli.mirror' ? 'mirror' : 'reveal';
  const gate = await openGate(exit);
  // A never-say rule on the belief, what was kept of it or the user's words: nothing leaves.
  const judged = [
    { text: first.text },
    ...held.kept.map((c) => ({ text: c.text })),
    ...told.map((c) => ({
      text: [c.text, c.words].filter(Boolean).join('\n'),
      mine: true as const
    }))
  ];
  const { openMatcher } = await import('../gate/match.ts');
  const verdicts = await (await openMatcher()).judge(judged);
  if (verdicts.some((v) => v !== null)) return false;
  const lines: OutboundLine[] = [
    ...held.kept.map((c) => ({ text: c.text })),
    ...told.map((c) => ({
      text: `You told Uuli: ${c.words?.trim() || c.text}`,
      mine: true as const
    }))
  ].map((l, i) => ({ ...l, text: `[${i + 1}] ${l.text}` }));
  const forgets = forgetsSoFar();
  const request = await gate.seal({
    system: [BELIEF_SYSTEM],
    prompt: [{ heading: 'Lines', lines }]
  });
  const r = await callAi<{ text: string }>({
    ...request,
    agent: choice.agent,
    schema: BELIEF_SCHEMA,
    ms: 120_000
  });
  if (!r.ok || forgetsSoFar() !== forgets) return false;
  const text = r.value.text?.trim() ?? '';
  // The answer could still hold what a rule keeps: then nothing is kept.
  if (!text || (await (await openMatcher()).judge([{ text }]))[0] !== null) return false;
  const ops: TruthOp[] = [
    ...held.kept.map((c): TruthOp => ({ op: 'retire', target: c.id })),
    {
      op: 'add',
      claim: {
        subject: first.subject,
        about: first.about,
        text,
        source: first.source,
        origin: first.origin,
        force: first.force,
        bound: 'sure',
        confidence: first.confidence,
        evidence: first.evidence,
        receipts: first.receipts,
        handle,
        keys: [...(first.keys ?? []), done]
      }
    }
  ];
  return (await apply('rewrite', ops)).change !== null;
}

// ---------------------------------------------------------------------------------------------
// A belief whose list item moved, written again (round 2b, Shape P part 4, decision 8).

/** The most beliefs one call writes again; the rest are found again at the next run. */
export const MOVED_MAX = 8;

/**
 * A belief whose item moved may be written again: a reveal finding, not a topic or the headline. Not
 * a Mirror insight: its look shows its own claim, so retiring that claim would hide it until the
 * next look, which reads the list as it stands anyway.
 */
const isBelief = (c: Claim): boolean =>
  c.source === 'uuli.reveal' &&
  c.slot === null &&
  !c.subject.startsWith('topic:') &&
  !!c.handle &&
  !c.handle.startsWith('headline:');

/**
 * The reveal's beliefs whose list items moved after they were said: the item
 * changed (a press, a close, a new due: its history's last time), or its due day passed. Read by
 * the item's id and its own state, never by words. `skip` holds the claims a run just wrote with
 * the list as it stands. Claim ids, oldest first.
 */
export async function movedBeliefs(
  now: Date,
  skip: ReadonlySet<string> = new Set()
): Promise<ClaimId[]> {
  const mem = await memory();
  const beliefs = (
    await mem.claims({
      sources: ['uuli.reveal'],
      statuses: ['standing', 'contested']
    })
  ).filter((c) => isBelief(c) && !skip.has(c.id) && itemsOf(c).length > 0);
  if (!beliefs.length) return [];
  const rows = await itemsAbout(beliefs, now);
  const { changedAt, stateOf } = await import('#lib/keepers/item-state.ts');
  const today = dayOf(now);
  const moved = (c: Claim): boolean => {
    const said = Date.parse(c.saidAt);
    return itemsOf(c).some((id) => {
      const k = rows.get(id);
      if (!k) return false;
      if (changedAt(k) > said) return true;
      const s = stateOf(k);
      if (s.status !== 'open' || !s.due) return false;
      const due = dueDay(s.due);
      return daysBetween(due, today) > 0 && daysBetween(dayOf(said), due) >= 0;
    });
  };
  return beliefs
    .filter(moved)
    .sort((a, b) => a.seq - b.seq)
    .map((c) => c.id);
}

/**
 * Queues one rewrite of every belief whose list item moved (`movedBeliefs`), at the end of a run:
 * one key, so one AI call a run at most, held like every rebuild. Nothing with no AI picked. A
 * belief the run just wrote again (`skip`) leaves the queue. Gives the beliefs it found.
 */
export async function queueMovedBeliefs(
  now: Date,
  skip: ReadonlySet<string> = new Set()
): Promise<ClaimId[]> {
  const mem = await memory();
  if (!(await mem.getSetting<AccessChoice>('access'))?.agent) return [];
  const ids = await movedBeliefs(now, skip);
  const waiting = new Set<ClaimId>([...(q.moved?.ids ?? [])].filter((id) => !skip.has(id)));
  for (const id of ids) waiting.add(id);
  q.moved = waiting.size ? { ids: waiting, now } : undefined;
  if (waiting.size) queueRebuild(MOVED);
  return ids;
}

const MOVED_SYSTEM = `You are Uuli. Each numbered line is something you believed about the user, with where the list items it rests on stand today in brackets. Those items changed since you wrote it. Write each belief again as one or two sentences, from its line only. An item marked open is not done: say it as open, with its day. Keep Uuli's voice: second person, plain words, short, warm, no em-dashes. For each give "n" (its number) and "text", or "" to leave it as it is.`;

const MOVED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['beliefs'],
  properties: {
    beliefs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['n', 'text'],
        properties: { n: { type: 'integer' }, text: { type: 'string' } }
      }
    }
  }
};

/**
 * Writes the queued beliefs whose list items moved again with the user's AI: one call through the
 * reveal's gate, its ledger row first. Each line is the belief and where its items stand today, at
 * most `MOVED_MAX`. Each one written again is a new claim of the same writer under the same handle, and the old one is retired, in one action the user can undo.
 * Nothing is sent with no AI picked, and nothing about a belief a never-say rule covers. A belief
 * the AI gives no words for stays as it is. A Forget while it was asked drops the answer. Gives how
 * many were written.
 */
export async function rewriteMoved(): Promise<number> {
  const waiting = q.moved;
  q.moved = undefined;
  if (!waiting?.ids.size) return 0;
  const mem = await memory();
  const choice = await mem.getSetting<AccessChoice>('access');
  if (!choice?.agent) return 0;
  const { now } = waiting;
  // Still standing and still moved: a run since may have written one again.
  const still = new Set(await movedBeliefs(now));
  const found = (await mem.claims({ ids: [...waiting.ids].filter((id) => still.has(id)) })).sort(
    (a, b) => a.seq - b.seq
  );
  if (!found.length) return 0;
  const asides = await listAsides(found, now);
  // The rest are found again at the next run.
  const of = found.filter((c) => asides.has(c.id)).slice(0, MOVED_MAX);
  const lineOf = (c: Claim) => `${c.text} (${asides.get(c.id)})`;
  const { openMatcher } = await import('../gate/match.ts');
  const verdicts = await (await openMatcher()).judge(of.map((c) => ({ text: lineOf(c) })));
  const beliefs = of.filter((_, i) => verdicts[i] === null);
  if (!beliefs.length) return 0;
  const gate = await openGate('reveal');
  const forgets = forgetsSoFar();
  const request = await gate.seal({
    system: [MOVED_SYSTEM],
    prompt: [
      { heading: 'Today', lines: [longDateWords(now)] },
      {
        heading: 'Beliefs',
        lines: beliefs.map((c, i): OutboundLine => ({ text: `[${i + 1}] ${lineOf(c)}` }))
      }
    ]
  });
  const r = await callAi<{ beliefs: { n: number; text: string }[] }>({
    ...request,
    agent: choice.agent,
    schema: MOVED_SCHEMA,
    ms: 120_000
  });
  if (!r.ok || forgetsSoFar() !== forgets) return 0;
  const standing = new Set(
    (await mem.claims({ ids: beliefs.map((c) => c.id), statuses: ['standing', 'contested'] })).map(
      (c) => c.id
    )
  );
  const matcher = await openMatcher();
  const ops: TruthOp[] = [];
  const written = new Set<ClaimId>();
  for (const a of r.value.beliefs ?? []) {
    const c = beliefs[a.n - 1];
    const text = a.text?.trim() ?? '';
    if (!c || written.has(c.id) || !text || !standing.has(c.id)) continue;
    // The answer could still hold what a rule keeps: then that belief stays as it was.
    if ((await matcher.judge([{ text }]))[0] !== null) continue;
    written.add(c.id);
    ops.push(
      { op: 'retire', target: c.id },
      {
        op: 'add',
        claim: {
          subject: c.subject,
          about: c.about,
          text,
          source: c.source,
          origin: c.origin,
          force: c.force,
          bound: c.bound,
          confidence: c.confidence,
          evidence: c.evidence,
          receipts: c.receipts,
          handle: c.handle,
          keys: c.keys ?? null
        }
      }
    );
  }
  if (!ops.length) return 0;
  return (await apply('rewrite', ops)).change !== null ? written.size : 0;
}
