import { record, framesOf } from './diagnostics.ts';
import { fullTextAllowed } from './mcp-grants.ts';
import { noteAfterRun } from './note-after-run.ts';
// The one button: scan, guard, check what changed, understand, connect, think, reveal. The scan
// writes what changed to the log; memory's items and things are rebuilt from it. Each step streams
// events to the screen. Only the layer-4 call to the user's own AI leaves the Mac.
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import {
  BUCKETS,
  SOURCE_KINDS,
  type AccessChoice,
  type BucketSlug,
  type RawItem,
  type Reveal,
  type Topic,
  type RunEvent,
  type Withheld
} from '@uuli/contract';
import { decide, itemId, rulesFor } from '@uuli/funnel';
import { memory, memoryEngine, type NodeInput } from '@uuli/memory';
import { embed } from '@uuli/models';
import { agentReveal, localReveal, summarize, type AgentReveal, type Findings } from './think.ts';
import { helpKindFrom } from './help.ts';
import { macDesktop, desktopDev, isLiveScratchCopy, NO_HOME, readHome } from './homes.ts';
import { withDiskNow } from './full-disk.ts';
import { foldersForRun } from './folder-access.ts';
import { joinWithheld, openGate } from './gate/index.ts';
import type { Part } from './gate/types.ts';
import { sphereLines } from './people.ts';
import { onboardingApps, saveOnboardingApps } from './developer-apps.ts';
import { revealAppTime } from './apptime/context.ts';
import { applyRules, projectItems } from './processors/items.ts';
import { projectThings } from './processors/things.ts';
import { inRunTurn } from './run-turn.ts';
import { retrySorts } from './processors/commitments.ts';
import { afterReveal, afterRunState, hold, played, type AfterRunState } from './after-run.ts';
import { embedPassages, EMBED_PER_RUN, EMBED_RUN_MS } from './passages/embed.ts';
import { keepScanPassages } from './passages/keep.ts';
import { revealPassages } from './passages/reveal.ts';
import { unsettledRoles } from './life/relations.ts';
import { keepRelations } from './reveal/relations.ts';
import { scanAll, wholeBodies } from './sources/scan.ts';
import { loadFindTopics } from './topics-engine.ts';
import { topicEntityEdges, topicsBeforeDoor, type FindTopics } from './topics-stage.ts';
import { lookForIdeas } from './ideas.ts';
import { applyLook, onLines } from './mirror.ts';
import { localRevealDiagnostics } from './reveal/diagnostics.ts';
import { buildPacks } from './reveal/packs.ts';
import { STORY_MS } from './reveal/request.ts';
import { notMirror, writeReveal, type Written } from './reveal/write.ts';
import { startSuggesting } from './life/suggest.ts';
import { nameTopics } from './topic-names.ts';
import { endTrace, mark, startTrace, timed } from './timing.ts';
import { here } from './words.ts';
import { forgetOwnerNames } from './owner.ts';
import { gitIdentity } from './writing/name.ts';
import { topicNodes } from './truth/about.ts';
import { formReveal } from './truth/formed.ts';
import { formFindings, formTopics } from './truth/findings.ts';
import { queueMovedBeliefs } from './truth/rebuild.ts';

/** The first word of a name, or null. */
const firstOf = (name: string | null | undefined): string | null =>
  name?.trim().split(/\s+/)[0] || null;

export interface RunState {
  id: string;
  events: RunEvent[];
  done: boolean;
  home?: boolean;
  listeners: Set<(e: RunEvent) => void>;
  /** What the heartbeat says: the step in progress, since when, and any detail. */
  now: { message: string; detail?: string; since: number };
  /**
   * Where the work the run starts and never waits on is: waiting for the reveal to finish
   * playing, running or done (`after-run.ts`); null when it started at once.
   */
  after: () => AfterRunState | null;
}

const g = globalThis as unknown as { uuliRuns?: Map<string, RunState>; uuliCurrent?: string };
g.uuliRuns ??= new Map();

export function getRun(id: string): RunState | undefined {
  return g.uuliRuns!.get(id);
}

export function currentRunId(): string | undefined {
  return g.uuliCurrent;
}

// Release deferred work once the writer ends, so it never competes with the story.
export function continueAtHome(id: string) {
  const run = getRun(id);
  if (!run) return;
  run.home = true;
  if (run.done) played(id);
}

// The request starting a scan finishes long before the scan and its follow-up work do.
export function revealBusy(): boolean {
  const run = g.uuliCurrent && g.uuliRuns!.get(g.uuliCurrent);
  const after = afterRunState();
  return !!(run && !run.done) || after === 'waiting for the reveal' || after === 'running';
}

/** Forgets every run this process remembers (the dev reset). A running one finishes unseen. */
export function forgetRuns(): void {
  g.uuliRuns!.clear();
  g.uuliCurrent = undefined;
}

/**
 * Starts a run, or returns the one still running. `now` is the clock it reads at; the eval pins it.
 * The run holds the run turn (`run-turn.ts`), so a Forget waits for it. With `holdAfterRun` (a run
 * the screen started and will play the reveal of), the work it never waits on (the passages read
 * for meaning, the parts of their life) starts once the reveal has played (`after-run.ts`).
 */
