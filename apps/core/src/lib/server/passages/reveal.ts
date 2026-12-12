// What the reveal hears word for word (docs/decisions/2026-12-01_uuli-keeps-the-full-text.md): for
// each of the strongest topics, a few real passages from its members; up to 20 of the user's own
// messages and prompts across active weeks; and a few messages from each of the people they talk with
// most one to one, each person once across their chat apps, one with no name under their handle
// (the gate numbers them). They go as the reveal gate's parts: judged, the user's own as they are,
// anyone else's fenced, names as written.
import type { Topic } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { passageJudged, type Gate } from '../gate/index.ts';
import type { Part, PassagePart } from '../gate/types.ts';
import { closePeople, directExample } from '../reveal/close-people.ts';
import type { RevealDiagnostics } from '../reveal/diagnostics.ts';
import { samplePassages, type SampledPassage } from '../reveal/sample-passages.ts';
import { topicsAcrossKinds } from '../topics-stage.ts';
import { byUser, passagePart } from './part.ts';

/** How many topics get passages, how many each, and how long each line may be. */
export const REVEAL_TOPICS = 20;
export const PER_TOPIC = 3;
export const REVEAL_LINE_CHARS = 400;
/** The user's own lines (at most `OWN_PROMPTS` of them prompts), and the people heard from. */
export const OWN_LINES = 20;
export const OWN_PROMPTS = 5;
export const PEOPLE = 8;
export const PER_PERSON = 3;
/** The most characters all of it may take. */
export const REVEAL_PASSAGE_CHARS = 30_000;

const HEADING =
  '## Word for word: real text from their computer, to make you specific (quote a few words at most, never invent one)';
const TOPICS_HEADING =
  '## Word for word: what the strongest topics hold (by topic id, as in the topics above)';
const OWN_HEADING = '## Word for word: in their own words (messages they sent)';
const PROMPTS_HEADING =
  '## Word for word: tasks they gave their AI (each is one task, not who they are or what they do for a living)';
const PEOPLE_HEADING =
  '## Word for word: the people they talk with most, messages across the weeks they talked';

interface Block {
  heading: string;
  rows: SampledPassage[];
  group: 'topic' | 'own' | 'prompts' | 'person';
}

/**
 * The reveal's word-for-word sections as parts for `gate`'s prompt. Empty when Uuli keeps no
 * passages yet, or none passes the gate.
 */
export async function revealPassages(
  topics: Topic[],
  gate: Gate,
  diagnostics?: RevealDiagnostics
): Promise<Part[]> {
  const mem = await memory();
  const blocks: Block[] = [];
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const strongest = topicsAcrossKinds(topics, REVEAL_TOPICS);
  for (const t of strongest) {
    if (!t.members?.length) continue;
    const picked = await samplePassages(
      mem.db,
      { items: t.members },
      PER_TOPIC,
      tz,
      diagnostics,
      'summary-topic'
    );
    if (picked.length) blocks.push({ heading: `### Topic ${t.id}`, rows: picked, group: 'topic' });
  }

  // Messages first: what they tell people outweighs a run of prompts about one task.
  const prompts = (
    await samplePassages(mem.db, { own: 'prompt' }, OWN_PROMPTS, tz, diagnostics, 'summary-prompt')
  ).filter(byUser);
  const own = (
    await samplePassages(
      mem.db,
      { own: 'message' },
      OWN_LINES - prompts.length,
      tz,
      diagnostics,
      'summary-own'
    )
  ).filter(byUser);
  if (own.length) blocks.push({ heading: OWN_HEADING, rows: own, group: 'own' });
  if (prompts.length) blocks.push({ heading: PROMPTS_HEADING, rows: prompts, group: 'prompts' });

  for (const p of await closePeople(mem.db, tz, PEOPLE)) {
    const rows = await samplePassages(
      mem.db,
      { conversations: p.conversations, theirs: true },
      PER_PERSON,
      tz,
      diagnostics,
      'summary-person'
    );
    if (rows.length)
      blocks.push({
        heading: `### ${gate.name(p.who)} (${p.n - p.mine} messages from them in 90 days)`,
        rows: rows.map((r) => directExample(r, p)),
        group: 'person'
      });
  }

  // Judged first, then within the budget, keeping the order.
  const all = blocks.flatMap((b, block) =>
    b.rows.flatMap((r) => {
      const part = passagePart(r, REVEAL_LINE_CHARS);
      return part.mine || gate.passages
        ? [{ part, block, key: r.sample_key, text: passageJudged(part) }]
        : [];
    })
  );
  const kept = await gate.keep(all);
  const seen = new Set<string>();
  let used = 0;
  const shown = new Map<number, PassagePart[]>();
  for (const l of kept) {
    if (seen.has(l.key) || used + l.text.length > REVEAL_PASSAGE_CHARS) continue;
    seen.add(l.key);
    used += l.text.length;
    shown.set(l.block, [...(shown.get(l.block) ?? []), l.part]);
  }
  if (!shown.size) return [];

  const out: Part[] = [HEADING];
  const said = new Set<Block['group']>();
  blocks.forEach((b, i) => {
    const lines = shown.get(i);
    if (!lines?.length) return;
    if (!said.has(b.group)) {
      said.add(b.group);
      if (b.group === 'topic') out.push(TOPICS_HEADING);
      if (b.group === 'person') out.push(PEOPLE_HEADING);
    }
    out.push({ heading: b.heading, passages: lines });
  });
  return out;
}
