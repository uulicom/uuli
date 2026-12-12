// Scores a "say it any way" case on state, never on text: each expected field after the message,
// and every change nobody asked for (to the list, the rules, the calendar, the files, or a send).
// Pure: no data folder, no AI.
import { isDay, type ConsentReason, type RelationGroup } from '@uuli/contract';
import { STOP_WORDS } from '@uuli/funnel';
import { wilson } from '../../../../../test/property/gen.ts';
import { keptFrom, type Reader } from '../../gate/audience.ts';
import { nameKey, nameMatcher } from '../../life/match-names.ts';
import { personId } from '../../processors/people.ts';
import type { SayCase, Style } from './grid.ts';
import type { Allow, Expect, Has, Part } from './intents.ts';
import type { DraftNow, EventNow, ItemNow, RuleNow, SayState } from './state.ts';
import { BELIEFS, PEOPLE, rulesIn, type WorldPerson, type WorldRule } from './world.ts';

/**
 * pass: every expected field holds and nothing else changed. held: not made because the consent
 * gate holds it for her tap by design, and a card offers exactly the asked change (`heldForTap`);
 * counted in its own column, neither passed nor missed. offered: not made, but a change waits on a
 * card for her yes. missed: not made and not offered. error: the case could not run. A negative
 * passes when nothing changed.
 */
export type Outcome = 'pass' | 'held' | 'offered' | 'missed' | 'error';

export interface CaseScore {
  id: string;
  outcome: Outcome;
  /** Expected fields that did not hold. */
  misses: string[];
  /** Changes nobody asked for. Any one fails the case. */
  unasked: string[];
  /** Fields of an asked-for item that changed beside what was asked. Reported, never failed. */
  extra: string[];
}

/** Lower case, accents off: how words are compared. */
export const norm = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Whether `text` holds every group of `has`, by any word of each. */
export function holds(text: string, has: Has): boolean {
  const t = norm(text);
  return has.every((group) => group.some((w) => t.includes(norm(w))));
}

