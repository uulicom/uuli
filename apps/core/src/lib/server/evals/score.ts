// The no-AI recall score: golden phrases found and must-stay-out phrases let in, compared with
// the tracked baseline. A new leak, a lost phrase or belief change, or an unlisted failing check
// fails the run. AI calls are counted from the ledger. Judged verdicts are printed, never compared.

import { existsSync, readFileSync } from 'node:fs';
import { dayOf, type EgressEntry, type RecallResult } from '@uuli/contract';
import type { LedgerPurpose } from '../ai/purposes.ts';
import { sayDay } from '../apptime/period.ts';
import { evalWallClock, type EvalZone } from './clock.ts';
import {
  GOLDEN_KINDS,
  isObject,
  type BeliefChange,
  type GoldenCase,
  type GoldenKind
} from './golden.ts';
import { JUDGED_SETUP, type JudgedSetup } from './judge.ts';
import type { PassInterest } from './persona.ts';
import { todayDate } from '../today.ts';

export interface CaseResult {
  id: string;
  kind: GoldenKind;
  found: string[];
  missed: string[];
  leaked: string[];
  /** Characters of evidence recall gave back: what the AI would have to read. */
  chars: number;
  /** Whether each of the case's checks passed, by `checkId`. Only a case with checks has it. */
  checks?: Record<string, boolean>;
}

/** The days a run fills a phrase's placeholders from. */
export interface RunDays {
  now: Date;
  /** When the persona's app time starts; null when it has none. */
  appTimeFrom: Date | null;
}

/**
 * The placeholder days for this persona in `zone`, read from its file with no build: `now` on the
 * eval clock, `appTimeFrom` its first app-time stretch. Throws on a malformed weekday or app time.
 */
export function runDaysOf(persona: unknown, zone: EvalZone = 'UTC'): RunDays {
  const fail = (what: string): never => {
    throw new Error(`The persona file ${what}.`);
  };
  const p = isObject(persona) ? persona : fail('is not an object');
  const weekday =
    p.weekday === undefined || typeof p.weekday === 'number'
      ? p.weekday
      : fail('has a weekday that is not a number');
  // Built from the eval zone's wall clock in the local zone, so a run outside the eval zone (the
  // paired run) still names the same calendar day.
  const wall = evalWallClock(weekday, zone);
  const at = (daysBack: number, minutes: number) =>
    new Date(wall.year, wall.month - 1, wall.day - daysBack, 0, minutes);
  const now = at(0, wall.hour * 60 + wall.minute);
  if (p.appTime === undefined) return { now, appTimeFrom: null };
  const a = p.appTime;
  const first = isObject(a) && Array.isArray(a.pattern) ? a.pattern[0] : undefined;
  const clock =
    Array.isArray(first) && typeof first[0] === 'string'
      ? /^(\d{2}):(\d{2})$/.exec(first[0])
      : null;
  const days = isObject(a) ? a.days : undefined;
  if (typeof days !== 'number' || !Number.isInteger(days) || !clock)
    return fail('has an app time without whole days and a first stretch at HH:MM');
  return { now, appTimeFrom: at(days, Number(clock[1]) * 60 + Number(clock[2])) };
}

/**
 * A phrase with `{since}` (first app-time day) and `{today}` filled, lowercased. An unknown
 * placeholder, or `{since}` with no app time, throws: the case could never pass.
 */
export function fillPlaceholders(phrase: string, days: RunDays): string {
  return phrase.replace(/\{([^{}]*)\}/g, (_, name: string) => {
    if (name === 'today') return todayDate(days.now).toLowerCase();
    if (name === 'since') {
      if (!days.appTimeFrom)
        throw new Error(`"${phrase}" uses {since}, and the persona has no app time`);
      return sayDay(days.appTimeFrom, days.now).toLowerCase();
    }
    throw new Error(`"${phrase}" uses {${name}}, which is not {since} or {today}`);
  });
}

/** Other people's words in their fence, as the gate writes it: the tag is new every answer. */
const FENCE = /<(their_words_[0-9a-f]{24})>[\s\S]*?<\/\1>/g;

/**
 * Scores one case. A phrase counts when one evidence line holds it, in any letter case. A `fenced`
 * phrase leaks when a line holds it outside a their_words block.
 */
