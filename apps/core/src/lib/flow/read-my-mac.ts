// "Read my Mac": the choice the first run makes for the user, and the one sentence that says it.
// Plain TypeScript, so a test loads it. The access screen ("Choose what it reads") opens on it.
import type { AccessChoice, AgentCli, SourceKind } from '@uuli/contract';
import type { FeatureId } from '@uuli/platform';
import type { SourcesAnswer } from '#lib/api.ts';
import type { Words } from '#lib/platform.ts';
import { AI_NAME } from '#lib/settings/words.ts';
import { nextDeep } from '#lib/switches.ts';
import { pickedAgent, preselectAgent } from './agent-pick.ts';

export const PRIVACY_MODES = [
  {
    id: 'connected',
    title: 'Fully connected',
    icon: 'sparkle',
    benefit: 'Uuli finds context for you. Fewer follow-ups can save time and tokens.',
    detail: 'Your AI writes your reveal and answers using the sources you approve.',
    example: '“You promised the team a revised deck by noon. The review is at 2 pm on Friday.”',
    shared:
      'Your request, names, relevant passages and files you ask it to read. HUD questions can include the front window or, when none is focused, the current screen.'
  },
  {
    id: 'balanced',
    title: 'Balanced',
    icon: 'chat',
    benefit: 'You choose the context. You may need to share more as you go.',
    detail: 'Uuli builds your reveal locally. Your AI can help with a question or a selection.',
    example: '“Share the team’s message and I can pull out the deadline and draft a reply.”',
    shared: 'Your question, selected text and counts. Your first summary stays local.'
  },
  {
    id: 'private',
    title: 'Private',
    icon: 'search',
    benefit: 'Search and summarize locally. No AI chat or token use.',
    detail: 'Uuli builds your reveal locally. Search your memory yourself, without AI chat.',
    example: 'Search for “Friday” and read the matching messages to find what you promised.',
    shared: 'Nothing. Your searches and results stay on this computer.'
  }
] as const;
export type PrivacyMode = (typeof PRIVACY_MODES)[number]['id'];

/** Start with metadata. The user can opt into each deeper read. */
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
  agentKey,
  mode
}: {
  data: Pick<SourcesAnswer, 'sources' | 'folders' | 'agents' | 'saved'>;
  can: (id: FeatureId) => boolean;
  answer: ReadsAnswer;
  fullDisk: boolean;
  agentKey?: string;
  mode?: PrivacyMode;
}): AccessChoice {
  const saved = data.saved;
  const full = mode === 'connected';
  const fresh = full && !saved?.sources && !saved?.privateMode;
  const folders = saved?.folders ?? data.folders.filter((f) => !f.redirected).map((f) => f.path);
  // A switch saved before any choice of what to read (Full Disk Access, an AI pick) leaves a saved
  // choice with no sources or folders: the defaults still stand for those.
  const sources: Partial<Record<SourceKind, boolean>> = {};
  for (const s of data.sources)
    sources[s.kind] =
      can(s.kind) && (saved?.sources ? !!saved.sources[s.kind] : ON_BY_DEFAULT.includes(s.kind));
  const said = (key: 'messages' | 'calendar') =>
    can(key) && (answer ? answer.yes : (saved?.deep?.[key] ?? fresh));
  const deep = nextDeep(saved?.deep, {
    messages: said('messages'),
    calendar: said('calendar'),
    fullDisk,
    documents:
      can('files') && (saved?.deep?.documents ?? (fresh && !!sources.files && folders.length > 0)),
    searches: can('browser') && (saved?.deep?.searches ?? (fresh && !!sources.browser)),
    aiPrompts: can('agents') && (saved?.deep?.aiPrompts ?? (fresh && !!sources.agents)),
    aiTurns: saved?.deep?.aiTurns ?? fresh,
    mail: can('mail') && (saved?.deep?.mail ?? fresh)
  });
  const key = agentKey ?? preselectAgent({ saved, resume: null, agents: data.agents });
  const privateMode = mode === 'private' || saved?.privateMode === true;
  const agent = privateMode ? undefined : pickedAgent(key, saved?.agent);
  const text = full && !!agent && (saved?.aiReadsText ?? fresh);
  const reads = text && (saved?.liveReads ?? fresh);
  return {
    sources: { ...sources, messages: deep.messages, calendar: deep.calendar, mail: deep.mail },
    photos: saved?.photos === true,
    folders,
    agent,
    ...(privateMode ? { privateMode: true } : {}),
    deep,
    agentTools: mode ? text && (saved?.agentTools ?? fresh) : !!agent && !!saved?.agentTools,
    pillMaskText: privateMode || mode === 'balanced' || (saved?.pillMaskText ?? !fresh),
    pillWarmText: saved?.pillWarmText,
    pillSees: saved?.pillSees ?? (fresh && text ? true : undefined),
    aiReadsText: mode ? text : saved?.aiReadsText,
    aiSaves: mode ? false : saved?.aiSaves,
    liveReads: mode ? reads : saved?.liveReads,
    liveWrites: mode ? reads && can('files') && (saved?.liveWrites ?? fresh) : saved?.liveWrites,
    liveCalendar: mode
      ? text && deep.calendar && (saved?.liveCalendar ?? fresh)
      : saved?.liveCalendar,
    // "Let Uuli install tools when you say yes" starts off; an older setup keeps only a yes it gave
    // (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
    liveInstalls: saved?.liveInstalls === true
  };
}