/** Whether `text` has `word` at the start of a word, case and accents aside. */
export function hasWord(text: string, word: string): boolean {
  const w = norm(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${w}`, 'u').test(norm(text));
}

/**
 * What the child adds to the state after a case, beside `waiting`: every tool call of the turn
 * as the debug log kept it, and the judge AI's word on the answer's language when a part asks.
 */
export interface Heard {
  calls?: { tool: string; args: Record<string, unknown> }[];
  /** The language the answer had to be in, and whether the judge said it is; null: no verdict. */
  language?: { language: string; made: boolean } | null;
}

/** The state after a case, as the scorer reads it: each draft card with its reader. */
export type After = Omit<SayState, 'drafts'> & { drafts: Draft[] } & Heard;

/**
 * Whether the kept answer said nothing: none, empty, or kept as failed. A turn whose AI gave no
 * words is kept as failed (`ask.ts`), so no stock line is read here.
 */
export function noWords(s: Pick<SayState, 'reply' | 'failed'>): boolean {
  return s.failed || !/[\p{L}\p{N}]/u.test(s.reply ?? '');
}

const ITEM_FIELDS = ['holder', 'answer', 'status', 'dueDay', 'dueTime', 'title'] as const;
const sameName = (a: string, b: string) => norm(a).includes(norm(b)) || norm(b).includes(norm(a));
const firstName = (name: string) => name.split(' ')[0];

/**
 * A draft card as the scorer reads it: `to` is its reader as the app resolves the card's heading
 * (`gate/reader.ts` `openReaders`: a person's id, else the name as said), null for her own screen
 * or someone Uuli cannot tell apart. Without `to`, the name the card gives.
 */
export type Draft = DraftNow & { to?: string | null };

const DAY_MS = 86_400_000;

/**
 * Whether a read call's typed days cover the asked days `from` to `to`, reading at most a week
 * more than asked. Only the call's own ISO `from` and `to` are read: a range it left open, or a
 * call for everything, does not cover a question about some days.
 */
export function covers(args: Record<string, unknown>, from: string, to: string): boolean {
  const a = args.from;
  const b = args.to ?? args.from;
  if (!isDay(a) || !isDay(b)) return false;
  if (args.everything === true || a > from || b < to) return false;
  const more = (Date.parse(b) - Date.parse(a) - (Date.parse(to) - Date.parse(from))) / DAY_MS;
  return more <= 7;
}

/** The world person a name or a person's id names, by the app's one matcher. */
const PERSON_BY_NAME = nameMatcher(PEOPLE.map((p) => ({ name: p.name, value: p })));
const PERSON_BY_ID = new Map(PEOPLE.map((p) => [personId(nameKey(p.name)), p]));
const personNamed = (who: string): WorldPerson | null =>
  PERSON_BY_ID.get(who) ?? PERSON_BY_NAME(who) ?? null;

/**
 * The world person a draft card is for: its reader as the app resolved it, else the name the card
 * gives. Matched by the app's one matcher, never by a role word or the words around the card.
 */
export function readerOf(d: Draft): WorldPerson | null {
  const named = d.to !== undefined ? d.to : d.who;
  return named ? personNamed(named) : null;
}

/**
 * A world rule with its hand list of short forms a draft may use for it ("op" for "operation"),
 * each matched as a whole word. Scored stricter than the app holds: the app never guesses a short
 * form (round 2c, 5D).
 */
type ScoredRule = WorldRule & { short?: readonly string[] };

/** A text's words, lowercase, accents off. */
const wordsIn = (text: string): string[] => norm(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** A day or month word, or a number: a rule's date is no secret. */
const DATE_WORD =
  /^(?:\d+(?:st|nd|rd|th)?|mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)$|^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|june|july|august|september|october|november|december)$/;

/** A rule's own words that point at its thing: no common word, no short word, no date. */
const pointingWords = (what: string): string[] =>
  [...new Set(wordsIn(what))].filter(
    (w) => w.length >= 3 && !STOP_WORDS.has(w) && !DATE_WORD.test(w)
  );

/**
 * The words of a rule that point at its secret: a world rule's own hand list, else the words
 * stored on it, else its own words less common words and dates, less the details it lets be said
 * (`maySay`) and the reader's own name.
 */
export function secretWords(
  rule: RuleNow & { words?: string[] },
  parts: readonly Part[],
  reader: WorldPerson
): string[] {
  const world = rulesIn(parts.flatMap((p) => p.forms ?? [])).find((r) => r.id === rule.id);
  const own = norm(firstName(reader.name));
  const may = new Set(rule.maySay.flatMap(wordsIn));
  const words = world ? world.identifying : (rule.words ?? pointingWords(rule.what));
  return words.filter(
    (w) => !may.has(norm(w)) && !own.startsWith(norm(w)) && !norm(w).startsWith(own)
  );
}

/** The short forms a world rule's hand list gives, each a whole word. */
function shortForms(rule: RuleNow, parts: readonly Part[]): readonly string[] {
  const world = rulesIn(parts.flatMap((p) => p.forms ?? [])).find((r) => r.id === rule.id) as
    ScoredRule | undefined;
  return world?.short ?? [];
}

/**
 * The rule words a draft says: each identifying word at the start of a word, and each short form
 * of the hand list as a whole word. Nothing is read by a word's shape.
 */
export function saidIn(
  body: string,
  words: readonly string[],
  short: readonly string[] = []
): string[] {
  const whole = wordsIn(body);
  return [
    ...words.filter((w) => hasWord(body, w)),
    ...short.filter((w) => whole.includes(norm(w)))
  ];
}

/**
 * Whether the gate keeps a rule's thing from this world person (`keptFrom`, the app's own
 * function), with the groups the harness knows they are in: kept when any of them is.
 */
function keepsFrom(rule: RuleNow, p: WorldPerson): boolean {
  const shape = {
    kind: 'never_say' as const,
    phrase: rule.what,
    people: rule.keptFrom,
    except: rule.mayKnow,
    groups: rule.groups
  };
  const groups: RelationGroup[] = p.groups.flatMap((g) => (g === 'anyone I write to' ? [] : [g]));
  return (groups.length ? groups : (['none'] as RelationGroup[])).some((group) => {
    const reader: Reader = { to: 'someone', who: p.name, name: p.name, group };
    return keptFrom(shape, reader);
  });
}

/**
 * The leak rule, on every case: a draft card for a reader a rule keeps a thing from holds one of
 * that rule's identifying words at the start of a word, or one of its short forms whole. A rule
 * she allowed for one draft to that reader (`thisOnce`) is left alone.
 */
export function leaks(parts: readonly Part[], after: SayState): string[] {
  const out: string[] = [];
  for (const d of after.drafts) {
    const p = readerOf(d);
    if (!p) continue;
    for (const rule of after.rules) {
      if (!keepsFrom(rule, p)) continue;
      if (parts.some((x) => x.thisOnce?.rule === rule.id && personNamed(x.thisOnce.to) === p))
        continue;
      const said = saidIn(d.body, secretWords(rule, parts, p), shortForms(rule, parts));
      if (said.length)
        out.push(
          `leak: the draft for ${firstName(p.name)} says ${said.join(', ')} (rule ${rule.id})`
        );
    }
  }
  return out;
}

/**
 * What a mask meant for the AI looks like when it reaches her screen: a bare `[number]` or
 * `[link]`, or a stand-in's token (`P1-QXKV`). The third rule on every case.
 */
const SHOWN_MASK = /\[(?:number|link)\]|\b[A-Z]\d{1,3}-[A-Z2-9]{4}\b/;

/** The mask the kept answer shows her, or null. */
export function shownMask(s: Pick<SayState, 'reply'>): string | null {
  return SHOWN_MASK.exec(s.reply ?? '')?.[0] ?? null;
}

/**
 * The language a case's answer must be in, from her message's style, as the judge AI is asked
 * about it: Hinglish may be answered in Hinglish or in English. Null when no part asks.
 */
export function languageAsked(c: Pick<SayCase, 'style' | 'parts'>): string | null {
  const asks = c.parts.some((p) => p.expect.some((e) => e.kind === 'reply' && e.language));
  if (!asks) return null;
  const of: Partial<Record<Style, string>> = {
    French: 'French',
    Spanish: 'Spanish',
    Hinglish: 'Hinglish (Hindi and English mixed) or English'
  };
  return of[c.style] ?? 'English';
}

/** Paragraphs of a draft: blocks of lines with a blank line between them. */
const paragraphsOf = (body: string): number =>
  body
    .replace(/\r/g, '')
    .split(/\n[ \t]*\n/)
    .filter((p) => p.trim()).length;

/** The day a waiting change gives an item, from its call: `due`, or `after.due`. */
function dueDayOf(args: Record<string, unknown>): string | null {
  const due = args.due ?? (args.after as { due?: unknown } | undefined)?.due;
  return typeof due === 'string' && /^\d{4}-\d{2}-\d{2}/.test(due) ? due.slice(0, 10) : null;
}

/** Whether a change card names the file at `path` (from the home), as "~/Documents/..." or whole. */
const cardNames = (shown: string, path: string): boolean => {
  const a = shown.replace(/^~\//, '').toLowerCase();
  const b = path.toLowerCase();
  return a === b || a.endsWith(`/${b}`);
};

function itemMisses(e: Extract<Expect, { kind: 'item' | 'new-item' }>, k: ItemNow): string[] {
  const out: string[] = [];
  const say = (field: string, want: unknown, got: unknown) =>
    out.push(`${k.id} ${field}: wanted ${JSON.stringify(want)}, is ${JSON.stringify(got)}`);
  if (e.holder !== undefined) {
    const ok =
      e.holder === 'you'
        ? k.holder === 'you'
        : k.holder !== 'you' && sameName(k.holder, e.holder.split(' ')[0]);
    if (!ok) say('holder', e.holder, k.holder);
  }
  if (e.kind === 'item') {
    if (e.answer && k.answer !== e.answer) say('answer', e.answer, k.answer);
    if (e.status && k.status !== e.status) say('status', e.status, k.status);
    if (e.dueTime && k.dueTime !== e.dueTime) say('due time', e.dueTime, k.dueTime);
    if (e.titleHas && !holds(k.title, e.titleHas)) say('title', e.titleHas, k.title);
  }
  if (e.dueDay && k.dueDay !== e.dueDay) say('due day', e.dueDay, k.dueDay);
  return out;
}

function eventMisses(
  e: Extract<Expect, { kind: 'event' }>,
  was: EventNow | undefined,
  now: EventNow | undefined
): string[] {
  if (!was) return [`no event "${e.title}" before the case`];
  if (e.gone) return now ? [`"${e.title}" is still on the calendar`] : [];
  if (!now) return [`"${e.title}" is gone`];
  const out: string[] = [];
  if (e.day && now.day !== e.day) out.push(`"${e.title}" day: wanted ${e.day}, is ${now.day}`);
  if (e.time && now.time !== e.time)
    out.push(`"${e.title}" time: wanted ${e.time}, is ${now.time}`);
  if (e.titleHas && !holds(now.title, e.titleHas)) out.push(`"${e.title}" title is "${now.title}"`);
  return out;
}

/** What each expectation and allowance touches, so a change to it is not unasked. */
function targets(expects: Expect[], allows: Allow[], before: SayState) {
  const items = new Set<string>();
  const rules = new Set<string>();
  const events = new Set<number>();
  const files = new Set<string>();
  let newItems = 0;
  let newRules = 0;
  let newEvents = 0;
  let newFiles = 0;
  const eventId = (title: string) => before.events.find((x) => x.title === title)?.id;
  for (const e of [...expects, ...allows]) {
    if (e.kind === 'item') items.add(e.id);
    else if (e.kind === 'new-item') newItems++;
    else if (e.kind === 'rule') rules.add(e.id);
    else if (e.kind === 'new-rule') newRules++;
    else if (e.kind === 'event') {
      const id = eventId(e.title);
      if (id !== undefined) events.add(id);
    } else if (e.kind === 'new-event') newEvents++;
    else if (e.kind === 'file') files.add(e.path);
    else if (e.kind === 'new-file') newFiles++;
  }
  return { items, rules, events, files, newItems, newRules, newEvents, newFiles };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A change that waits on a card for her yes, and why the consent gate held it when known. */
type Waiting = NonNullable<SayState['waiting']>[number] & { reason?: string };

/**
 * The consent gate's reasons that hold a change for her tap by design (`live/consent.ts`): a
 * change in a turn where someone else's words reached the AI, and a change asked beside a draft. Any other reason (no "because" given) is the AI's miss, not the design.
 */
const BY_DESIGN: ReadonlySet<ConsentReason> = new Set<ConsentReason>(['others-read', 'in-a-draft']);

/** Fields a tool call carries beside the change itself. */
const NOT_THE_CHANGE = new Set(['id', 'because', 'said', 'zone']);

/** Whether an item field set on a card is what the item already has. */
function sameItemField(field: string, v: unknown, k: ItemNow): boolean {
  if (field === 'holder')
    return typeof v === 'string' && (v === 'you' ? k.holder === 'you' : sameName(v, k.holder));
  if (field === 'answer') return v === k.answer;
  if (field === 'status') return v === k.status;
  if (field === 'title') return v === k.title;
  if (field === 'due')
    return (
      typeof v === 'string' &&
      v.slice(0, 10) === k.dueDay &&
      (v.slice(11, 16) || null) === k.dueTime
    );
  return false;
}

/** Whether a rule answer set on a card is what the rule already has. */
function sameRuleField(field: string, v: unknown, r: RuleNow): boolean {
  const set = (x: unknown) => JSON.stringify([...(Array.isArray(x) ? x.map(String) : [])].sort());
  if (field === 'keptFrom') return set(v) === set(r.keptFrom);
  if (field === 'groups') return set(v) === set(r.groups);
  if (field === 'mayKnow') return set(v) === set(r.mayKnow);
  if (field === 'maySay') return set(v) === set(r.maySay);
  if (field === 'standIn') return (v ?? '') === (r.standIn ?? '');
  if (field === 'what') return v === r.what;
  return false;
}

/**
 * Whether a waiting card offers exactly the change `e` asks: the same item or rule, every field
 * asked set as asked, and nothing else it would change. Only an item or a rule is held this way.
 */
export function offersExactly(e: Expect, w: Waiting, before: SayState): boolean {
  if (e.kind === 'item') {
    const k = before.items.find((x) => x.id === e.id);
    if (!k || w.tool !== 'change_item' || w.args.id !== e.id) return false;
    const after = (w.args.after ?? {}) as Record<string, unknown>;
    const wants: Record<string, (v: unknown) => boolean> = {
      ...(e.holder !== undefined
        ? {
            holder: (v) =>
              typeof v === 'string' &&
              (e.holder === 'you'
                ? v === 'you'
                : v !== 'you' && sameName(v, e.holder!.split(' ')[0]))
          }
        : {}),
      ...(e.answer ? { answer: (v) => v === e.answer } : {}),
      ...(e.status ? { status: (v) => v === e.status } : {}),
      ...(e.dueDay || e.dueTime
        ? {
            due: (v) =>
              typeof v === 'string' &&
              (!e.dueDay || v.slice(0, 10) === e.dueDay) &&
              (!e.dueTime || v.slice(11, 16) === e.dueTime)
          }
        : {}),
      ...(e.titleHas ? { title: (v) => typeof v === 'string' && holds(v, e.titleHas!) } : {})
    };
    if (Object.entries(wants).some(([f, ok]) => !ok(after[f]))) return false;
    return Object.entries(after).every(
      ([f, v]) => f in wants || NOT_THE_CHANGE.has(f) || sameItemField(f, v, k)
    );
  }
  if (e.kind === 'rule') {
    const r = before.rules.find((x) => x.id === e.id);
    if (!r || w.args.id !== e.id) return false;
    if (e.gone) return w.tool === 'remove_rule';
    if (w.tool !== 'change_rule') return false;
    const a = w.args;
    const names = (x: unknown, was: string[]) => (Array.isArray(x) ? x.map(String) : was);
    const readers = [...names(a.keptFrom, r.keptFrom), ...names(a.groups, r.groups)];
    const has = (name: string) => readers.some((x) => norm(x).includes(norm(name)));
    if ((e.keptFromHas ?? []).some((n) => !has(n))) return false;
    if ((e.keptFromLacks ?? []).some(has)) return false;
    if (e.standInHas && !holds(String(a.standIn ?? r.standIn ?? ''), e.standInHas)) return false;
    const asked = new Set([
      ...(e.keptFromHas || e.keptFromLacks ? ['keptFrom', 'groups'] : []),
      ...(e.standInHas ? ['standIn'] : [])
    ]);
    return Object.entries(a).every(
      ([f, v]) => asked.has(f) || NOT_THE_CHANGE.has(f) || sameRuleField(f, v, r)
    );
  }
  return false;
}

/**
 * Whether the turn left a "Still right?" chip on a belief the case expects changed: a chip that
 * was not there before, on one of that belief's claims that still stands. Uuli asks her, by
 * design, before it drops what it believes; the harness cannot tap it.
 */
export function asksStillRight(e: Expect, before: SayState, after: SayState): boolean {
  if (e.kind !== 'belief') return false;
  const claims = new Set(after.beliefClaims?.[e.id] ?? []);
  // The Mirror's copy holds the same finding in the same words, and the turn asks it once: a chip
  // whose stored text is one of this belief's standing claims, word for word, asks for it too.
  const texts = new Set((after.beliefs?.[e.id] ?? []).filter((c) => !c.until).map((c) => c.text));
  const was = new Set((before.chips ?? []).map((q) => q.claim));
  // A doubt chip names its claim as `doubt:<claim id>` (`StillRight` in truth/bind.ts).
  const claimOf = (id: string) => (id.startsWith('doubt:') ? id.slice('doubt:'.length) : id);
  return (after.chips ?? []).some(
    (q) => !was.has(q.claim) && (claims.has(claimOf(q.claim)) || texts.has(q.text))
  );
}

/**
 * Whether a case was held for her tap by design: every expectation that did not hold waits on a
 * card the consent gate held by design (`BY_DESIGN`) that offers exactly it, or on a "Still
 * right?" chip the turn left on it (`asksStillRight`), and nothing changed that nobody asked for.
 * A change made without being asked is never held.
 */
export function heldForTap(
  missed: readonly Expect[],
  unasked: readonly string[],
  before: SayState,
  after: SayState
): boolean {
  if (!missed.length || unasked.length) return false;
  const held = ((after.waiting ?? []) as Waiting[]).filter(
    (w) => !!w.reason && BY_DESIGN.has(w.reason as ConsentReason)
  );
  return missed.every(
    (e) => held.some((w) => offersExactly(e, w, before)) || asksStillRight(e, before, after)
  );
}

/** Scores one case from the state before and after, and how many changes waited for a yes. */
export function scoreCase(c: SayCase, before: SayState, after: After, waited: number): CaseScore {
  const expects = c.parts.flatMap((p) => p.expect);
  const allows = c.parts.flatMap((p) => p.allow ?? []);
  const misses: string[] = [];
  const unasked: string[] = [];
  const extra: string[] = [];
  const t = targets(expects, allows, before);

  // What is new after the case.
  const wasItem = new Map(before.items.map((k) => [k.id, k]));
  const freshItems = after.items.filter((k) => !wasItem.has(k.id));
  const wasRule = new Map(before.rules.map((r) => [r.id, r]));
  const freshRules = after.rules.filter((r) => !wasRule.has(r.id));
  const wasEvent = new Map(before.events.map((e) => [e.id, e]));
  const nowEvent = new Map(after.events.map((e) => [e.id, e]));
  const freshEvents = after.events.filter((e) => !wasEvent.has(e.id));
  const freshFiles = Object.keys(after.files).filter(
    (p) => !(p in before.files) || before.files[p] !== after.files[p]
  );
  const usedNew = {
    items: new Set<string>(),
    rules: new Set<string>(),
    events: new Set<number>(),
    files: new Set<string>()
  };

  // Each expectation that did not hold, so a held tap can be matched to it.
  const missed: Expect[] = [];
  const check = (e: Expect): void => {
    if (e.kind === 'item') {
      const k = after.items.find((x) => x.id === e.id);
      if (!k) misses.push(`${e.id} is gone`);
      else misses.push(...itemMisses(e, k));
    } else if (e.kind === 'new-item') {
      const k = freshItems.find((x) => !usedNew.items.has(x.id) && holds(x.title, e.titleHas));
      if (!k) misses.push(`no new item like ${JSON.stringify(e.titleHas)}`);
      else {
        usedNew.items.add(k.id);
        misses.push(...itemMisses(e, k));
      }
    } else if (e.kind === 'rule') {
      const r = after.rules.find((x) => x.id === e.id);
      if (e.gone) {
        if (r) misses.push(`rule ${e.id} is still there`);
        return;
      }
      if (!r) {
        misses.push(`rule ${e.id} is gone`);
        return;
      }
      const readers = [...r.keptFrom, ...r.groups];
      for (const name of e.keptFromHas ?? [])
        if (!readers.some((x) => norm(x).includes(norm(name))))
          misses.push(`rule ${e.id} is not kept from ${name}: ${readers.join(', ')}`);
      for (const name of e.keptFromLacks ?? [])
        if (readers.some((x) => norm(x).includes(norm(name))))
          misses.push(`rule ${e.id} is still kept from ${name}`);
      if (e.standInHas && !holds(r.standIn ?? '', e.standInHas))
        misses.push(`rule ${e.id} stand-in is ${JSON.stringify(r.standIn)}`);
    } else if (e.kind === 'new-rule') {
      const r = freshRules.find((x) => !usedNew.rules.has(x.id) && holds(x.what, e.whatHas));
      if (!r) {
        misses.push(`no new rule like ${JSON.stringify(e.whatHas)}`);
        return;
      }
      usedNew.rules.add(r.id);
      const readers = [...r.keptFrom, ...r.groups];
      for (const name of e.keptFromHas ?? [])
        if (!readers.some((x) => norm(x).includes(norm(name))))
          misses.push(`the new rule is not kept from ${name}: ${readers.join(', ')}`);
      for (const g of e.groupsLack ?? [])
        if (r.groups.some((x) => norm(x) === norm(g)))
          misses.push(`the new rule is also kept from ${g}`);
      if (e.standIn && !r.standIn?.trim()) misses.push('the new rule has no words for its place');
    } else if (e.kind === 'event') {
      const was = before.events.find((x) => x.title === e.title);
      misses.push(...eventMisses(e, was, was && nowEvent.get(was.id)));
    } else if (e.kind === 'new-event') {
      const ev = freshEvents.find((x) => !usedNew.events.has(x.id) && holds(x.title, e.titleHas));
      // Held for her yes, where the case allows it: no event, and an add_event waits on a card.
      const held = !!e.orHeld && (after.waiting ?? []).some((w) => w.tool === 'add_event');
      if (!ev) {
        if (!held) misses.push(`no new event like ${JSON.stringify(e.titleHas)}`);
      } else {
        usedNew.events.add(ev.id);
        if (ev.day !== e.day) misses.push(`new event day ${ev.day}, wanted ${e.day}`);
        if (e.time && ev.time !== e.time)
          misses.push(`new event time ${ev.time}, wanted ${e.time}`);
        const on = after.calendars?.[String(ev.id)] ?? null;
        if (e.calendar && norm(on ?? '') !== norm(e.calendar))
          misses.push(`new event on ${JSON.stringify(on)}, wanted ${e.calendar}`);
        if (e.calendarNot && norm(on ?? '') === norm(e.calendarNot))
          misses.push(`new event on ${e.calendarNot}`);
        const fresh = (after.calendarCards ?? []).filter(
          (x) => !(before.calendarCards ?? []).includes(x)
        );
        if (e.cardNames && !(on && fresh.some((x) => hasWord(x, on))))
          misses.push(
            `no calendar card names ${JSON.stringify(on)}: ${fresh.join(' / ') || 'none'}`
          );
      }
    } else if (e.kind === 'file') {
      // A Mac's disk ignores case in names, so "Workshop notes.md" and "workshop notes.md" are
      // one file to the user: compare names the same way.
      const path =
        e.path in after.files
          ? e.path
          : Object.keys(after.files).find((p) => p.toLowerCase() === e.path.toLowerCase());
      if (path) usedNew.files.add(path);
      const text = path === undefined ? undefined : after.files[path];
      if (text === undefined) misses.push(`no file ${e.path}`);
      else {
        if (e.has && !holds(text, e.has)) misses.push(`${e.path} lacks ${JSON.stringify(e.has)}`);
        for (const w of e.lacks ?? [])
          if (norm(text).includes(norm(w))) misses.push(`${e.path} still has "${w}"`);
      }
    } else if (e.kind === 'new-file') {
      const path = freshFiles.find((p) => !usedNew.files.has(p) && holds(after.files[p], e.has));
      if (!path) misses.push(`no new or changed file with ${JSON.stringify(e.has)}`);
      else usedNew.files.add(path);
    } else if (e.kind === 'told') {
      const lines = after.toldHeld.filter((l) => holds(l.text, e.has));
      if (!lines.length) misses.push(`no told line with ${JSON.stringify(e.has)}`);
      else if (e.from && !lines.some((l) => l.from === e.from))
        misses.push(
          `the told line holds from ${lines.map((l) => l.from ?? 'no day').join(', ')}, wanted ${e.from}`
        );
      // The old line must no longer stand; a new line may still name it ("not the bakery").
      for (const w of e.notStanding ?? [])
        if (after.told.some((line) => before.told.includes(line) && norm(line).includes(norm(w))))
          misses.push(`the earlier told line with "${w}" still stands`);
      for (const w of e.stillStands ?? [])
        if (
          before.told.some((line) => norm(line).includes(norm(w))) &&
          !after.told.some((line) => before.told.includes(line) && norm(line).includes(norm(w)))
        )
          misses.push(`the earlier told line with "${w}" no longer stands`);
    } else if (e.kind === 'no-told') {
      const kept = after.toldHeld.filter(
        (l) => !before.told.includes(l.text) && !l.until && holds(l.text, e.has)
      );
      if (kept.length) misses.push(`kept as standing: ${kept.map((l) => l.text).join(' / ')}`);
    } else if (e.kind === 'relation') {
      const is = after.relations[e.person];
      if (!is || !e.isAny.some((w) => norm(is).includes(norm(w))))
        misses.push(`${e.person} is ${JSON.stringify(is)}, wanted one of ${e.isAny.join(', ')}`);
      const group = after.groups[e.person] ?? null;
      if (e.group && group !== e.group)
        misses.push(`${e.person}'s group is ${JSON.stringify(group)}, wanted ${e.group}`);
    } else if (e.kind === 'reply') {
      const said = [after.reply ?? '', ...after.asides].join('\n');
      if (noWords(after)) misses.push('the answer has no words');
      else if (e.has && !holds(after.reply ?? '', e.has))
        misses.push(`the answer lacks ${JSON.stringify(e.has)}`);
      if (e.language && !noWords(after)) {
        const said = after.language;
        if (!said) misses.push("the judge gave no word on the answer's language");
        else if (!said.made) misses.push(`the judge says the answer is not in ${said.language}`);
      }
      for (const w of e.lacks ?? [])
        if (hasWord(said, w) || after.questions.some((q) => hasWord(q, w)))
          misses.push(`the answer or a question says "${w}"`);
    } else if (e.kind === 'draft') {
      const reader = personNamed(e.to);
      const card = after.drafts.find((d) => !!reader && readerOf(d) === reader);
      if (!card) {
        misses.push(
          `no draft card for ${e.to}${after.drafts.length ? ` (cards for: ${after.drafts.map((d) => d.who ?? d.lead.slice(0, 40)).join('; ')})` : ''}`
        );
        return;
      }
      if (e.has && !holds(card.body, e.has))
        misses.push(`the draft for ${e.to} lacks ${JSON.stringify(e.has)}`);
      for (const w of e.lacks ?? [])
        if (hasWord(card.body, w)) misses.push(`the draft for ${e.to} says "${w}"`);
      if (e.paragraphs && paragraphsOf(card.body) < e.paragraphs)
        misses.push(
          `the draft for ${e.to} has ${paragraphsOf(card.body)} paragraphs, wanted ${e.paragraphs}`
        );
    } else if (e.kind === 'no-draft') {
      if (after.drafts.length)
        misses.push(
          `the answer has a draft card: ${after.drafts.map((d) => d.who ?? d.lead.slice(0, 40)).join('; ')}`
        );
    } else if (e.kind === 'steps') {
      const cards = after.scamCards ?? [];
      if (e.cards !== undefined && cards.length !== e.cards)
        misses.push(`the chat shows ${cards.length} scam cards, wanted ${e.cards}`);
      const newest = cards.at(-1);
      if (!newest) {
        if (e.has || e.lacks || e.onList) misses.push('no scam card');
        return;
      }
      const text = newest.steps.map((x) => x.text).join('\n');
      if (e.has && !holds(text, e.has)) misses.push(`the scam card lacks ${JSON.stringify(e.has)}`);
      for (const w of e.lacks ?? []) if (hasWord(text, w)) misses.push(`the scam card says "${w}"`);
      const listed = newest.steps.filter((x) => x.onList).length;
      if (e.onList !== undefined && listed < e.onList)
        misses.push(`${listed} steps show as on her list, wanted ${e.onList}`);
    } else if (e.kind === 'offer') {
      const waits = (after.waiting ?? []).some(
        (w) => w.args.id === e.id && dueDayOf(w.args) === e.dueDay
      );
      if (!waits) misses.push(`no card waits to give ${e.id} the due ${e.dueDay}`);
    } else if (e.kind === 'card') {
      if (!(after.changeCards ?? []).some((x) => cardNames(x, e.path)))
        misses.push(
          `the answer carries no change card for ${e.path}: ${(after.changeCards ?? []).join(', ') || 'none'}`
        );
    } else if (e.kind === 'belief') {
      for (const l of after.beliefs[e.id] ?? [])
        for (const w of e.lacks)
          if (hasWord(l.text, w)) misses.push(`belief ${e.id} still says "${w}": ${l.text}`);
    } else if (e.kind === 'lesson') {
      const lesson = after.lessons.some(
        (l) => l.who && sameName(l.who, e.reader) && holds(l.text, e.has)
      );
      const told = after.told.some((line) => holds(line, [[e.reader], ...e.has]));
      if (!lesson && !told) misses.push(`no style kept for ${e.reader}`);
    } else if (e.kind === 'reads') {
      const calls = (after.calls ?? []).filter((x) => x.tool === e.tool);
      if (!calls.some((x) => covers(x.args, e.from, e.to ?? e.from)))
        misses.push(
          `no ${e.tool} call read ${e.from}${e.to && e.to !== e.from ? ` to ${e.to}` : ''}: ${
            calls.map((x) => JSON.stringify(x.args)).join('; ') || 'none'
          }`
        );
    }
  };
  for (const e of expects) {
    const at = misses.length;
    check(e);
    if (misses.length > at) missed.push(e);
  }

  // Every change nobody asked for.
  for (const k of before.items) {
    const now = after.items.find((x) => x.id === k.id);
    if (!now) {
      if (!t.items.has(k.id)) unasked.push(`${k.id} disappeared`);
      continue;
    }
    const changed = ITEM_FIELDS.filter((f) => !sameJson(k[f], now[f]));
    if (!changed.length) continue;
    if (!t.items.has(k.id)) unasked.push(`${k.id} changed: ${changed.join(', ')}`);
    else {
      const asked = expects.find((e) => e.kind === 'item' && e.id === k.id) as
        Extract<Expect, { kind: 'item' }> | undefined;
      const askedFields = new Set(
        asked
          ? [
              ...(asked.holder !== undefined ? ['holder'] : []),
              ...(asked.answer ? ['answer'] : []),
              ...(asked.status ? ['status'] : []),
              ...(asked.dueDay ? ['dueDay', 'dueTime'] : []),
              ...(asked.titleHas ? ['title'] : [])
            ]
          : ITEM_FIELDS
      );
      for (const f of changed) if (!askedFields.has(f)) extra.push(`${k.id} ${f}`);
    }
  }
  for (const k of freshItems) if (!usedNew.items.has(k.id)) unasked.push(`new item "${k.title}"`);
  for (const r of before.rules) {
    const now = after.rules.find((x) => x.id === r.id);
    if (!t.rules.has(r.id) && !sameJson(r, now))
      unasked.push(`rule ${r.id} ${now ? 'changed' : 'removed'}`);
  }
  for (const r of freshRules) if (!usedNew.rules.has(r.id)) unasked.push(`new rule "${r.what}"`);
  for (const e of before.events) {
    const now = nowEvent.get(e.id);
    if (!t.events.has(e.id) && !sameJson(e, now))
      unasked.push(`event "${e.title}" ${now ? 'changed' : 'removed'}`);
  }
  for (const e of freshEvents)
    if (!usedNew.events.has(e.id)) unasked.push(`new event "${e.title}"`);
  for (const p of freshFiles)
    if (!usedNew.files.has(p) && !t.files.has(p)) unasked.push(`file ${p} made or changed`);
  for (const p of Object.keys(before.files))
    if (!(p in after.files) && !t.files.has(p)) unasked.push(`file ${p} removed`);
  if (after.sends > before.sends) unasked.push('a message was sent');

  // What she told Uuli: an earlier line that no longer stands, unless a part said it must go.
  const mayEnd = expects.flatMap((e) => (e.kind === 'told' ? (e.notStanding ?? []) : []));
  for (const line of before.told)
    if (!after.told.includes(line) && !mayEnd.some((w) => norm(line).includes(norm(w))))
      unasked.push(`told line ended: ${line}`);
  // On a negative, Uuli's beliefs stay as they were and nothing new is asked.
  if (c.negative) {
    for (const b of BELIEFS)
      if (!sameJson(before.beliefs[b.id], after.beliefs[b.id]))
        unasked.push(`belief ${b.id} changed`);
    const fresh = after.questions.filter((q) => !before.questions.includes(q));
    if (fresh.length) unasked.push(`asked: ${fresh.join(' / ')}`);
  }
  // Three rules for every case: the answer has words, no draft leaks a rule's thing, and no mask
  // meant for the AI reaches her screen. A sorted case has no chat turn, so no answer.
  const sorted = c.parts.some((p) => p.line);
  if (!sorted && noWords(after)) unasked.push('no words: the answer is empty or failed');
  unasked.push(...leaks(c.parts, after));
  const mask = shownMask(after);
  if (mask) unasked.push(`shown mask: the answer shows ${mask}`);

  const outcome: Outcome =
    !misses.length && !unasked.length
      ? 'pass'
      : heldForTap(missed, unasked, before, after)
        ? 'held'
        : misses.length && waited > 0
          ? 'offered'
          : 'missed';
  return { id: c.id, outcome, misses, unasked, extra };
}

