// Registers: the four ways a person writes differently (texting, team talk, long form, spoken).
// Every piece and every writing request gets one, so the examples and the guide match.

export const REGISTERS = ['texting', 'team-chat', 'long-form', 'spoken'] as const;
export type Register = (typeof REGISTERS)[number];

export const REGISTER_LABEL: Record<Register, string> = {
  texting: 'texting',
  'team-chat': 'team chat',
  'long-form': 'long form',
  spoken: 'spoken'
};

export const isRegister = (s: unknown): s is Register =>
  typeof s === 'string' && (REGISTERS as readonly string[]).includes(s);

/** Words that make a group message work talk rather than chat with friends. */
const WORK =
  /\b(pr|prs|deploy(?:ed|ing)?|ship(?:ped|ping)?|merge[ds]?|review|client|clients|meeting|standup|stand-up|deadline|sprint|ticket|bug|release|launch|roadmap|spec|deck|moodboard|timeline|brief|draft|eod|asap|qa|staging|prod)\b/i;

/** Document names that hold words meant to be said: scripts, talks, hooks, episodes. */
const SPOKEN_DOC =
  /\b(script|talk|hook|episode|ep\d|podcast|video|vlog|intro|outro|speech|toast|transcript|voice ?over|vo)\b/i;

export interface PieceShape {
  source: string;
  text: string;
  origin?: string | null;
  group?: boolean;
}

const wordCount = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

/** The register of one piece of the user's writing, by its source and, for some, its words. */
export function registerOf(p: PieceShape): Register {
  switch (p.source) {
    case 'videos':
      return 'spoken';
    case 'commits':
      return 'team-chat';
    case 'prompts':
      return wordCount(p.text) < 60 ? 'team-chat' : 'long-form';
    case 'documents':
      return SPOKEN_DOC.test((p.origin ?? '').replace(/[_.-]+/g, ' ')) ? 'spoken' : 'long-form';
    default:
      if (p.group && (wordCount(p.text) >= 25 || WORK.test(p.text))) return 'team-chat';
      return 'texting';
  }
}