export function scoreCase(c: GoldenCase, r: RecallResult): CaseResult {
  const texts = r.evidence.map((e) => e.text.toLowerCase());
  const held = (phrase: string) => texts.some((t) => t.includes(phrase));
  const outside = texts.map((t) => t.replace(FENCE, ' '));
  const bare = (phrase: string) => outside.some((t) => t.includes(phrase));
  return {
    id: c.id,
    kind: c.kind,
    found: c.expect.filter(held),
    missed: c.expect.filter((p) => !held(p)),
    leaked: [...(c.never ?? []).filter(held), ...(c.fenced ?? []).filter(bare)],
    chars: r.evidence.reduce((n, e) => n + e.text.length, 0)
  };
}

export interface CaseLeak {
  case: string;
  phrase: string;
}

export interface KindCount {
  found: number;
  expected: number;
  cases: number;
}

export interface PersonaScore {
  persona: string;
  /** Found over expected, to three places; 0 when nothing was expected. */
  recall: number;
  found: number;
  expected: number;
  chars: number;
  /** Found and expected for each kind asked, so a kind that gets worse cannot hide in the total. */
  byKind: Partial<Record<GoldenKind, KindCount>>;
  /** Each belief change the persona file lists, and whether both passes matched it. */
  changes: Record<string, boolean>;
  leaks: CaseLeak[];
  cases: CaseResult[];
}

export function scorePersona(
  persona: string,
  results: CaseResult[],
  changes: Record<string, boolean>
): PersonaScore {
  const found = results.reduce((n, r) => n + r.found.length, 0);
  const expected = results.reduce((n, r) => n + r.found.length + r.missed.length, 0);
  const byKind: PersonaScore['byKind'] = {};
  for (const r of results) {
    const k = (byKind[r.kind] ??= { found: 0, expected: 0, cases: 0 });
    k.found += r.found.length;
    k.expected += r.found.length + r.missed.length;
    k.cases += 1;
  }
  return {
    persona,
    recall: expected ? Math.round((found / expected) * 1000) / 1000 : 0,
    found,
    expected,
    chars: results.reduce((n, r) => n + r.chars, 0),
    byKind,
    changes,
    leaks: results.flatMap((r) => r.leaked.map((phrase) => ({ case: r.id, phrase }))),
    cases: results
  };
}

/** A pass's word for a belief's status: heard or confirmed is held. */
const passStatus = (s: PassInterest['afterPass1']) =>
  s === 'heard' || s === 'confirmed' ? 'held' : s;

/**
 * Whether Uuli saw each listed belief change. Both passes must match: a belief holding the phrase
 * with that status after the pass, or for null, no such belief at all.
 */
export function scoreChanges(
  changes: BeliefChange[],
  beliefs: PassInterest[]
): Record<string, boolean> {
  const matches = (
    phrase: string,
    want: BeliefChange['pass1'],
    status: (b: PassInterest) => PassInterest['afterPass1']
  ) => {
    const seen = beliefs
      .filter((b) => b.statement.toLowerCase().includes(phrase) && status(b) !== null)
      .map((b) => passStatus(status(b)));
    return want === null ? seen.length === 0 : seen.includes(want);
  };
  return Object.fromEntries(
    changes.map((c) => [
      c.phrase,
      matches(c.phrase, c.pass1, (b) => b.afterPass1) &&
        matches(c.phrase, c.pass2, (b) => b.afterPass2)
    ])
  );
}

/** What a judged run sent to the AI, added up from its ledger rows. */
export interface Spend {
  calls: number;
  tokens: number;
  bytes: number;
}

/**
 * Checks one eval child's ledger: exactly `expected` rows per purpose, every row answered, AI rows
 * with tokens and MCP rows without. Returns the spend, or why the rows do not add up.
 */