export function startRun(
  choice: AccessChoice,
  opts: { now?: Date; holdAfterRun?: boolean; noteDay?: boolean } = {}
): RunState {
  const prev = g.uuliCurrent ? g.uuliRuns!.get(g.uuliCurrent) : undefined;
  if (prev && !prev.done) return prev;
  const state: RunState = {
    id: randomUUID(),
    events: [],
    done: false,
    listeners: new Set(),
    now: { message: 'Getting ready', since: Date.now() },
    after: () => afterRunState(state.id)
  };
  if (opts.noteDay) noteAfterRun(state);
  if (opts.holdAfterRun) {
    hold(state.id);
    afterReveal(state.id, 'commitments.sort', () => retrySorts());
  }
  g.uuliRuns!.set(state.id, state);
  g.uuliCurrent = state.id;
  void inRunTurn(() => execute(state, choice, opts.now ?? new Date(), !!opts.holdAfterRun));
  return state;
}

// Topic discovery is optional. On failure take the same path as an unavailable engine.
// Never pass the unprocessed bodies to the provider or replace stored topics with an empty set.
export async function discoverTopics(bodies: RawItem[], findTopics: FindTopics, now: Date) {
  try {
    return await timed(
      'topics.before-door',
      () => topicsBeforeDoor(bodies, findTopics, now),
      (t) => ({ bodies: bodies.length, topics: t.stage.topics.length })
    );
  } catch (e) {
    if (desktopDev()) {
      // Only a fixed category, never an exception message or any scanned content.
      const kind =
        e instanceof RangeError
          ? 'range'
          : e instanceof TypeError
            ? 'type'
            : e instanceof Error && e.message === 'embed: the model changed'
              ? 'model changed'
              : 'other';
      console.warn('uuli: skipped topic discovery (' + kind + ')');
    }
    return undefined;
  }
}

/** The item kinds the reveal's summary names and asks the AI to sort: apps and sites. */
const SORTED_KINDS: Partial<Record<RawItem['source'], string[]>> = {
  apps: ['app'],
  browser: ['domain', 'platform'],
  files: ['download-site']
};

/** The node ids each sortable name (apps, sites, entity words) stands for, by lower-cased name. */
function sortedNodes(f: Findings): Map<string, string[]> {
  const ids = new Map<string, string[]>();
  const add = (label: string, id: string) =>
    ids.set(label.toLowerCase(), [...(ids.get(label.toLowerCase()) ?? []), id]);
  for (const i of f.items) if (SORTED_KINDS[i.source]?.includes(i.kind)) add(i.label, itemId(i));
  for (const e of f.entities) add(e.token, `e:${e.token}`);
  return ids;
}

/**
 * Keeps the AI's buckets for later runs by node id (so a file sharing an app's name keeps its own)
 * and moves those nodes now.
 */
async function applyCategories(
  categories: { label: string; bucket: BucketSlug }[],
  sorted: Map<string, string[]>
): Promise<void> {
  const mem = await memory();
  const valid = new Set(BUCKETS.map((b) => b.slug as string));
  const map = (await mem.getSetting<Record<string, BucketSlug>>('bucket-overrides')) ?? {};
  for (const c of categories) {
    if (!valid.has(c.bucket)) continue;
    for (const id of sorted.get(c.label.toLowerCase()) ?? []) map[id] = c.bucket;
  }
  await mem.setSetting('bucket-overrides', map);
  await mem.db.query(
    `update nodes n set bucket = m.bucket
     from jsonb_each_text($1::jsonb) as m(id, bucket)
     where n.id = m.id and n.type in ('item', 'entity')
       and coalesce(n.source, '') not in ('git', 'agents') and coalesce(n.kind, '') <> 'rhythm'
       and not (n.type = 'entity' and exists (select 1 from edges e join nodes i on i.id = e.src
                where e.dst = n.id and e.kind = 'mentions' and i.source = 'git'))`,
    [JSON.stringify(map)]
  );
  await mem.db.query(
    `delete from edges where kind = 'in-bucket' and src in (select id from nodes where type in ('item', 'entity'))`
  );
  await mem.db.query(
    `insert into edges (src, dst, kind, weight)
     select id, 'b:' || bucket, 'in-bucket', 1 from nodes
     where type in ('item', 'entity') and not hidden and bucket is not null
     on conflict do nothing`
  );
}

/**
 * What the run held back, by category: what the door kept out, every item the secrets check hides
 * now, and every logged item it took out later. Each item counts once. Call after `projectItems`.
 * `topics` is what the topic stage held back.
 */