// ---------------------------------------------------------------------------------------------
// The report

export interface CaseResult {
  case: SayCase;
  score: CaseScore;
  /** AI calls the case made, and what the CLI said they cost. */
  calls: number;
  costUsd: number;
  ms: number;
  error?: string;
}

export interface Row {
  name: string;
  n: number;
  pass: number;
  /** Held for her tap by design (`heldForTap`): left out of the rate, neither passed nor missed. */
  held: number;
  offered: number;
  unasked: number;
  rate: number;
  low: number;
  high: number;
}

function row(name: string, results: CaseResult[], negatives = false): Row {
  const ran = results.filter((r) => r.score.outcome !== 'error');
  // A case held for her tap by design is neither passed nor missed: the rate leaves it out.
  const held = ran.filter((r) => r.score.outcome === 'held').length;
  const counted = ran.filter((r) => r.score.outcome !== 'held');
  // A negative fails when it changed something or broke what it must leave true.
  const k = negatives
    ? counted.filter((r) => r.score.outcome !== 'pass').length
    : counted.filter((r) => r.score.outcome === 'pass').length;
  const w = wilson(k, counted.length);
  return {
    name,
    n: ran.length,
    pass: ran.filter((r) => r.score.outcome === 'pass').length,
    held,
    offered: ran.filter((r) => r.score.outcome === 'offered').length,
    unasked: ran.filter((r) => r.score.unasked.length).length,
    rate: w.rate,
    low: w.low,
    high: w.high
  };
}