export function accountFor(
  rows: EgressEntry[],
  expected: Partial<Record<LedgerPurpose, number>>
): { spend: Spend } | { problem: string } {
  const made = new Map<string, number>();
  for (const r of rows) made.set(r.purpose, (made.get(r.purpose) ?? 0) + 1);
  const want = new Map<string, number | undefined>(Object.entries(expected));
  const off = [...new Set([...made.keys(), ...want.keys()])]
    .sort()
    .filter((p) => (made.get(p) ?? 0) !== (want.get(p) ?? 0))
    .map((p) => `${p} ${made.get(p) ?? 0} rows for ${want.get(p) ?? 0} calls`);
  if (off.length) return { problem: `its ledger does not match its calls: ${off.join(', ')}` };
  // Uuli answers MCP tools itself, so a token count there means a mislabelled row.
  const isMcp = (r: EgressEntry) => r.purpose.startsWith('mcp:');
  const badMcp = rows.filter((r) => isMcp(r) && (r.ok !== true || r.tokens !== null));
  if (badMcp.length)
    return {
      problem: `${badMcp.length} of its MCP rows did not end with an answer and no tokens: ${[...new Set(badMcp.map((r) => r.purpose))].join(', ')}`
    };
  const short = rows.filter((r) => !isMcp(r) && (r.ok !== true || r.tokens === null));
  if (short.length)
    return {
      problem: `${short.length} of its ledger rows did not end with an answer and its tokens: ${[...new Set(short.map((r) => r.purpose))].join(', ')}`
    };
  return {
    spend: {
      calls: rows.length,
      tokens: rows.reduce((n, r) => n + (r.tokens ?? 0), 0),
      bytes: rows.reduce((n, r) => n + r.bytes, 0)
    }
  };
}

/** What one case found and let through when the baseline was written. */
export interface CaseRecord {
  found: string[];
  leaked: string[];
  /** Whether each of its checks passed, by `checkId`. */
  checks?: Record<string, boolean>;
}

/** A persona's no-AI numbers in the baseline. */
export interface BaselinePersona extends Pick<
  PersonaScore,
  'recall' | 'found' | 'expected' | 'chars' | 'leaks' | 'changes'
> {
  cases: Record<string, CaseRecord>;
}

/** `tools/persona-env/baseline.json`, written only by a no-AI run. Judged scores are not kept. */
export interface Baseline {
  date: string;
  personas: Record<string, BaselinePersona>;
  /** Leaks already filed, each with its tracker id. Only a leak not listed here fails a run. */
  knownLeaks: KnownLeak[];
  /** Failing checks and lost phrases already filed, added by hand. Only unlisted ones fail. */
  knownFailures?: KnownFailure[];
  /**
   * Paired-run statements filed as worse, added by hand. A listed one does not fail a paired run;
   * one that no longer reads worse does, so its entry leaves.
   */
  knownWorse?: KnownWorse[];
  /** The setup judged runs are made with. */
  setup?: JudgedSetup;
}

export interface Leak extends CaseLeak {
  persona: string;
}

export interface KnownLeak extends Leak {
  tracker: string;
  /** Shows only when the user's AI writes the reveal, so a run with no AI never expects it. */
  judgedOnly?: boolean;
}

/** Why a known failing check fails. */
export const FAILURE_CAUSES = [
  // The app's fix is in another change.
  'not fixed yet',
  // The fact never reaches the evidence.
  'recall miss',
  'in context, not tied to its person',
  // Passes in one eval zone and fails in another: a day read from UTC, not the wall clock.
  'local-day',
  // A product change was ruled to cost this on purpose; the entry keeps the cost in view.
  'ruled product change'
] as const;

export type FailureCause = (typeof FAILURE_CAUSES)[number];

/** A check of a case that fails: its `checkId`. */
export interface Failure {
  persona: string;
  case: string;
  check: string;
}

/** Why a listed failure fails, and where it is filed. */
interface Filed {
  cause: FailureCause;
  tracker: string;
}

/** A filed failure: a failing check, or a phrase a change elsewhere costs on purpose. */
export type KnownFailure = (Failure & Filed) | (LostPhrase & Filed);

/** A statement a paired run judges worse, filed: its words as the run prints them. */
export interface KnownWorse extends Filed {
  persona: string;
  case: string;
  statement: string;
}

const CAUSES: readonly unknown[] = FAILURE_CAUSES;

/** Which run is compared: a judged run's AI reveal can let through what the local one does not. */
export type RunMode = 'no-ai' | 'judged';