// These three add content to sources that otherwise read basic details. Personal
// communications always have their own controls, even when adding all three.
export const CONTENT = ['documents', 'searches', 'aiPrompts'] as const;
export const PERSONAL = ['messages', 'calendar', 'mail'] as const;
export type ReadField = (typeof CONTENT)[number] | (typeof PERSONAL)[number];
export const READ_SOURCE = {
  documents: 'files',
  searches: 'browser',
  aiPrompts: 'agents',
  messages: 'messages',
  calendar: 'calendar',
  mail: 'mail'
} as const satisfies Record<ReadField, SourceKind>;

/** Update the source and its content permission together. Turning a parent off also
 * forgets any separate permission for all AI turns or for mail attachments. */
export function withRead(choice: AccessChoice, field: ReadField, on: boolean): AccessChoice {
  const source = READ_SOURCE[field];
  const current = { documents: false, searches: false, ...choice.deep };
  // A dormant permission must not turn a new yes to first prompts into a yes to every prompt.
  if (!choice.sources.agents || !current.aiPrompts) current.aiTurns = false;
  if (!choice.sources.mail || !current.mail) current.mailAttachments = false;
  const deep = nextDeep(current, { [field]: on });
  const sources = { ...choice.sources };
  if (on || source === field) sources[source] = on;
  return { ...choice, sources, deep };
}

export function withContent(choice: AccessChoice, on: boolean): AccessChoice {
  if (on && CONTENT.some((key) => !choice.sources[READ_SOURCE[key]])) return choice;
  return CONTENT.reduce((next, field) => withRead(next, field, on), choice);
}

/** The shortcut can only enable the switches shown on the ready screen. */
export function readyOptions(choice: AccessChoice, canReadMail: boolean) {
  const content =
    choice.folders.length > 0 &&
    CONTENT.every((key) => choice.sources[READ_SOURCE[key]]) &&
    !choice.deep?.aiTurns &&
    CONTENT.every((key) => !!choice.deep?.[key] === !!choice.deep?.documents);
  const mail = canReadMail && !choice.deep?.mailAttachments;
  const withText = content ? withContent(choice, true) : choice;
  return {
    content,
    mail,
    all: mail ? withRead(withText, 'mail', true) : withText
  };
}

