// "Read my Mac": the choice the first run makes for the user, and the one sentence that says it.
// Plain TypeScript, so a test loads it. The access screen ("Choose what it reads") opens on it.
import type { AccessChoice, AgentCli, SourceKind } from '@uuli/contract';
import type { FeatureId } from '@uuli/platform';
import type { SourcesAnswer } from '#lib/api.ts';
import type { Words } from '#lib/platform.ts';
import { nextDeep } from '#lib/switches.ts';
import { pickedAgent, preselectAgent } from './agent-pick.ts';

/** What Uuli reads unless the user changes it: everything but messages and the calendar. */
export const ON_BY_DEFAULT: SourceKind[] = [
  'apps',
  'system',
  'tools',
  'git',
  'agents',
  'browser',
  'files',
  'screenshots',
  'music'
];

/** The answer to "May Uuli read your messages and calendar?", or null when it was not asked. */
export type ReadsAnswer = { yes: boolean } | null;

/**
 * The choice "Read my Mac" starts with. A first run reads the defaults; a run again keeps what
 * was saved. Messages and the calendar are on only with the user's yes (hard rule 2), and a
 * feature this computer lacks is never on.
 */
export function quickChoice({
  data,
  can,
  answer,
  fullDisk,
  agentKey
}: {
  data: Pick<SourcesAnswer, 'sources' | 'folders' | 'agents' | 'saved'>;
  can: (id: FeatureId) => boolean;
  answer: ReadsAnswer;
  fullDisk: boolean;
  agentKey?: string;
}): AccessChoice {
  const saved = data.saved;
  // A switch saved before any choice of what to read (Full Disk Access, an AI pick) leaves a saved
  // choice with no sources or folders: the defaults still stand for those.
  const sources: Partial<Record<SourceKind, boolean>> = {};
  for (const s of data.sources)
    sources[s.kind] =
      can(s.kind) && (saved?.sources ? !!saved.sources[s.kind] : ON_BY_DEFAULT.includes(s.kind));
  const said = (key: 'messages' | 'calendar') =>
    can(key) && (answer ? answer.yes : !!saved?.deep?.[key]);
  const deep = nextDeep(saved?.deep, {
    messages: said('messages'),
    calendar: said('calendar'),
    fullDisk,
    ...(can('browser') ? {} : { searches: false }),
    aiPrompts: can('agents') && (saved ? !!saved.deep?.aiPrompts : true),
    mail: can('mail') && (saved ? !!saved.deep?.mail : true)
  });
  const key = agentKey ?? preselectAgent({ saved, resume: null, agents: data.agents });
  const agent = pickedAgent(key, saved?.agent);
  return {
    sources: { ...sources, messages: deep.messages, calendar: deep.calendar, mail: deep.mail },
    folders: saved?.folders ?? data.folders.map((f) => f.path),
    agent,
    deep,
    agentTools: !!agent && !!saved?.agentTools,
    // On for a new setup; an older one keeps its answer, or is asked once in a chat.
    liveReads: saved ? saved.liveReads : true,
    // The same for "Let Uuli change files when you ask" (2026-12-07).
    liveWrites: saved ? saved.liveWrites : true,
    // "Let Uuli install tools when you say yes" starts off; an older setup keeps only a yes it gave
    // (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
    liveInstalls: saved?.liveInstalls === true
  };
}

/** "a, b and c". */
const listed = (words: string[]) =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** The words for what a choice reads, in the order a person would say them. */
const READ_WORDS: [SourceKind, string][] = [
  ['apps', 'apps'],
  ['files', 'files'],
  ['browser', 'browsing'],
  ['git', 'code'],
  ['messages', 'messages'],
  ['mail', 'mail'],
  ['calendar', 'calendar']
];

/**
 * The one sentence over "Read my Mac": what it reads, and what leaves. With an AI picked, a short
 * summary goes to it (hard rule 1), so the sentence never says that nothing leaves; with messages
 * or mail picked, so do new lines for the list, until the user turns that off.
 */
