// The voice a piece is drafted in: the register's guide, the measured style, what the user said
// about their writing, their own lines to the reader first and then their nearest by meaning, and
// the rules their edits taught. The reader is a person the one matcher found, by id; nothing here
// reads who a piece is for from words. All of it passes the gate of the call it goes out with.
import { memory, type WritingRow } from '@uuli/memory';
import { embedOne } from '@uuli/models';
import type { Reader } from '../gate/audience.ts';
import { EXITS, type Gate } from '../gate/index.ts';
import { openReaders } from '../gate/reader.ts';
import { linesFor, voiceRules, type VoiceReader } from '../picture/effects.ts';
import { readPicture } from '../picture/index.ts';
import { examplesSection, type Cited } from './cite.ts';
import { refreshIfStale } from './corpus.ts';
import { guardedLines, guideText } from './guide.ts';
import { nameLine, ownName } from './name.ts';
import type { Register } from './register.ts';
import { writingChoice, writingState } from './state.ts';
import { describeStyle } from './style.ts';

export interface VoiceContext {
  /** The lines for the drafting prompt; empty when Uuli knows nothing of how they write. */
  text: string;
  register: Register;
  /** How many of their own passages went with the request. */
  examples: number;
  /** Whether a written guide (the AI's or their own) was used. */
  guide: boolean;
  /** "Let my AI study how I write" is on. */
  studied: boolean;
  /** Each example's number and source, so a screen can show where it came from and open it. */
  cited: Cited[];
  /** The line naming the user (`nameLine`), so a draft signs as them; '' when unknown. */
  name: string;
}

/** The most rules from the user's edits one draft carries. */
const TAUGHT_RULES = 8;

/** A piece's reader as the voice rules compare them: their id, their names and their group. */
type Someone = Extract<Reader, { to: 'someone' }>;
const voiceReader = (r: Someone): VoiceReader => ({
  id: r.id ?? null,
  names: [r.name, r.who, r.said].filter((n): n is string => !!n),
  group: r.group && r.group !== 'none' ? r.group : null
});

/**
 * The rules the user's edits taught for a draft to `reader` (general, theirs by id, and their
 * group's), as exits hear. A rule's person is found by the one matcher, as the reader was.
 */
async function taughtRules(gate: Gate, reader: Someone | null): Promise<string> {
  const hears = EXITS[gate.exit].picture;
  if (!hears) return '';
  const { voice } = linesFor(await readPicture(), { hears, speak: null });
  const readers = voice.some((v) => v.who !== null) ? await openReaders() : null;
  const idOf = (who: string) => {
    const r = readers?.(who);
    return r?.to === 'someone' ? (r.id ?? null) : null;
  };
  const rules = voiceRules(voice, reader ? voiceReader(reader) : null, idOf).slice(0, TAUGHT_RULES);
  if (!rules.length) return '';
  const kept = await gate.keep(rules.map((text) => ({ text })));
  return kept.length
    ? `What their edits taught (follow these):\n${kept.map((r) => `- ${r.text}`).join('\n')}`
    : '';
}

/**
 * The conversations the user writes to this person in: a one-to-one thread their own lines name
 * them as (`conversation_name`), or one whose only other writer is them, by the names the one
 * matcher gave, as stored. In a group a line need not be to them.
 */
async function conversationsWith(reader: Someone): Promise<string[]> {
  const names = [reader.name, reader.who]
    .filter((n): n is string => !!n?.trim())
    .map((n) => n.trim().toLowerCase());
  if (!names.length) return [];
  const r = await (
    await memory()
  ).db.query<{ conversation: string }>(
    `select conversation from writing
      where not coalesce(is_group, false) and conversation is not null
        and lower(conversation_name) = any($1)
     union
     select conversation from moments
      where not from_me and conversation is not null
      group by conversation having bool_and(lower(coalesce(who, '')) = any($1))
     limit 20`,
    [names]
  );
  return r.rows.map((x) => x.conversation);
}