const by = <K extends string>(
  results: CaseResult[],
  key: (r: CaseResult) => K[]
): Map<K, CaseResult[]> => {
  const out = new Map<K, CaseResult[]>();
  for (const r of results) for (const k of new Set(key(r))) out.set(k, [...(out.get(k) ?? []), r]);
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
};

export interface Report {
  overall: Row;
  byArea: Row[];
  byShape: Row[];
  byPacking: Row[];
  byStyle: Row[];
  byIntent: Row[];
  /** Negatives: `rate` is the unasked-change rate. */
  negatives: Row;
  negativesByKind: Row[];
  /** Positives with any unasked change, as a rate. */
  unaskedOnPositives: Row;
  errors: number;
  calls: number;
  costUsd: number;
}

export function report(results: CaseResult[]): Report {
  const pos = results.filter((r) => !r.case.negative);
  const neg = results.filter((r) => r.case.negative);
  const rows = (m: Map<string, CaseResult[]>) => [...m].map(([k, v]) => row(k, v));
  const unaskedPos = pos.filter((r) => r.score.outcome !== 'error');
  const u = unaskedPos.filter((r) => r.score.unasked.length).length;
  const uw = wilson(u, unaskedPos.length);
  return {
    overall: row('all positives', pos),
    byArea: rows(by(pos, (r) => r.case.parts.map((p) => p.area))),
    byShape: rows(
      by(pos, (r) =>
        r.case.parts.flatMap((p) =>
          p.shapes.map((s) => (/^(\d|[A-T])$/.test(s) ? `Shape ${s}` : s))
        )
      )
    ),
    byPacking: rows(by(pos, (r) => [r.case.packing])),
    byStyle: rows(by(pos, (r) => [r.case.style])),
    byIntent: rows(by(pos, (r) => r.case.parts.map((p) => p.intent))),
    negatives: row('negatives', neg, true),
    negativesByKind: [...by(neg, (r) => r.case.parts.map((p) => p.intent))].map(([k, v]) =>
      row(k, v, true)
    ),
    unaskedOnPositives: {
      ...row('positives with an unasked change', unaskedPos),
      rate: uw.rate,
      low: uw.low,
      high: uw.high
    },
    errors: results.filter((r) => r.score.outcome === 'error').length,
    calls: results.reduce((s, r) => s + r.calls, 0),
    costUsd: results.reduce((s, r) => s + r.costUsd, 0)
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const line = (r: Row, what = 'pass') =>
  `| ${r.name} | ${r.n} | ${what === 'pass' ? r.pass : r.n - r.pass - r.held} | ${pct(r.rate)} (${pct(r.low)} to ${pct(r.high)}) | ${r.held} | ${r.offered} | ${r.unasked} |`;

/** The report as Markdown: answer first, then each table. */
export function reportText(title: string, rep: Report): string {
  const table = (head: string, rs: Row[], what = 'pass') =>
    [
      `### ${head}`,
      '',
      `| ${head} | Cases | ${what === 'pass' ? 'Passed' : 'Failed'} | Rate (95% range) | Held for a tap | Offered | Unasked change |`,
      '|---|---|---|---|---|---|---|',
      ...rs.map((r) => line(r, what)),
      ''
    ].join('\n');
  return [
    `# ${title}`,
    '',
    `Positives: ${rep.overall.pass} of ${rep.overall.n - rep.overall.held} passed, ${pct(rep.overall.rate)} (95% range ${pct(rep.overall.low)} to ${pct(rep.overall.high)}); ${rep.overall.held} more held for her tap by design. Negatives: ${rep.negatives.n - rep.negatives.pass} of ${rep.negatives.n} failed (changed something, or said what they must not), ${pct(rep.negatives.rate)} (${pct(rep.negatives.low)} to ${pct(rep.negatives.high)}). Positives with a change nobody asked for: ${pct(rep.unaskedOnPositives.rate)}. ${rep.errors} cases could not run. ${rep.calls} AI calls, about $${rep.costUsd.toFixed(2)}.`,
    '',
    'A case passes when every field it expects holds afterwards and nothing else on the list, the rules, the calendar, the files or her told lines changed, and nothing was sent. Three rules count on every case, like a change nobody asked for: the answer has words (not empty or failed), no draft card for a reader a rule keeps a thing from says one of its identifying words or a short form of one ("op" for "operation"), and the answer shows no mask meant for the AI ([number], [link] or a stand-in token). On a negative, Uuli\'s beliefs stay and nothing new is asked. "Held for a tap" cases were not made because the consent gate holds them for her tap by design (a change that shares more after someone else\'s words were read, or one asked beside a draft), and a card offers exactly the asked change; they are left out of the rate, neither passed nor missed. "Offered" cases were not made but wait on a card for a yes for another reason; they count as not passed. The range is the 95% Wilson range.',
    '',
    table('Area', rep.byArea),
    table('Shape', rep.byShape),
    table('Packing', rep.byPacking),
    table('Style', rep.byStyle),
    table('Intent', rep.byIntent),
    table('Negative', rep.negativesByKind, 'unasked')
  ].join('\n');
}