export function readsLine(
  choice: AccessChoice,
  agents: Pick<SourcesAnswer['agents'][number], 'cli' | 'label'>[],
  w: Pick<Words, 'computer'>
): string {
  const words = READ_WORDS.filter(([kind]) => choice.sources[kind]).map(([, word]) => word);
  if (choice.sources.agents && choice.deep?.aiPrompts)
    words.push(
      choice.deep.aiTurns ? 'messages you type to your AI' : 'first prompts in your AI sessions'
    );
  const what = words.length ? `your ${listed(words)}` : 'what you picked';
  const reads = `Uuli will read ${what} on this ${w.computer}.`;
  if (!choice.agent) return `${reads} Nothing leaves it.`;
  const ai = agents.find((a) => a.cli === choice.agent?.cli)?.label ?? 'your AI';
  const summary = `${reads} It is kept here. To write about you, ${ai} gets a summary and passages from it, other people's messages included`;
  // Noting the day starts with messages or mail, and with it the AI reading new lines for the
  // list, on by default (docs/decisions/2026-12-08_one-path-into-your-list.md).
  if (!choice.sources.messages && !choice.sources.mail)
    return `${summary}. Settings lists everything that leaves.`;
  const incoming =
    choice.sources.messages && choice.sources.mail
      ? 'messages and mail'
      : choice.sources.mail
        ? 'mail'
        : 'messages';
  return `${summary}, and new lines from your ${incoming} as they arrive, to keep your list. You can turn that off in Settings, which lists everything that leaves.`;
}

/** The question's words for what this computer can read: "messages and calendar". */
export function readsAsked(can: (id: FeatureId) => boolean): string {
  return listed(
    [can('messages') && 'messages', can('calendar') && 'calendar'].filter(Boolean) as string[]
  );
}

/**
 * The sensitive switches the setup screen "Uuli works best fully connected" shows: the ones that send
 * other people's words or your files to your AI. Each is on unless the saved choice says off.
 * `sort` is "Let my AI sort what Uuli flags", kept in the watch setting.
 * docs/decisions/2026-12-10_uuli-asks-how-connected-at-setup.md
 */
export interface ConnectedPicks {
  /** "Let my AI know their names", stored with People. */
  names: boolean;
  /** "Let my AI read the full text" (`aiReadsText`). */
  text: boolean;
  /** "Let Uuli open files when you ask" and "change files" (`liveReads`, `liveWrites`). */
  files: boolean;
  /** "Let my AI sort what Uuli flags". */
  sort: boolean;
}

/** What the screen starts on: the best experience, everything on, unless the choice says off. */
export function connectedPicks(choice: AccessChoice, sort = true, names = true): ConnectedPicks {
  return {
    names,
    text: choice.aiReadsText !== false,
    files: choice.liveReads !== false && choice.liveWrites !== false,
    sort
  };
}

/** Everything off: what "Turn them all off" picks. */
export const NONE_CONNECTED: ConnectedPicks = {
  text: false,
  files: false,
  sort: false,
  names: false
};

/** The choice with the user's picks in it, and when they made them. */
export function withConnected(
  choice: AccessChoice,
  picks: ConnectedPicks,
  now: Date
): AccessChoice {
  return {
    ...choice,
    aiReadsText: picks.text,
    liveReads: picks.files,
    liveWrites: picks.files,
    connectedChosen: now.toISOString()
  };
}

/** How much of Uuli the picks leave, for the meter: each switch shown counts the same. */
export function experienceLeft(
  picks: ConnectedPicks,
  shown: (keyof ConnectedPicks)[]
): { on: number; of: number; words: string } {
  const on = shown.filter((k) => picks[k]).length;
  const of = shown.length;
  const words =
    on === of
      ? 'The full Uuli'
      : on === 0
        ? 'A basic Uuli: it knows you, but your AI works with little of it'
        : on === of - 1
          ? 'Most of Uuli'
          : 'Part of Uuli';
  return { on, of, words };
}

/** Whose terms cover what the AI app sends: the company behind it. */
export function vendorOf(cli: AgentCli): string {
  return cli === 'claude' ? 'Anthropic' : cli === 'grok' ? 'xAI' : 'OpenAI';
}