/**
 * The voice for one piece, every line through the call's `gate` (held lines counted on its row).
 * Without the study switch, only what the user said and their edits taught; with it, the guide,
 * numbers and examples too: their own lines to `reader` first, then the nearest by meaning.
 */
export async function voiceContext(
  request: string,
  register: Register,
  opts: { examples?: number; reader?: Someone | null; gate: Gate }
): Promise<VoiceContext> {
  const { gate } = opts;
  const choice = await writingChoice();
  const state = choice.study ? await writingState() : null;
  const m = state?.profile?.registers[register];
  const guide = await guardedLines(
    gate,
    guideText(register, choice, state?.guide, m ? describeStyle(m, register) : '')
  );
  const reader = opts.reader ?? null;
  const taught = await taughtRules(gate, reader);
  const name = nameLine(await ownName().catch(() => null));
  if (!state)
    return {
      text: [guide, taught].filter(Boolean).join('\n\n'),
      register,
      examples: 0,
      guide: !!choice.edits[register],
      studied: false,
      cited: [],
      name
    };
  void refreshIfStale().catch(() => {});
  const parts = [guide, taught];

  const want = opts.examples ?? 5;
  const mem = await memory();
  const v = await embedOne(request.slice(0, 1000), { query: true });
  const theirs = reader ? await conversationsWith(reader).catch(() => []) : [];
  const hits = [
    ...(theirs.length
      ? await mem.searchWriting(v, { conversations: theirs, limit: 16, minWords: 2 })
      : []),
    ...(await mem.searchWriting(v, { register, limit: 16, minWords: 6 })),
    ...(await mem.searchWriting(v, { limit: 16, minWords: 6 }))
  ];
  const toThem = new Set(theirs);
  const seen = new Set<string>();
  const picked: WritingRow[] = [];
  for (const h of hits) {
    if (picked.length >= want) break;
    const key = h.text.slice(0, 40).toLowerCase();
    if (seen.has(h.id) || seen.has(key)) continue;
    seen.add(h.id);
    seen.add(key);
    // Their lines to this reader first, then their own register; others only to make up the number.
    const toReader = !!h.conversation && toThem.has(h.conversation);
    if (!toReader && h.register !== register && picked.length >= Math.ceil(want / 2)) continue;
    // Judged once picked, before it is numbered, so a held passage is counted and never cited.
    if (!(await gate.keep([h])).length) continue;
    picked.push(h);
  }
  const examples = examplesSection(picked);
  // Which of them were to this reader, said from where each was written, never from its words.
  const toReaderN = picked.filter((h) => !!h.conversation && toThem.has(h.conversation)).length;
  const whom = reader?.name ?? reader?.who;
  if (toReaderN && whom)
    parts.push(
      `The first ${toReaderN === 1 ? 'example below is' : `${toReaderN} examples below are`} what they wrote to ${whom}: open, close and sound the way they do with ${whom}.`
    );
  parts.push(examples.text);
  const text = parts.filter(Boolean).join('\n\n');
  return {
    text,
    register,
    examples: picked.length,
    guide: !!(state.guide || choice.edits[register] || choice.edits.overall),
    studied: true,
    cited: examples.cited,
    name
  };
}

/** The register a Make something mode writes in. */
export function draftRegister(mode: string): Register | null {
  if (mode === 'reply') return 'texting';
  if (mode === 'post' || mode === 'brief' || mode === 'outline') return 'long-form';
  return null;
}

/** The register for a draft in another app: chat apps by kind, anything else long form. */
export function appRegister(app?: string): Register {
  if (!app) return 'texting';
  if (/slack|teams|discord|linear|github|zoom/i.test(app)) return 'team-chat';
  if (/messages|whatsapp|signal|telegram|messenger/i.test(app)) return 'texting';
  return 'long-form';
}