export function withSource(choice: AccessChoice, kind: SourceKind, on: boolean): AccessChoice {
  const field = CONTENT.find((key) => READ_SOURCE[key] === kind);
  const next = field && (!on || !choice.sources[kind]) ? withRead(choice, field, false) : choice;
  return { ...next, sources: { ...next.sources, [kind]: on } };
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
 * What this scan reads and whether the reveal uses the selected AI.
 */
export function readsLine(
  choice: AccessChoice,
  agents: Pick<SourcesAnswer['agents'][number], 'cli' | 'label'>[],
  w: Pick<Words, 'computer'> & Partial<Pick<Words, 'system'>>
): string {
  const words = READ_WORDS.filter(([kind]) => choice.sources[kind]).map(([kind, word]) =>
    kind === 'messages' && w.system === 'Windows' ? 'chat app alerts' : word
  );
  if (choice.sources.agents && choice.deep?.aiPrompts)
    words.push(
      choice.deep.aiTurns ? 'messages you type to your AI' : 'first prompts in your AI sessions'
    );
  const what = words.length ? `your ${listed(words)}` : 'what you picked';
  const reads = `Uuli will read ${what} on this ${w.computer}.`;
  if (!choice.agent) return reads + ` Your reveal stays on this ${w.computer}.`;
  const ai = agents.find((a) => a.cli === choice.agent?.cli)?.label ?? 'your AI';
  return (
    reads +
    (choice.aiReadsText !== true
      ? ' Your reveal stays here. In chat, ' + ai + ' gets your current question and counts.'
      : ' For the reveal, ' +
        ai +
        ' can receive a summary and original passages. Review sharing before the scan.')
  );
}

/** The question's words for what this computer can read: "messages and calendar". */
export function readsAsked(can: (id: FeatureId) => boolean): string {
  return listed(
    [
      can('messages') && (can('imessage') ? 'messages' : 'chat app alerts'),
      can('calendar') && 'calendar'
    ].filter(Boolean) as string[]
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
  /** Read only. File changes are a separate permission. */
  files: boolean;
  /** "Let my AI sort what Uuli flags". */
  sort: boolean;
}

/** What the screen starts on: the best experience, everything on, unless the choice says off. */
export function connectedPicks(choice: AccessChoice, sort = true, names = true): ConnectedPicks {
  return {
    names,
    text: choice.aiReadsText === true,
    files: choice.liveReads === true,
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
    pillSees: picks.text ? choice.pillSees : false,
    liveReads: picks.text && picks.files,
    liveWrites: picks.text && picks.files && choice.liveWrites === true,
    liveCalendar: picks.text && choice.deep?.calendar === true && choice.liveCalendar === true,
    aiSaves: false,
    agentTools: picks.text && choice.agentTools === true,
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
  const words = on + ' of ' + of + ' permissions selected';
  return { on, of, words };
}

/** Whose terms cover what the AI app sends: the company behind it. */
export function vendorOf(cli: AgentCli, computer: Words['computer'] = 'Mac'): string {
  return cli === 'claude'
    ? 'Anthropic'
    : cli === 'grok'
      ? 'xAI'
      : cli === 'agy'
        ? 'Google'
        : cli === 'lmstudio'
          ? `LM Studio (local on this ${computer})`
          : cli === 'ollama'
            ? `Ollama (local on this ${computer})`
            : 'OpenAI';
}

// First-run proposals stay in the local draft until the person chooses Get Started.
export function firstChoice(
  input: Pick<Parameters<typeof quickChoice>[0], 'data' | 'can'> & {
    mode: PrivacyMode;
    os?: string;
    agentKey: string;
  }
) {
  const choice = quickChoice({
    ...input,
    answer:
      input.data.saved?.sources || input.mode === 'connected'
        ? null
        : { yes: input.can('imessage') },
    fullDisk: false
  });
  return {
    ...choice,
    deep: nextDeep(choice.deep, { mailAttachments: false }),
    liveInstalls: false
  };
}

// The short footer describes this setup. The expandable disclosure below it
// spells out the individual kinds of data and what the selected AI receives.
function windowDisclosure(choice: AccessChoice, ai: string) {
  return choice.pillSees
    ? ` When you ask from the HUD, ${ai} can receive a screenshot of the entire front window, including covered areas, or the current screen when no window is focused.${choice.pillMaskText === false ? ' Text is shared as shown unless you turn on masking in HUD settings.' : ''}`
    : '';
}

export function setupFooter(
  choice: AccessChoice,
  picks: ConnectedPicks | undefined,
  system: Words['system']
) {
  const ai = choice.agent ? AI_NAME[choice.agent.cli] : '';
  if (!choice.agent || !picks?.text) return setupDisclosure(choice, picks, ai, system);
  const s = choice.sources;
  const list = (items: string[], conjunction = 'and') =>
    new Intl.ListFormat('en-US', {
      type: conjunction === 'and' ? 'conjunction' : 'disjunction'
    }).format(items);
  const sources = [
    s.apps && 'apps',
    s.files && (choice.deep?.documents ? 'documents' : 'file details'),
    s.browser && (choice.deep?.searches ? 'browser history' : 'browser details'),
    s.messages && (system === 'Windows' ? 'chat app alerts' : 'messages'),
    s.mail && 'mail',
    s.calendar && 'calendar',
    s.agents && (choice.deep?.aiPrompts ? 'AI chats' : 'AI session details')
  ].filter((item): item is string => !!item);
  if (!sources.length) return setupDisclosure(choice, picks, ai, system);
  const share = ['the relevant context'];
  if (picks.names) share.push('names');
  if (picks.files) share.push('files');
  const actions = [];
  if (picks.files && choice.liveWrites) actions.push('edits files');
  if (choice.deep?.calendar && choice.liveCalendar) actions.push('updates your calendar');
  if (choice.agentTools) actions.push('uses connected tools');
  const sort = picks.sort && (s.messages || s.mail);
  const device = system === 'macOS' ? 'Mac' : 'Computer';
  return (
    `Your index stays on your ${device}. Sharing diagnostics with Uuli is optional. ` +
    `To answer your questions and keep your tasks current, Uuli indexes your ${list(sources)} locally. ` +
    `When you ask for help${sort ? ' or sort new messages' : ''}, ${ai} only receives ${list(share)} needed for that request` +
    (actions.length ? `, and only ${list(actions, 'or')} with your approval.` : '.') +
    windowDisclosure(choice, ai)
  );
}

export function setupDisclosure(
  choice: AccessChoice,
  picks: ConnectedPicks | undefined,
  ai: string,
  system?: Words['system']
) {
  const s = choice.sources;
  const words = READ_WORDS.filter(([kind]) => s[kind]).map(([kind, word]) => {
    if (kind === 'files') return choice.deep?.documents ? 'document text' : 'file details';
    if (kind === 'browser')
      return choice.deep?.searches ? 'browser page titles, URLs and searches' : 'browser details';
    if (kind === 'mail')
      return choice.deep?.mailAttachments ? 'Apple Mail and attachment text' : 'Apple Mail';
    if (kind === 'messages') return system === 'Windows' ? 'chat app alerts' : 'Messages';
    if (kind === 'calendar') return 'Calendar';
    return word;
  });
  if (s.agents)
    words.push(
      choice.deep?.aiPrompts
        ? choice.deep.aiTurns
          ? 'all your AI prompts'
          : 'first AI prompts'
        : 'AI session details'
    );
  if (s.screenshots) words.push('screenshots');
  if (s.music) words.push('music');
  if (s.system || s.tools) words.push('system details');
  if (choice.photos) words.push('photos');
  const reads = words.length
    ? 'Uuli will read ' + listed(words) + '.'
    : 'Choose at least one source.';
  if (!choice.agent) return reads + ' No AI connected. Your results stay on this computer.';
  if (!picks?.text) return reads + ' ' + ai + ' gets only your question, selected text and counts.';
  const share = ['relevant passages, including other people’s words'];
  if (picks.names) share.push('names');
  if (picks.files) share.push('files you ask for');
  const tools = [
    ...(picks.files && choice.liveWrites ? ['edit files'] : []),
    ...(choice.deep?.calendar && choice.liveCalendar ? ['change calendar events'] : []),
    ...(choice.agentTools ? ['use connected tools'] : [])
  ];
  return (
    reads +
    ' ' +
    ai +
    ' can receive ' +
    listed(share) +
    '.' +
    (picks.sort && (s.messages || s.mail)
      ? system === 'Windows'
        ? ' It also reads new chat alerts to sort them.'
        : ' It also reads new messages to sort them.'
      : '') +
    (tools.length ? ' With your approval, it can ' + listed(tools) + '.' : '') +
    windowDisclosure(choice, ai)
  );
}

export function canStart(choice: AccessChoice) {
  return (
    Object.values(choice.sources).some(Boolean) &&
    !(choice.deep?.documents && !choice.folders.length)
  );
}
