// Naming the parts of a person's life: the candidates Uuli found on the Mac
// (`candidates.ts`) go to the user's own AI, which says which are the buckets a person would name,
// what to call each, which of their addresses goes with it and what money it uses. A closed list,
// as auto-ontology's subjects pass works: the AI picks among the candidates and the places given
// and never invents one, and anything it names that is not on the list is dropped here. Without
// an AI, or when it fails, Uuli's own rules suggest them from the confirmed candidates.
import { here } from '../words.ts';
import { BUCKETS, type AgentChoice, type BucketSlug } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { nameTopics } from '../topic-names.ts';
import { callAi } from '../ai/call.ts';
import { nameSpeaker } from '../people.ts';
import { openGate, type SealedRequest } from '../gate/index.ts';
import { findCandidates, type Candidate, type Found, type Member } from './candidates.ts';
import { moneyOf, noteZone, whereNow } from './place.ts';
import {
  BUCKET_KINDS,
  choices,
  placements,
  saveSuggestion,
  whereLine,
  type BucketKind,
  type Suggested,
  type Suggestion
} from './store.ts';

export const BUCKETS_SYSTEM = `You are Uuli. On the user's ${here.computer}, Uuli found candidates for the parts of their life, each from facts the ${here.computer} records: who owns their code where it is hosted, the folders it sits in, their Slack workspaces, their browser profiles and the accounts those are signed in to, the accounts their calendars are in, the labels on their own addresses, and the family they described. Choose their buckets: the parts of their life a person would name themselves, such as home and family, each company they work for or with, their own brand or business, a community they belong to.

Rules:
1. Use only the candidate ids given. Each candidate goes in at most one bucket. A bucket may join several candidates that are one thing (a company, its products and its Slack), and a candidate marked "within" another usually belongs with it.
2. Leave out a candidate that is not a part of their life: a tool, a stranger's code, a one-off.
3. Two to seven buckets, the biggest part of their life first, Home first when it is a candidate.
4. "name": what they would call it, short ("Home", "Acme", "Your own brand"). "kind": one of ${BUCKET_KINDS.join(', ')}. "about": one plain sentence on what it is, from the signals and what it holds.
5. "place": the id of one of their addresses that goes with it, only from the list, or "none". A Work address goes with the company they work for most.
6. "money": the ISO 4217 code for money in that part of life: the country of its place, or of where they live, unless what it holds says otherwise (a company in another country).
7. A candidate with one signal may join a bucket, or stand alone only when it clearly holds a big part of their life.

Then name their topics ("topics"): for each topic id under "Topics", a name like a label on a shelf: two to four words, a noun phrase a person would say about their own life ("New Altitude platform", "3D printing", "Kids' swim club", "Fantasy football"). Never a sentence, never a list, never just its keywords. Keep a company's or project's whole name ("New Altitude", never "Altitude"). Give the name "" (so Uuli shows nothing for it) when the topic is housekeeping rather than part of their life (merging branches, running tests, logging in, settings, shopping receipts), when it is everyday chatter (greetings, "thanks", "on my way"), or when its keywords and examples are unrelated things with no one thread. Its area is one of the given slugs.
Plain words, no em-dashes.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['buckets', 'topics'],
  properties: {
    topics: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'area'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          area: { type: 'string', enum: BUCKETS.map((b) => b.slug) }
        }
      }
    },
    buckets: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'kind', 'about', 'from', 'place', 'money'],
        properties: {
          name: { type: 'string' },
          kind: { type: 'string', enum: [...BUCKET_KINDS] },
          about: { type: 'string' },
          from: { type: 'array', items: { type: 'string' } },
          place: { type: 'string' },
          money: { type: 'string' }
        }
      }
    }
  }
} as const;

type Said = {
  name: string;
  kind: string;
  about: string;
  from: string[];
  place: string;
  money: string;
};

/** A member as the prompt says it: people as the People page lets them be named. */
function memberWords(
  m: Member,
  speak: (name: string | undefined) => string | undefined
): string | null {
  if (m.kind === 'person') return speak(m.label) ?? `your ${m.detail ?? 'family'}`;
  if (m.kind === 'chat') return `a chat with ${speak(m.label) ?? 'a contact'}`;
  if (m.kind === 'place') return null;
  return `${m.label}${m.kind === 'repo' || m.kind === 'project' ? ' (code)' : m.kind === 'topic' ? ' (a topic)' : ''}`;
}

/** The candidates, places and where they are, as the AI reads them; each line guarded. */
async function requestFor(f: Found): Promise<SealedRequest<'buckets'>> {
  const gate = await openGate('buckets');
  const speak = await nameSpeaker().catch(() => () => undefined);
  const lines = f.candidates
    .filter((c) => c.confirmed || c.within || c.weight > 0)
    .slice(0, 40)
    .map((c) => {
      const holds = c.members
        .map((m) => memberWords(m, speak))
        .filter((x): x is string => !!x)
        .slice(0, 12);
      const signals = c.signals.map((s) => `${s.kind}: ${s.label}`).join('; ');
      return {
        text: `- id ${c.id}: "${c.name}"${c.confirmed ? '' : ' (one signal)'}${c.within ? ` (within ${c.within})` : ''}${c.own ? ' (their own name)' : ''}. Signals: ${signals}.${holds.length ? ` Holds: ${holds.join(', ')}.` : ''}`
      };
    });
  const places = f.places.map((p) => ({
    text: `- id ${p.id}: their ${p.label} address, in ${[p.city, p.region, p.country].filter(Boolean).join(', ')}`
  }));
  const unplaced = f.unplaced.map((m) => ({ text: `- ${m.kind}: ${m.label}` }));
  // What the person already decided goes too, so a new suggestion agrees with it (their moves
  // are laid over it in any case, `arrange`).
  const moves = await placements();
  const chosen = await choices();
  const decided = [
    ...Object.entries(moves).map(([id, p]) => ({
      text: p.alone
        ? `- ${id} is a bucket of its own.`
        : `- ${id} goes in the same bucket as ${p.with}.`
    })),
    ...Object.entries(chosen).flatMap(([id, c]) => [
      ...(c.name ? [{ text: `- The bucket made from ${id} is called "${c.name}".` }] : []),
      ...(c.status === 'dropped' ? [{ text: `- ${id} is not a bucket.` }] : []),
      ...(c.under
        ? [{ text: `- The bucket made from ${id} sits inside the one holding ${c.under}.` }]
        : [])
    ])
  ];
  // Their topics, to name: the fast reveal names none, and a topic left with its keywords for a
  // name reads badly in a question ("Is altitude, github, claude a priority?").
  const topicNodes = (await (await memory()).nodes({ type: 'topic' }))
    .sort((x, y) => Number(y.facts.size ?? 0) - Number(x.facts.size ?? 0))
    .slice(0, 60);
  const topics = topicNodes.map((t) => ({
    text: `- topic ${t.id.replace(/^t:/, '')}: ${t.text.slice(0, 400)}`
  }));
  const kept = new Set(await gate.keep([...lines, ...places, ...unplaced, ...decided, ...topics]));
  const w = await whereNow();
  const block = (heading: string, ls: { text: string }[]) => {
    const said = ls.filter((l) => kept.has(l)).map((l) => l.text);
    return said.length ? [{ heading, lines: said }] : [];
  };
  return gate.seal({
    system: [BUCKETS_SYSTEM],
    prompt: [
      ...block('Candidates', lines),
      ...block('Their addresses', places),
      ...block('Signals with no name of their own (place them in a bucket if one fits)', unplaced),
      ...block('What they already decided (follow it)', decided),
      { lines: [whereLine(w)] },
      ...block('Topics (keywords, size, kinds, examples)', topics),
      'Choose their buckets, then name their topics.'
    ]
  });
}

/** What the AI said, kept only where it names what was given. */
export function checkSaid(said: Said[], f: Found): Suggested[] {
  const known = new Map(f.candidates.map((c) => [c.id, c]));
  const places = new Set(f.places.map((p) => p.id));
  const used = new Set<string>();
  const out: Suggested[] = [];
  for (const b of said.slice(0, 7)) {
    const from = b.from.filter((id) => known.has(id) && !used.has(id));
    if (!from.length || !b.name.trim()) continue;
    for (const id of from) used.add(id);
    // The id is its strongest candidate's, so the same bucket keeps its id run after run.
    const main = [...from].sort(
      (x, y) =>
        Number(known.get(y)!.home) - Number(known.get(x)!.home) ||
        Number(known.get(y)!.confirmed) - Number(known.get(x)!.confirmed) ||
        known.get(y)!.weight - known.get(x)!.weight
    )[0];
    const money = /^[A-Z]{3}$/.test(b.money.trim().toUpperCase())
      ? b.money.trim().toUpperCase()
      : undefined;
    out.push({
      id: main,
      name: b.name.trim().slice(0, 60),
      kind: (BUCKET_KINDS as readonly string[]).includes(b.kind) ? (b.kind as BucketKind) : 'other',
      about: b.about.trim().slice(0, 300),
      from,
      ...(places.has(b.place) ? { place: b.place } : {}),
      ...(money ? { money } : {})
    });
  }
  return out;
}

/** Uuli's own suggestion: each confirmed candidate not within another, as it is. */
export function localSuggestion(f: Found, homeMoney: string | null): Suggested[] {
  const home = f.places.find((p) => /^home$/i.test(p.label));
  const work = f.places.find((p) => /^work$/i.test(p.label));
  const kindOf = (c: Candidate): BucketKind =>
    c.home
      ? 'home'
      : c.own
        ? 'business'
        : c.signals.some((s) => s.kind === 'workspace' || s.kind === 'account')
          ? 'work'
          : c.signals.some((s) => s.kind === 'chat')
            ? 'community'
            : 'other';
  const chosen = f.candidates.filter((c) => c.confirmed && !c.within).slice(0, 7);
  const firstWork = chosen.find((c) => kindOf(c) === 'work');
  return chosen.map((c) => {
    const place = c.home ? home : c === firstWork ? work : undefined;
    const money = moneyOf(place?.countryCode) ?? homeMoney;
    return {
      id: c.id,
      name: c.name,
      kind: kindOf(c),
      about: `Found from ${[...new Set(c.signals.map((s) => s.kind))].join(', ')}.`,
      from: [c.id],
      ...(place ? { place: place.id } : {}),
      ...(money ? { money } : {})
    };
  });
}

/**
 * Finds the candidates, asks the user's AI to name the buckets (or suggests them by rule), and
 * saves the suggestion. The person's own choices are kept apart and never touched.
 */
let naming: Promise<Suggestion> | null = null;

/** Whether a suggestion is being made now (the run started one, or the person asked again). */
export function namingNow(): boolean {
  return naming !== null;
}

/** Starts a suggestion, or joins the one already running. */
export function startSuggesting(agent: AgentChoice | null | undefined): Promise<Suggestion> {
  naming ??= suggestBuckets(agent).finally(() => {
    naming = null;
  });
  return naming;
}

export async function suggestBuckets(
  agent: AgentChoice | null | undefined,
  now = new Date()
): Promise<Suggestion> {
  await noteZone(now).catch(() => {});
  const found = await findCandidates();
  const w = await whereNow(now);
  let buckets: Suggested[] = [];
  let by: Suggestion['by'] = 'uuli';
  if (agent && found.candidates.some((c) => c.confirmed)) {
    const request = await requestFor(found);
    const r = await callAi<{
      buckets: Said[];
      topics?: { id: string; name: string; area: string }[];
    }>({
      ...request,
      agent,
      schema: SCHEMA,
      ms: 180_000,
      pieces: found.candidates.length
    });
    if (r.ok) {
      buckets = checkSaid(r.value.buckets ?? [], found);
      const said = r.value.topics ?? [];
      await nameTopics(
        said
          .filter((t) => t.name.trim())
          .map((t) => ({ id: t.id, name: t.name, bucket: t.area as BucketSlug }))
      ).catch((e) => console.error('uuli: naming topics failed', e));
      // No name: housekeeping, chatter or no one thread. Its label goes back to its keywords,
      // which Memory and the questions never show, even if an earlier run named it.
      const unnamed = said.filter((t) => !t.name.trim()).map((t) => `t:${t.id}`);
      if (unnamed.length)
        await (
          await memory()
        ).db.query(
          `update nodes set label = coalesce(nullif(array_to_string(tokens[1:3], ', '), ''), label),
             facts = facts || '{"unnamed": true}'::jsonb
           where type = 'topic' and id = any($1)`,
          [unnamed]
        );
      by = 'ai';
    }
  }
  if (!buckets.length) {
    buckets = localSuggestion(found, w.homeMoney);
    by = 'uuli';
  }
  const s: Suggestion = { at: now.toISOString(), by, buckets, found };
  await saveSuggestion(s);
  return s;
}