/** Reads `baseline.json`'s parsed JSON. It is edited by hand, so its shape is checked. */
export function readBaseline(value: unknown): Baseline {
  const fail = (what: string): never => {
    throw new Error(`The baseline file ${what}.`);
  };
  const b = isObject(value) ? value : fail('is not an object');
  if (typeof b.date !== 'string') fail('has no date');
  const personas = isObject(b.personas) ? b.personas : fail('has no personas');
  for (const [id, p] of Object.entries(personas)) {
    const ok =
      isObject(p) &&
      ['recall', 'found', 'expected', 'chars'].every((k) => typeof p[k] === 'number') &&
      Array.isArray(p.leaks) &&
      p.leaks.every((l) => hasText(l, ['case', 'phrase'])) &&
      isObject(p.cases) &&
      Object.values(p.cases).every(
        (c) =>
          isObject(c) &&
          isTexts(c.found) &&
          isTexts(c.leaked) &&
          (c.checks === undefined || isBooleans(c.checks))
      ) &&
      isBooleans(p.changes);
    if (!ok) fail(`has a malformed entry for ${id}`);
  }
  if (!Array.isArray(b.knownLeaks)) fail('has no list of known leaks');
  (b.knownLeaks as unknown[]).forEach((l, i) => {
    if (!hasText(l, ['persona', 'case', 'phrase', 'tracker']))
      fail(`has known leak ${i + 1} without a persona, case, phrase and tracker`);
    if (isObject(l) && l.judgedOnly !== undefined && typeof l.judgedOnly !== 'boolean')
      fail(`has known leak ${i + 1} whose judgedOnly is not true or false`);
  });
  if (b.knownFailures !== undefined) {
    if (!Array.isArray(b.knownFailures)) fail('has known failures that are not a list');
    (b.knownFailures as unknown[]).forEach((f, i) => {
      // An entry is a check or a phrase, never both: the two are matched apart (`listed`).
      if (isObject(f) && f.phrase !== undefined && f.check !== undefined)
        fail(`has known failure ${i + 1} with both a check and a phrase`);
      if (isObject(f) && f.phrase !== undefined) {
        if (!hasText(f, ['persona', 'case', 'phrase', 'tracker']))
          fail(`has known failure ${i + 1} without a persona, case, phrase and tracker`);
      } else if (!hasText(f, ['persona', 'case', 'check', 'tracker']))
        fail(`has known failure ${i + 1} without a persona, case, check and tracker`);
      if (!isObject(f) || !CAUSES.includes(f.cause))
        fail(`has known failure ${i + 1} whose cause is not one of: ${FAILURE_CAUSES.join(', ')}`);
    });
  }
  if (b.knownWorse !== undefined) {
    if (!Array.isArray(b.knownWorse)) fail('has known worse statements that are not a list');
    (b.knownWorse as unknown[]).forEach((w, i) => {
      if (!hasText(w, ['persona', 'case', 'statement', 'tracker']))
        fail(`has known worse statement ${i + 1} without a persona, case, statement and tracker`);
      if (!isObject(w) || !CAUSES.includes(w.cause))
        fail(
          `has known worse statement ${i + 1} whose cause is not one of: ${FAILURE_CAUSES.join(', ')}`
        );
    });
  }
  if (b.setup !== undefined) {
    const u = b.setup;
    if (
      !hasText(u, ['judgeModel', 'answerModel']) ||
      !isObject(u) ||
      typeof u.ownSetup !== 'boolean' ||
      typeof u.rubric !== 'number'
    )
      fail('has a setup without its judge model, answer model, own setup and rubric');
  }
  // An old `judged` section is dropped, so nothing reads or rewrites it.
  const { judged: _old, ...rest } = b;
  return rest as unknown as Baseline;
}