export async function heldBack(
  door: { withheld: Withheld[]; keptOut: string[] },
  topics: ReadonlyMap<string, number> = new Map()
): Promise<Map<string, number>> {
  const mem = await memory();
  const held = new Map(door.withheld.map((w) => [w.category, w.count]));
  for (const [category, count] of topics) held.set(category, (held.get(category) ?? 0) + count);
  const counted = new Set(door.keptOut);
  const add = (category: string) => held.set(category, (held.get(category) ?? 0) + 1);
  const nodes = await mem.nodes({ type: 'item', includeHidden: true });
  for (const n of nodes) if (n.hidden && !counted.has(n.id)) add(n.category ?? 'credentials');

  const inMemory = new Set(nodes.map((n) => n.id));
  const rules = rulesFor('scan', await mem.guardrails());
  for (const r of await mem.snapshot([...SOURCE_KINDS])) {
    if (r.gone || !r.item || inMemory.has(r.itemId) || counted.has(r.itemId)) continue;
    // Only the secrets check takes a logged item out; it names its category, as the door counts it.
    const d = decide(r.item, rules);
    if (d.action === 'drop') add(d.category ?? 'credentials');
  }
  return held;
}

/**
 * Run once the stage's topic nodes are written: the rules as they are now judge them too. Returns
 * the topics still shown, the only ones the AI summary may name.
 */
export async function judgeNewTopics(stageTopics: Topic[]): Promise<Topic[]> {
  await applyRules();
  const shown = new Set((await (await memory()).nodes({ type: 'topic' })).map((n) => n.id));
  return stageTopics.filter((t) => shown.has(`t:${t.id}`));
}

function emit(state: RunState, e: RunEvent): void {
  // A new step resets the heartbeat; heartbeats themselves go only to whoever is watching.
  if (e.type === 'stage') state.now = { message: e.message, since: Date.now() };
  if (e.type !== 'activity') state.events.push(e);
  for (const l of state.listeners) l(e);
}

let fastReveal = true;
/**
 * Turns the fast reveal off or on for this process. Tests of the summary-based reveal, the one a
 * run falls back to, turn it off; the app never does.
 */
export function useFastReveal(on: boolean): void {
  fastReveal = on;
}

export function accessAfterRun(choice: AccessChoice, saved: AccessChoice | null): AccessChoice {
  const privateMode = saved?.privateMode === true || choice.privateMode === true;
  return {
    ...choice,
    photos: choice.photos === undefined ? saved?.photos === true : choice.photos === true,
    aiSeesList: choice.aiSeesList ?? saved?.aiSeesList,
    aiSaves: choice.aiSaves ?? saved?.aiSaves,
    aiReadsText: choice.aiReadsText ?? saved?.aiReadsText,
    liveReads: choice.liveReads ?? saved?.liveReads,
    liveWrites: choice.liveWrites ?? saved?.liveWrites,
    connectedChosen: choice.connectedChosen ?? saved?.connectedChosen,
    liveInstalls: saved?.liveInstalls ?? choice.liveInstalls,
    liveCalendar: saved?.liveCalendar ?? choice.liveCalendar,
    pillMaskText: privateMode || (saved?.pillMaskText ?? choice.pillMaskText ?? true),
    pillWarmText: saved?.pillWarmText ?? choice.pillWarmText,
    pillSees: saved?.pillSees ?? choice.pillSees,
    agentOwnSetup: saved?.agentOwnSetup ?? choice.agentOwnSetup,
    autoCreateFiles: saved?.autoCreateFiles,
    autoEditFiles: saved?.autoEditFiles,
    writeFolders: saved?.writeFolders,
    writeDefaults: saved?.writeDefaults,
    titlesOnly: saved?.titlesOnly ?? choice.titlesOnly,
    ...(privateMode
      ? {
          privateMode: true,
          agent: undefined,
          aiReadsText: false,
          pillSees: false,
          aiSaves: false,
          agentTools: false,
          agentOwnSetup: false,
          liveReads: false,
          liveWrites: false,
          liveInstalls: false,
          liveCalendar: false
        }
      : {})
  };
}