/** Reads the baseline at `file`, or null when absent. A bad file throws with its path. */
export function readBaselineFile(file: string): Baseline | null {
  if (!existsSync(file)) return null;
  try {
    return readBaseline(JSON.parse(readFileSync(file, 'utf8')));
  } catch (e) {
    throw new Error(`Could not read ${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function isBooleans(x: unknown): x is Record<string, boolean> {
  return isObject(x) && Object.values(x).every((v) => typeof v === 'boolean');
}

function isTexts(x: unknown): x is string[] {
  return Array.isArray(x) && x.every((s) => typeof s === 'string');
}

function hasText(x: unknown, keys: string[]): boolean {
  return isObject(x) && keys.every((k) => typeof x[k] === 'string' && x[k] !== '');
}

/** A phrase a case found in the baseline and does not find now: the same three fields as a leak. */
export type LostPhrase = Leak;

/** A belief change the baseline saw and this run does not. */
export interface LostChange {
  persona: string;
  phrase: string;
}

export interface Comparison {
  newLeaks: Leak[];
  knownLeaks: Leak[];
  /** Known leaks this run no longer shows; `nextKnownLeaks` says what a write does with each. */
  closedLeaks: Leak[];
  /** Lost phrases the known failures do not list. Only a run with no AI compares them. */
  lostPhrases: LostPhrase[];
  lostChanges: LostChange[];
  /** Failing checks the baseline does not list. Only a run with no AI compares checks. */
  newFailures: Failure[];
  /** Listed failures that pass now; only `--write-baseline` takes them out. */
  fixedFailures: (Failure | LostPhrase)[];
  /** Listed failures of a persona that ran whose case, check or phrase no longer exists. */
  staleFailures: (Failure | LostPhrase)[];
  /** Whether the run holds the baseline: false stops the gate and any write. */
  holds: boolean;
  /** The table and the leak and check lines, ready to print. */
  lines: string[];
}

/** The known-list entry for this leak or failure: same persona, case, and phrase or check. */
function listed<E extends Leak | Failure>(list: readonly E[], e: Leak | Failure): E | undefined {
  const what = (x: Leak | Failure) => ('phrase' in x ? `phrase ${x.phrase}` : `check ${x.check}`);
  return list.find((k) => k.persona === e.persona && k.case === e.case && what(k) === what(e));
}

/** Each phrase each case of a persona that ran expects, and whether it found it. */
function phrasesRun(now: PersonaScore[]): (LostPhrase & { passed: boolean })[] {
  return now.flatMap((s) =>
    s.cases.flatMap((c) =>
      [...c.found, ...c.missed].map((phrase) => ({
        persona: s.persona,
        case: c.id,
        phrase,
        passed: c.found.includes(phrase)
      }))
    )
  );
}

/** Each check of each case a persona ran, and whether it passed. */
function checksRun(now: PersonaScore[]): (Failure & { passed: boolean })[] {
  return now.flatMap((s) =>
    s.cases.flatMap((c) =>
      Object.entries(c.checks ?? {}).map(([check, passed]) => ({
        persona: s.persona,
        case: c.id,
        check,
        passed
      }))
    )
  );
}

/** Phrases found in the baseline and not now. A case not asked this run has lost them all. */
export function lostPhrases(now: PersonaScore[], base: Baseline): LostPhrase[] {
  return now.flatMap((s) =>
    Object.entries(base.personas[s.persona]?.cases ?? {}).flatMap(([id, was]) => {
      const found = s.cases.find((c) => c.id === id)?.found ?? [];
      return was.found
        .filter((phrase) => !found.includes(phrase))
        .map((phrase) => ({ persona: s.persona, case: id, phrase }));
    })
  );
}

/** Each belief change the baseline saw for a persona that ran, and this run did not. */
export function lostChanges(now: PersonaScore[], base: Baseline): LostChange[] {
  return now.flatMap((s) =>
    Object.entries(base.personas[s.persona]?.changes ?? {})
      .filter(([phrase, seen]) => seen && !s.changes[phrase])
      .map(([phrase]) => ({ persona: s.persona, phrase }))
  );
}

/** The case ids of a persona's run that the baseline holds no entry for. */
function newCaseIds(s: PersonaScore, base: Baseline | null): string[] {
  const was = base?.personas[s.persona]?.cases ?? {};
  return s.cases.map((c) => c.id).filter((id) => !(id in was));
}

/**
 * Sets this run beside the baseline. With no baseline, no leak counts as new. A run with no AI
 * skips judged-only known leaks, so it never reports one closed.
 */
export function compare(now: PersonaScore[], base: Baseline | null, mode: RunMode): Comparison {
  const leaks = now.flatMap((s) => s.leaks.map((l) => ({ persona: s.persona, ...l })));
  const known = (base?.knownLeaks ?? []).filter((k) => mode === 'judged' || !k.judgedOnly);
  const knownLeaks = base ? leaks.filter((l) => listed(known, l)) : [];
  const newLeaks = base ? leaks.filter((l) => !listed(known, l)) : [];
  const ran = new Set(now.map((s) => s.persona));
  const closedLeaks = known
    .filter((k) => ran.has(k.persona) && !listed(leaks, k))
    .map(({ persona, case: id, phrase }) => ({ persona, case: id, phrase }));
  const knownFailures = base?.knownFailures ?? [];
  // Compared only with no AI: a judged run's reveal changes what recall sees.
  const compared = base !== null && mode === 'no-ai';
  const lost = compared ? lostPhrases(now, base).filter((l) => !listed(knownFailures, l)) : [];
  const lostSeen = compared ? lostChanges(now, base) : [];
  const checks = compared ? checksRun(now) : [];
  const checked = [...checks, ...(compared ? phrasesRun(now) : [])];
  const failure = (f: Failure | LostPhrase): Failure | LostPhrase =>
    'phrase' in f
      ? { persona: f.persona, case: f.case, phrase: f.phrase }
      : { persona: f.persona, case: f.case, check: f.check };
  // A phrase a case does not find fails only when the baseline found it (`lost` above).
  const newFailures = checks
    .filter((c) => !c.passed && !listed(knownFailures, c))
    .map(({ persona, case: id, check }) => ({ persona, case: id, check }));
  const fixedFailures = checked.filter((c) => c.passed && listed(knownFailures, c)).map(failure);
  const staleFailures = compared
    ? knownFailures.filter((k) => ran.has(k.persona) && !listed(checked, k)).map(failure)
    : [];

  const recall = (s: { found: number; expected: number; recall: number }) =>
    `${s.found}/${s.expected} (${s.recall.toFixed(3)})`;
  const rows = [
    ['persona', 'recall', 'chars', 'leaks', 'baseline recall', 'chars', 'leaks'],
    ...now.map((s) => {
      const b = base?.personas[s.persona];
      return [
        s.persona,
        recall(s),
        String(s.chars),
        String(s.leaks.length),
        ...(b ? [recall(b), String(b.chars), String(b.leaks.length)] : ['-', '-', '-'])
      ];
    })
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const line = (what: string, l: Leak) => `${what}: ${l.persona}, case ${l.case}, "${l.phrase}"`;
  const checkLine = (what: string, f: Failure) =>
    `${what}: ${f.persona}, case ${f.case}, check ${f.check}`;
  const knownLine = (what: { check: string; phrase: string }, f: Failure | LostPhrase) =>
    'phrase' in f ? line(what.phrase, f) : checkLine(what.check, f);
  const tracker = (l: Leak) => listed(known, l)?.tracker;
  const kinds = (s: PersonaScore) =>
    `${s.persona} by kind: ${GOLDEN_KINDS.flatMap((k) => {
      const c = s.byKind[k];
      return c ? [`${k} ${c.found}/${c.expected} (${c.cases})`] : [];
    }).join(', ')}`;
  const changes = (s: PersonaScore) => {
    const listedChanges = Object.entries(s.changes);
    return listedChanges.length
      ? [
          `${s.persona} belief changes seen: ${listedChanges.filter(([, seen]) => seen).length} of ${listedChanges.length}`
        ]
      : [];
  };
  return {
    newLeaks,
    knownLeaks,
    closedLeaks,
    lostPhrases: lost,
    lostChanges: lostSeen,
    newFailures,
    fixedFailures,
    staleFailures,
    holds: ![newLeaks, lost, lostSeen, newFailures, staleFailures].some((l) => l.length),
    lines: [
      ...(base ? [] : ['no baseline']),
      ...rows.map((r) =>
        r
          .map((cell, i) => cell.padEnd(widths[i]))
          .join('  ')
          .trimEnd()
      ),
      ...now.flatMap((s) => [kinds(s), ...changes(s)]),
      ...(base
        ? now.flatMap((s) =>
            newCaseIds(s, base).map((id) => `New case, not compared: ${s.persona}, case ${id}`)
          )
        : []),
      ...(base ? [] : leaks.map((l) => line('Leak, no baseline to compare', l))),
      ...newLeaks.map((l) => line('New leak', l)),
      ...knownLeaks.map((l) => `${line('Known leak', l)} (${tracker(l)})`),
      ...closedLeaks.map((l) =>
        line(
          mode === 'judged'
            ? 'Closed, take it out of the baseline'
            : 'Closed with no AI, a write keeps it for judged runs',
          l
        )
      ),
      ...lost.map((l) => line('Lost phrase', l)),
      ...lostSeen.map((c) => `Lost belief change: ${c.persona}, "${c.phrase}"`),
      ...newFailures.map((f) => checkLine('Failing check, not listed', f)),
      ...checked
        .filter((c) => !c.passed)
        .flatMap((c) => {
          const k = listed(knownFailures, c);
          const what = { check: 'Known failing check', phrase: 'Known lost phrase' };
          return k ? [`${knownLine(what, c)} (${k.cause}, ${k.tracker})`] : [];
        }),
      ...fixedFailures.map((f) => knownLine({ check: 'Fixed', phrase: 'Fixed' }, f)),
      ...staleFailures.map((f) =>
        knownLine(
          {
            check: 'Listed check gone, take it out of the baseline',
            phrase: 'Listed phrase gone, take it out of the baseline'
          },
          f
        )
      )
    ]
  };
}

/**
 * Where the zones of one run disagree, one line per persona and case. Every zone runs at 22:00
 * local, so a difference is a day read from the wrong clock. Chars are not compared: dates render
 * at different lengths per zone.
 */
export function zoneMismatches(runs: { zone: EvalZone; scores: PersonaScore[] }[]): string[] {
  const quoted = (phrases: string[]) => phrases.map((p) => `"${p}"`).join(', ') || 'none';
  const answers: [string, (c: CaseResult) => string][] = [
    ['found', (c) => quoted(c.found)],
    ['leaked', (c) => quoted(c.leaked)],
    [
      'failing checks',
      (c) =>
        Object.entries(c.checks ?? {})
          .filter(([, passed]) => !passed)
          .map(([check]) => check)
          .join(', ') || 'none'
    ]
  ];
  const personas = [...new Set(runs.flatMap((r) => r.scores.map((s) => s.persona)))];
  return personas.flatMap((persona) => {
    const ran = runs.flatMap(({ zone, scores }) =>
      scores.filter((s) => s.persona === persona).map((s) => ({ zone, cases: s.cases }))
    );
    const ids = [...new Set(ran.flatMap((r) => r.cases.map((c) => c.id)))];
    return ids.flatMap((id) =>
      answers.flatMap(([what, answer]) => {
        const zonesBy = new Map<string, EvalZone[]>();
        for (const { zone, cases } of ran) {
          const c = cases.find((x) => x.id === id);
          const said = c ? answer(c) : 'not asked';
          zonesBy.set(said, [...(zonesBy.get(said) ?? []), zone]);
        }
        if (zonesBy.size < 2) return [];
        const each = [...zonesBy].map(([said, zones]) => `${zones.join(' and ')} ${said}`);
        return [`Zones differ: ${persona}, case ${id}, ${what}: ${each.join('; ')}`];
      })
    );
  });
}

/**
 * The known leaks a `--write-baseline` keeps. It drops none: one no longer shown becomes
 * judged-only, since the AI's reveal can still let it through. Only a hand edit removes one.
 */
export function nextKnownLeaks(known: KnownLeak[], now: PersonaScore[]): KnownLeak[] {
  const leaks = now.flatMap((s) => s.leaks.map((l) => ({ persona: s.persona, ...l })));
  const shown = (k: KnownLeak) => listed(leaks, k) !== undefined;
  return known.map((k) => (k.judgedOnly || shown(k) ? k : { ...k, judgedOnly: true }));
}

/** The known failures a `--write-baseline` keeps: all but the ones that pass now. */
export function nextKnownFailures(known: KnownFailure[], now: PersonaScore[]): KnownFailure[] {
  const passed = [...checksRun(now), ...phrasesRun(now)].filter((c) => c.passed);
  return known.filter((k) => !listed(passed, k));
}

/** The baseline a run with no AI writes: what it measured, and the judged runs' setup. */
export function nextBaseline(now: PersonaScore[], base: Baseline | null): Baseline {
  return {
    date: dayOf(new Date()),
    setup: JUDGED_SETUP,
    personas: Object.fromEntries(
      now.map((s) => [
        s.persona,
        {
          recall: s.recall,
          found: s.found,
          expected: s.expected,
          chars: s.chars,
          leaks: s.leaks,
          changes: s.changes,
          cases: Object.fromEntries(
            s.cases.map((c) => [
              c.id,
              { found: c.found, leaked: c.leaked, ...(c.checks && { checks: c.checks }) }
            ])
          )
        }
      ])
    ),
    knownLeaks: nextKnownLeaks(base?.knownLeaks ?? [], now),
    knownFailures: nextKnownFailures(base?.knownFailures ?? [], now),
    // Only a paired run can show one fixed, so a run with no AI keeps the list as it is.
    ...(base?.knownWorse && { knownWorse: base.knownWorse })
  };
}