async function execute(
  state: RunState,
  asked: AccessChoice,
  now: Date,
  fromScreen: boolean
): Promise<void> {
  const t0 = Date.now();
  // Full Disk Access as macOS has it now, so a grant since the access screen counts.
  const requested = withDiskNow(asked);
  startTrace(state.id);
  const diagnostics = localRevealDiagnostics(state.id);
  // Proof of life once a second, so a long step never looks stuck.
  const heartbeat = setInterval(() => {
    emit(state, {
      type: 'activity',
      message: state.now.message,
      detail: state.now.detail,
      elapsedMs: Date.now() - t0
    });
  }, 1000);
  const mem = await memory();
  let attemptedStory = false;
  let attemptedSummary = false;
  try {
    const onboarding = fromScreen && !(await mem.latestReveal());
    const revealId = randomUUID();
    let checkpoint: Promise<void> | undefined;
    let earlyStarted = false;
    // A person can quit as soon as the script appears, while the run is still forming claims.
    async function showEarly(reveal: Reveal) {
      earlyStarted = true;
      await checkpoint;
      if (onboarding) await mem.saveReveal(revealId, state.id, reveal, true);
      emit(state, { type: 'reveal', reveal });
    }

    // Only change what setup owns. A rerun must not forget an opt-out set in Settings.
    const saved = await mem.getSetting<AccessChoice>('access');
    const access = accessAfterRun(requested, saved);
    if (access.privateMode) {
      (await import('./telemetry.ts')).pauseTelemetry();
      (await import('./ai/price-updates.ts')).cancelPriceCheck();
      await (await import('./remote/lifetime.ts')).pausePhones();
    }
    const choice = access.privateMode ? access : requested;
    await mem.startRun(state.id, choice);
    // A switch to Private while the scan was starting always wins.
    await mem.db.query(
      `insert into settings (key,value) values ('access',$1::jsonb)
      on conflict (key) do update set value=excluded.value
      where settings.value->>'privateMode' is distinct from 'true' or excluded.value->>'privateMode'='true'`,
      [JSON.stringify(access)]
    );
    if (saved) await (await import('./coordination.ts')).coordinationAccessChanged(saved, access);
    const revealAgent = (await fullTextAllowed(access, choice.agent)) ? choice.agent : null;
    mark('setup.done', { agent: choice.agent?.cli ?? 'local', memory: memoryEngine() ?? null });

    // What the scan read; the fast reveal's stats read it too. No grand total: each source counts
    // in its own unit (messages, apps, commits).
    const read = { items: 0, sources: 0 };

    // Start writing as soon as the scan has its topics, while the door and projections run.
    let fast: Promise<Written | null> = Promise.resolve(null);
    let retrySummary = false;
    let reportPortrait: ((recovered: boolean) => void) | undefined;
    let claudeFailure: Reveal['claudeFailure'];
    let reasonForFallback: 'failed' | 'limit' | 'sign-in' | 'timeout' | 'unreadable' = 'failed';
    const onFailure = (reason: string) => {
      retrySummary = reason === 'empty' || reason === 'rejected';
      if (
        reason === 'limit' ||
        reason === 'sign-in' ||
        reason === 'timeout' ||
        reason === 'unreadable'
      )
        reasonForFallback = reason;
      if (revealAgent?.cli === 'claude' && (reason === 'sign-in' || reason === 'limit'))
        claudeFailure = reason;
    };
    const broad = process.env.UULI_APP === '1' || desktopDev();
    // The stored choice is JSON. Check it again after the local investigation
    // in case the user changed sources, profile or permissions during the scan.
    const stillAllowed = async () => {
      const current = await mem.getSetting<AccessChoice>('access');
      return (
        isDeepStrictEqual(current, JSON.parse(JSON.stringify(access))) &&
        (await fullTextAllowed(current, choice.agent))
      );
    };
    const writeFast = async (
      agent: NonNullable<AccessChoice['agent']>,
      topics: Topic[],
      items: RawItem[]
    ) => {
      const study = broad
        ? await timed(
            'reveal.investigate',
            async () => {
              const { investigate } = await import('./reveal/study.ts');
              return investigate(access, now, items);
            },
            (s) => ({
              scanned: s.evidence.portrait.scanned,
              topics: s.evidence.portrait.packs.length
            })
          )
        : undefined;
      const packs =
        study?.evidence.portrait ??
        (await timed(
          'fast.packs',
          () => buildPacks({ now, topics, diagnostics }),
          (p) => ({
            scanned: p.scanned,
            chars: p.chars
          })
        ));
      if (study && (!packs.packs.length || !(await stillAllowed()))) return null;
      attemptedStory = true;
      const w = await writeReveal(agent, packs, {
        study,
        deferValidation(report) {
          reportPortrait = report;
        },
        onFailure,
        diagnostics,
        now,
        onOpener: () => mark('fast.opener'),
        onChapter: (n) => {
          mark('fast.chapter', { n });
          state.now.detail = `${n} ${n === 1 ? 'chapter' : 'chapters'} written`;
        }
      });
      if (!w) return null;
      // On a login that is not theirs the AI's name may be the login's; theirs is their own.
      if (isLiveScratchCopy()) w.reveal.name = firstOf(gitIdentity(choice)) ?? undefined;
      w.reveal.stats = { sources: read.sources, items: read.items, ms: Date.now() - t0 };
      w.reveal.generatedBy = agent.cli;
      mark('reveal.shown', {
        chapters: w.reveal.chapters?.length ?? 0,
        beats: w.reveal.script.length,
        calls: w.calls.map((c) => ({ id: c.id, firstText: c.firstTextAt, done: c.doneAt }))
      });
      await showEarly(w.reveal);
      return w;
    };

    // 1. Scan (layers 0 and 1), no AI. What changed goes through the door.
    emit(state, { type: 'stage', stage: 'scan', message: `Looking around your ${here.computer}` });
    // The topic stage runs before the door, so a never-stored topic's sites never reach the log.
    const findTopics = await timed('topics.load-engine', () => loadFindTopics());
    const early: { topics?: Awaited<ReturnType<typeof topicsBeforeDoor>> } = {};
    const sourceStart = new Map<string, number>();
    // Desktop, Documents and Downloads are read only once macOS allows it. One never asked is
    // asked now, while the person watches the run start; the saved choice keeps every folder.
    const folders = await timed('scan.folders', () => foldersForRun(choice.folders));
    const scan = await timed('scan.all', () =>
      scanAll(
        { ...choice, folders },
        {
          now,
          onProgress: (progress) => {
            if (progress.phase === 'start') sourceStart.set(progress.source, Date.now());
            else
              mark(`scan.source.${progress.source}`, {
                phase: progress.phase,
                count: progress.count ?? null,
                ms: Date.now() - (sourceStart.get(progress.source) ?? Date.now())
              });
            // A source read only in part still read its items.
            if ((progress.phase === 'done' || progress.phase === 'partial') && progress.count) {
              read.items += progress.count;
              read.sources += 1;
            }
            emit(state, { type: 'scan', progress });
          },
          // 2. Guard: the door applies the built-in categories and the user's own store rules
          // before anything reaches the log.
          onProcessing: () => {
            state.now.detail = 'Preparing your list and message history';
          },
          onDoor: (items) => {
            if (fastReveal && revealAgent)
              fast = writeFast(revealAgent, early.topics?.stage.topics ?? [], items).catch((e) => {
                console.error('uuli: run failed');
                return null;
              });
            mark('door.start');
            emit(state, {
              type: 'stage',
              stage: 'guard',
              message: 'Applying your guardrails first'
            });
          },
          beforeDoor: findTopics
            ? async (bodies) => {
                early.topics = await discoverTopics(bodies, findTopics, now);
              }
            : undefined
        }
      )
    );
    // Pages, searches, documents, commits and prompts become topics, never nodes of their own.
    const { bodies, credential } = scan;

    // 3. Change detection (layer 2) by fingerprint. 4. Understand (layer 3): only new or changed
    // items are embedded; what is hidden is worked out from the rules as they are now.
    emit(state, { type: 'stage', stage: 'diff', message: 'Checking what changed since last time' });
    const { visible, changed } = await timed(
      'project.items',
      () =>
        projectItems({
          now,
          onCompared: () =>
            emit(state, {
              type: 'stage',
              stage: 'understand',
              message: `Understanding it, on this ${here.computer}`
            })
        }),
      (x) => ({ visible: x.visible.length, changed: x.changed })
    );
    emit(state, { type: 'stat', label: 'new or changed', value: changed });
    const withheld = await timed('held-back', () => heldBack(scan, early.topics?.withheld));

    // 5. Connect: things across sources, every node into its bucket. The scanned home's name is
    // never a thing.
    emit(state, { type: 'stage', stage: 'connect', message: 'Connecting the dots' });
    const entities = await timed(
      'project.things',
      () =>
        projectThings(
          visible.map((item) => ({ id: itemId(item), item })),
          readHome() ?? NO_HOME
        ),
      (e) => ({ things: e.length })
    );
    // A copy on a login that is not theirs reads no Mac account: their git identity names them.
    const firstName =
      firstOf(visible.find((i) => i.kind === 'identity')?.label) ??
      (isLiveScratchCopy() ? firstOf(gitIdentity(choice)) : null);

    // 5b. Topics from the stage before the door are written here, on every run with text, a first
    // install read in part too. Only a whole read of the sources with topic text replaces the old
    // ones; after a part read they are added and updated beside them, since a topic missing from a
    // part read may only be unread. Ending one is `formTopics`'s, by its own sources.
    let topics: Topic[] = [];
    let lastChapters = 0;
    const topicBuckets = new Map<string, string>();
    const clustered = !!early.topics && bodies.length > 0;
    if (early.topics && clustered) {
      emit(state, {
        type: 'stage',
        stage: 'connect',
        message: `Finding your topics in ${bodies.length.toLocaleString()} pages, searches and documents`
      });
      const { stage } = early.topics;
      const writeStart = Date.now();
      for (const n of stage.nodes) topicBuckets.set(n.id.slice(2), String(n.bucket));
      if (wholeBodies(scan.phases))
        await mem.deleteNodes(
          (await mem.nodes({ type: 'topic', includeHidden: true })).map((n) => n.id)
        );
      await mem.upsertNodes(stage.nodes);
      await mem.upsertEdges([
        ...stage.nodes.map((n) => ({
          from: n.id,
          to: `b:${n.bucket}`,
          kind: 'in-bucket',
          weight: 1
        })),
        ...topicEntityEdges(stage.nodes, new Set(entities.map((e) => e.token)))
      ]);
      mark('topics.write', { ms: Date.now() - writeStart, nodes: stage.nodes.length });
      topics = await timed(
        'topics.judge',
        () => judgeNewTopics(stage.topics),
        (t) => ({
          topics: t.length
        })
      );
      emit(state, { type: 'stat', label: 'topics', value: topics.length });
    }

    // 5c. The full text: what the scan read with a yes is kept as guarded passages, then embedded
    // on this Mac, newest first, within a time budget. What the guard held counts with the rest.
    if (bodies.length) {
      emit(state, {
        type: 'stage',
        stage: 'connect',
        message: `Keeping the full text, on this ${here.computer}`
      });
      const kept = await timed(
        'passages.keep',
        () => keepScanPassages(bodies, scan.readInFull),
        (k) => ({ bodies: bodies.length, kept: k.kept })
      );
      for (const [category, count] of kept.held)
        withheld.set(category, (withheld.get(category) ?? 0) + count);
      emit(state, { type: 'stat', label: 'passages', value: kept.kept });
    }
    // Read for meaning once the reveal has played (a run from the screen), never beside it: the
    // reveal picks its passages by topic, time and person, never by meaning, so it never waits on
    // this. The watcher's sweep carries on with whatever is left.
    afterReveal(state.id, 'passages.embed', async () => {
      const embedStart = Date.now();
      const v = await embedPassages(EMBED_PER_RUN, EMBED_RUN_MS);
      mark('passages.embed', { ms: Date.now() - embedStart, embedded: v.embedded }, true);
    });

    const counts = await timed('memory.counts', () => mem.counts());
    emit(state, { type: 'stat', label: 'connections', value: counts.edges });
    emit(state, { type: 'stat', label: 'entities', value: counts.entities });

    // The parts of their life, found from what memory now holds and named by their AI, once the
    // reveal has played (a run from the screen). Never waited on: the reveal's summary and the
    // buckets page show them when they are ready.
    // Uuli's ideas follow, so they can name the parts of their life; a failed naming still looks.
    afterReveal(state.id, 'life.buckets', async () => {
      const bucketsStart = Date.now();
      try {
        const s = await startSuggesting(revealAgent);
        mark(
          'life.buckets',
          { ms: Date.now() - bucketsStart, buckets: s.buckets.length, by: s.by },
          true
        );
      } finally {
        const ideasStart = Date.now();
        await lookForIdeas();
        mark('ideas', { ms: Date.now() - ideasStart }, true);
      }
    });

    // 6. Think (layer 4): one call to the user's own AI, or Uuli's own plainer reveal.
    const findings: Findings = {
      items: visible,
      entities,
      withheld: [...withheld.entries()].map(([category, count]) => ({ category, count })),
      credential,
      firstName,
      topics,
      topicBuckets,
      now
    };
    // Their people (only those they described), app time and the words the reveal hears word for
    // word, as the reveal's gate lets them out. A failure leaves that part out.
    const revealGate = await openGate('reveal');
    findings.sphere = await timed('findings.sphere', () => sphereLines(revealGate)).catch(() => []);
    // Whose role is unsettled (the People page and what they told disagree), so none is named.
    findings.relations = await unsettledRoles().catch((e) => {
      console.error('uuli: run failed');
      return undefined;
    });
    const chooseApps = onboarding && macDesktop() && choice.sources.apps;
    let initialApps: ReturnType<typeof onboardingApps> | undefined;
    findings.appTime = await revealAppTime(revealGate, now, (spans) => {
      if (chooseApps) initialApps = onboardingApps(visible, spans, now);
    }).catch(() => {
      console.error('uuli: run failed');
      return undefined;
    });
    if (initialApps) {
      await saveOnboardingApps(mem, initialApps).catch(() =>
        console.error('uuli: could not save initial developer apps')
      );
    }
    // Real passages per topic, in their own words and from their people, as parts for the
    // reveal's prompt, where the gate fences other people's words.
    const passages = await timed(
      'findings.passages',
      () => revealPassages(topics, revealGate, diagnostics),
      (p) => ({ parts: p.length })
    ).catch((e): Part[] => {
      console.error('uuli: run failed');
      return [];
    });
    findings.withheld = joinWithheld(findings.withheld, revealGate.withheld());
    // People are named as the reveal's gate names them, the same "contact N" everywhere.
    findings.speak = revealGate.name;
    const summary = await timed(
      'findings.summarize',
      async () => summarize(findings),
      (sm) => ({
        chars: sm.length,
        passageParts: passages.length,
        items: visible.length,
        things: entities.length,
        topics: topics.length
      })
    );
    // The reveal as the person sees it, from what the AI wrote (or Uuli's own when it could not).
    // What each line of a reveal written from the summary is about: the topics it cites by the ids
    // the summary gives. The fast reveal's lines already carry ids, read from the packs' tags.
    const topicIds = new Set(topics.map((t) => t.id));
    const toReveal = (
      body: AgentReveal,
      by: Reveal['generatedBy'],
      tokens: number | undefined,
      fast = false
    ): Reveal => ({
      headline: body.headline,
      ...(body.headlineRestsOn ? { headlineRestsOn: body.headlineRestsOn } : {}),
      // The Mac's own record of the name wins: the AI login may belong to someone else. On a
      // login that is not theirs, the AI's name is never used.
      name: firstName ?? (isLiveScratchCopy() ? undefined : body.name) ?? undefined,
      observations: fast
        ? body.observations
        : body.observations.map((o) => ({ ...o, about: topicNodes(o.about, topicIds) })),
      questions: body.questions ?? [],
      help: body.help
        ? {
            text: body.help.text,
            evidence: [],
            kind: body.help.kind ?? helpKindFrom(body.help.text)
          }
        : undefined,
      withheld: findings.withheld.sort((a, b) => b.count - a.count),
      chapters: body.chapters,
      script: body.script,
      stats: { sources: read.sources, items: read.items, ms: Date.now() - t0, tokens },
      generatedBy: by,
      ...(revealAgent && by === 'local'
        ? { fellBack: true as const, ...(claudeFailure ? { claudeFailure } : {}) }
        : {}),
      createdAt: new Date().toISOString()
    });
    // Keep one durable local copy while the provider works. The final save updates
    // the same row and keeps the user's Home choice or playback position.
    if (onboarding && !earlyStarted) {
      checkpoint = mem.saveReveal(
        revealId,
        state.id,
        toReveal(localReveal(findings), 'local', undefined),
        true
      );
      await checkpoint;
    }
    emit(state, {
      type: 'stage',
      stage: 'think',
      message: revealAgent
        ? `Asking ${revealAgent.cli === 'claude' ? 'Claude' : revealAgent.cli === 'grok' ? 'Grok Build' : revealAgent.cli === 'agy' ? 'Antigravity' : revealAgent.cli === 'lmstudio' ? 'LM Studio' : revealAgent.cli === 'ollama' ? 'Ollama' : 'Codex'} to put it together`
        : 'Putting it together'
    });
    // Shown as soon as its script is written: the person starts the reveal while
    // the AI names topics and sorts categories, and the run saves everything once it has them.
    let shownEarly: AgentReveal | null = null;
    let showing = Promise.resolve();
    // The fast reveal, when it was written, is the reveal; the old way only when it was not.
    const written = await fast;
    // Only an empty or rejected portrait gets one compact, independently timed summary.
    // Never send the larger request after a timeout or provider failure.
    const agent =
      (attemptedStory && !retrySummary) ||
      (broad && revealAgent && !written && !(await stillAllowed()))
        ? null
        : revealAgent;
    attemptedSummary = !written && !!agent;
    const asked = written
      ? { reveal: written.reveal as AgentReveal, recovered: written.recovered, tokens: undefined }
      : agent
        ? await timed(
            'think.agent-reveal',
            () =>
              agentReveal(agent, summary, {
                ms: STORY_MS,
                compact: attemptedStory,
                onFailure,
                diagnostics,
                withheld: findings.withheld,
                now,
                passages,
                onEarly: (early) => {
                  shownEarly = early;
                  mark('think.early-reveal', {
                    chapters: early.chapters?.length ?? 0,
                    observations: early.observations.length,
                    beats: early.script.length
                  });
                  showing = showEarly(toReveal(early, agent.cli, undefined)).catch(() => {
                    // If the early save failed, show the final script after it lands.
                    shownEarly = null;
                  });
                },
                onProgress: (p) => {
                  const parts = [];
                  if (p.chapters)
                    parts.push(`${p.chapters} ${p.chapters === 1 ? 'chapter' : 'chapters'}`);
                  if (p.observations)
                    parts.push(
                      `${p.observations} ${p.observations === 1 ? 'observation' : 'observations'}`
                    );
                  state.now.detail = parts.length
                    ? `${parts.join(', ')} written${p.latestChapter ? `. Now: "${p.latestChapter}"` : ''}`
                    : 'Reading what Uuli found';
                  if (p.chapters && p.chapters !== lastChapters) {
                    lastChapters = p.chapters;
                    mark('think.chapter', { chapters: p.chapters, chars: p.chars ?? null });
                  }
                }
              }),
            (a) => ({ ok: !!a, tokens: a?.tokens ?? null })
          )
        : null;
    await showing;
    // A reveal already shown stands if the AI then failed: what the person saw is what is saved.
    const body = asked?.reveal ?? shownEarly ?? localReveal(findings);
    // Keep the rejection counts, but only escalate an unrecovered portrait.
    reportPortrait?.(!!(asked || shownEarly) && body.observations.length > 0);
    const by = asked || shownEarly ? choice.agent!.cli : 'local';
    record(
      'reveal.result',
      {
        by,
        ms: Date.now() - t0,
        chapters: body.chapters?.length ?? 0,
        observations: body.observations.length,
        reason: by !== 'local' ? 'generated' : !revealAgent ? 'disabled' : reasonForFallback
      },
      by === 'local' && revealAgent ? 'warn' : 'info'
    );
    mark('think.done', {
      by,
      chapters: body.chapters?.length ?? 0,
      observations: body.observations.length
    });
    const afterStart = Date.now();
    if (asked?.reveal.categories?.length)
      await applyCategories(asked.reveal.categories, sortedNodes(findings));
    if (asked?.reveal.topics?.length) await nameTopics(asked.reveal.topics);
    let reveal = toReveal(body, by, asked?.tokens, !!written && body === written.reveal);

    // Observations join memory, linked to their buckets. The Mirror's lines stay on the Mirror: a
    // pattern underneath is never listed among what Uuli worked out (ruling 3, 2026-12-08).
    const obsNodes: NodeInput[] = reveal.observations.filter(notMirror).map((o) => ({
      id: `o:${o.id}`,
      type: 'observation',
      label: o.claim,
      text: `${o.claim} ${o.evidence.map((e) => e.detail).join('. ')}`,
      bucket: o.bucket,
      weight: o.confidence === 'high' ? 3 : o.confidence === 'medium' ? 2 : 1,
      // A line resting only on list items still open: Memory lists it under "Still open".
      facts: { why: o.why, confidence: o.confidence, ...(o.open ? { open: true } : {}) }
    }));
    if (obsNodes.length) {
      const ov = await timed('after.embed-observations', () =>
        embed(obsNodes.map((n) => n.text ?? n.label))
      );
      obsNodes.forEach((n, i) => (n.embedding = ov[i]));
      const oldObs = (await mem.nodes({ type: 'observation', includeHidden: true })).map(
        (n) => n.id
      );
      await mem.deleteNodes(oldObs);
      await mem.upsertNodes(obsNodes);
      await mem.upsertEdges(
        obsNodes.map((n) => ({ from: n.id, to: `b:${n.bucket}`, kind: 'in-bucket', weight: 2 }))
      );
    }
    // This run's named topics, then the reveal's findings, as claims dated at the run's `now` so a
    // pinned run dates its history. A topic no longer formed ends only when its sources were read
    // in full. Topics go first: each topic node keeps the topic it continues, and a line that cites
    // the topic node is about that topic, the same id run after run.
    if (clustered) {
      const nodes = await mem.nodes({ type: 'topic', includeHidden: true });
      await timed('after.topics', () => formTopics(nodes, now, scan.readInFull));
    }
    // Each observation finds the finding it continues by what it is about, never its words.
    const handles = await timed('after.reveal-findings', () =>
      formFindings(
        'uuli.reveal',
        reveal.observations.map((o) => ({
          text: o.claim,
          about: o.about ?? [],
          confidence: o.confidence,
          receipts: o.evidence.map(({ source, detail }) => ({ source, detail })),
          bucket: o.bucket
        })),
        now
      )
    );
    // Checked against what stands, then built as text that cites: each line carries its claim's
    // id, a line the user already corrected is dropped, and the headline and chapter openers rest
    // on the lines they cite (`formReveal`).
    reveal = await formReveal(reveal, handles, now).catch((e: unknown) => {
      console.error('uuli: run failed');
      return reveal;
    });
    // The fast reveal's Mirror chapter becomes the Mirror's look once its lines have claims: each
    // insight rests on its own line and the lines it builds on, by id, so correcting one of them
    // hides it until it is written again (`onLines`).
    if (written)
      await applyLook(onLines(written.mirror, reveal), now.toISOString()).catch((e: unknown) =>
        console.error('uuli: run failed')
      );
    // Who each person is to the user, as their words state it: tentative until the user says yes.
    if (written?.relations.length)
      await keepRelations(written.relations, now).catch((e: unknown) =>
        console.error('uuli: run failed')
      );
    // A belief this run did not write again, whose list item moved since it was said, is written
    // again: one AI call at most, held, its ledger row first. The lines this run wrote already
    // read the list as it stands.
    const wroteNow = new Set<string>(reveal.observations.flatMap((o) => o.claimId ?? []));
    await queueMovedBeliefs(now, wroteNow).catch((e: unknown) => console.error('uuli: run failed'));
    await mem.saveReveal(revealId, state.id, reveal, onboarding);
    diagnostics?.saved(
      written ? 'packs' : asked ? 'summary' : shownEarly ? 'early-summary' : 'local',
      reveal
    );
    // The user's names are read once and kept, so the next gate must read this reveal's name.
    forgetOwnerNames();
    await mem.setSetting('summary', summary);
    await mem.finishRun(state.id, 'done', {
      ...reveal.stats,
      changed,
      // New rows each source wrote to the log, its gone events included.
      logged: Object.values(scan.admitted).reduce((a, b) => a + b, 0)
    });
    if (fromScreen)
      record('reveal.outcome', {
        outcome:
          by === 'local'
            ? attemptedStory || attemptedSummary
              ? 'fallback'
              : 'disabled'
            : !asked || asked.recovered || (attemptedStory && attemptedSummary)
              ? 'recovered'
              : 'generated'
      });
    mark('after.done', { ms: Date.now() - afterStart });
    emit(state, { type: 'stage', stage: 'done', message: 'Ready' });
    // A reveal already on screen (written the fast way, or shown early) is not sent again.
    if (!shownEarly && !written) emit(state, { type: 'reveal', reveal });
  } catch (e) {
    if (fromScreen && (attemptedStory || attemptedSummary))
      record('reveal.outcome', { outcome: 'failed' });
    record('reveal.failed', { ms: Date.now() - t0 }, 'error', framesOf(e));
    diagnostics?.record({ step: 'failed' });
    console.error('uuli: run failed');
    await mem.finishRun(state.id, 'failed', { error: 'run failed' }).catch(() => {});
    // No reveal will play: what the run held starts now.
    played(state.id);
    emit(state, { type: 'error', message: 'Uuli couldn’t finish the scan. Try again.' });
  } finally {
    clearInterval(heartbeat);
    endTrace();
    state.done = true;
    if (state.home) played(state.id);
  }
}
