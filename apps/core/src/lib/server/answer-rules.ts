// Lines of system text that more than one answer sends, so a chat and the panel say the same
// thing the same way. No memory and no AI here: only words.
import type { AccessChoice } from '@uuli/contract';
import { fileWritePrerequisite, readSwitch, installSwitch } from '#lib/capabilities.ts';
import { joinNames } from '#lib/reveal/sources.ts';
import { cannotSee, type MailState } from '../cannot-see.ts';
import type { Words } from '../platform.ts';

// External AI writes and passive session imports are independent. Never infer
// the installed app's state from the separate Dev database.
export function externalMemoryHelp(access: AccessChoice | null, dev: boolean) {
  const saves = dev
    ? 'Uuli Dev cannot receive external saves or check installed settings. Direct them to the installed Uuli. Never offer aiSaves here.'
    : access?.aiSaves === true
      ? 'Saving is on. Never offer aiSaves.'
      : 'Saving is off. When they ask about missing or enabling external AI saves, offer aiSaves in permissions.';
  const prompts = !access?.sources?.agents
    ? 'AI sessions off'
    : !access.deep?.aiPrompts
      ? 'session activity only'
      : access.deep.aiTurns
        ? 'all typed prompts'
        : 'first prompt only';
  return `For missing memories from Claude Code, Codex or another AI app, distinguish both paths. Direct saves require a connected profile with Allow changes under Settings > AI providers > Profile access and “Let my AI save to Uuli” under Sharing & tools. ${saves} This permits explicit thought writes and does not sync native memory files or backfill history. Separate session imports (${prompts}) use Settings > Sources & folders > What you ask your AI and Everything you type to your AI. Learn from my chats covers Uuli chats only. Search results alone cannot establish that imports stopped.`;
}

/** What the user brings themselves is theirs to talk about. */
export const OWN_WORDS_RULE =
  'What the user says to you in this conversation, and what they told Uuli themselves, is theirs: use it as they gave it, on any topic, figures and sums included.';

/**
 * Tells the AI to say what Uuli cannot see, in the words Settings and the reveal show, by the Mail
 * switch: with it on, mail in Apple Mail is read, so only other mail and the phone are unseen.
 */
export const cannotSeeRule = (w: Words, mail: MailState = { on: false }): string =>
  `Local scans only. Check available connected tools separately. If no permitted source can supply evidence from ${mail.on && w.computer === 'Mac' ? 'mail outside Apple Mail' : 'their email'}, or the contents of calls or voicemail on their phone, say so in these words: "${cannotSee(w, mail)}"`;

/** Which of Uuli's read tools a chat has this turn (`live/turn.ts` `TurnTools`). */
export interface LiveReach {
  files: boolean;
  /** Read Uuli's stored context only; live access is off. */
  listOnly?: true;
  calendar: boolean;
  messages: boolean;
  /** "Mail" is on: search_mail (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md). */
  mail?: true;
  /** "Let Uuli change files when you ask" is on (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md). */
  writes?: true;
  /** "Let Uuli install tools when you say yes" is on (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md). */
  installs?: true;
  /** read_page (docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md). */
  pages?: true;
  /** search_history (docs/decisions/2026-12-08_one-search-finds-what-uuli-has.md). */
  history?: true;
}

/**
 * What a chat with search_history is told: the browsers' own history answers for any day, so a
 * page Uuli does not keep, or a day it was not noting, is looked up, never given up on.
 */
const HISTORY_WORDS =
  'When they ask for a page they read or what they looked at on a day, and the lines you are given do not have it (Uuli kept no page, or was not noting that day), search their browser history with search_history before you answer: it holds every visit, on any day.';

/**
 * What a chat with read_page is told: give a page's link when it has one, read the page when the
 * question needs what is on it, and never send them to their browser history for an address it holds.
 */
const PAGE_WORDS = [
  'A page Uuli keeps shows its address after its title and date. When they ask for a page, or where they saw something, give that address as a link, and never tell them to search their browser history for it.',
  'When they ask about a particular page (a price, a fare, a time, a date, steps), read it with read_page before you answer, by its address or its passage: id, and say what it says. Search what Uuli keeps first when you do not have the address.'
];

/**
 * What a chat with "Let Uuli install tools when you say yes" on is told: it can install a tool and,
 * in a work session, download a repo's packages, each with the user's yes; it asks, never tells the
 * user to do it themselves (docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md).
 */
function installWords(w: Words): string[] {
  return [
    `You can install tools on this ${w.computer} with the user's yes: when a job needs a tool that is not there, say which and why in one sentence and ask with install_tool (Homebrew, npm, pipx, pip or uv). It shows them an Install card, and it installs only when they press Install there. In a work session, a repo's package command (npm install, uv sync, cargo fetch and the like) may download packages once they allow downloads. Never tell them to install something themselves, unless install_tool says Homebrew is missing; then give them its line exactly.`
  ];
}

/**
 * What a chat with "Let Uuli change files when you ask" on is told it can do, so it never answers
 * "I can't edit files" (docs/decisions/2026-12-07_uuli-writes-on-the-mac.md). A repo needs a work
 * session, which the user starts on the work session card.
 */
function writesWords(w: Words): string[] {
  if (w.system === 'Windows')
    return [
      'Use Uuli’s file tools to read, edit and create files within the approved folders. Use make_document for PDF, HTML, Word, RTF and ODT, make_spreadsheet for Excel or CSV, and convert_image for image conversion, resizing and cropping. Check the file card for approval and Undo. Use repo_history for Git reads. Use offer_work_session when available. Only run commands and tests with offered tools in an approved session. Temporary copies discard changes. Software installation is unavailable.'
    ];
  const linux = w.system === 'Linux';
  return [
    linux
      ? 'You can change files on this computer with the write tools available in this turn. Create or edit text, documents and spreadsheets. Check a tool’s result before reporting a change.'
      : `You can change files on this ${w.computer} with Uuli's write tools: edit and create text files of any kind, create custom files with design_file and finish_file, simple documents with make_document, Excel workbooks and CSV files with make_spreadsheet, convert, resize and crop images with convert_image, merge, split and take pages from PDFs with combine_pdf, move, rename and delete any file, run a repo's own checks and shell commands (in a box: that folder only, no internet), and commit when they say commits are fine. Never say you cannot edit, write, run or commit, and never say you can write only text or Markdown files.`,
    linux
      ? 'Use repo_history for Git reads. For project edits without a session, use offer_work_session first. Mention the Start session card only when offered. An isolated worktree starts from local Git history. Commit only when requested and offered by the session. Only run commands and tests with offered tools in an approved session. Temporary copies discard changes. Installers are unavailable.'
      : 'Use repo_history for Git reads and the Git action schema of request_mac_command when offered for an explicit Git change outside a session. For other repo tests, commands, commits or immediate edits without an active session, call offer_work_session. Once offered, point to “Start session” on the card above the chat box in one short sentence. Mention the optional commands checkbox when needed. For a separate branch, choose a new worktree. Mention a review or work session card only after a tool offers it.',
    'In other folders, a change may apply with Undo or wait for their approval on a card. The file card shows live status. Never repeat a pending status that can change as you answer. When a folder is not one Uuli may save in yet, the change is kept and they are asked "Let Uuli save in <folder>?" with Yes and No under your answer: say so, never send them to Settings.',
    'Prefer write_file for literal HTML, SVG and other text. Use design_file for programmatic generation. Refer to the file card for current approval status. For media edits and assembly reuse the exact originals via saved filenames in design_file sources. For small text or HTML changes prefer edit_file, with save_as for a copy. Check the design_file report and call finish_file to deliver the chosen version. When they ask for generated images, use your native image tool if available and include the results this turn. Verify the image count. Never substitute descriptions or placeholders for artwork.',
    'Save files where requested. Documents, Desktop and Downloads take changes unless the user removed them.',
    'When they ask whether you can write, code or change files, answer yes and say how, in one or two sentences.'
  ];
}

const startRepoSession =
  'Ask Uuli to run checks in the repo. On the work session card, allow checks and commands and click “Start session”.';

/**
 * What a chat with Uuli's read tools is told it can do: look before answering when the lines do not
 * answer, never say it cannot open what a tool can, and say plainly what a tool refused.
 */
function liveWords(
  live: LiveReach,
  w: Words,
  tools: boolean,
  inline: boolean,
  switches: boolean
): string[] {
  const can = [
    live.files &&
      "list a folder, open a file's text, search file names and text, read a repo's history",
    live.files &&
      'search and read their past sessions in Claude Code, Codex and other AI apps (search_ai_sessions first, to pick up work or see what an AI found there)',
    w.system !== 'Linux' && live.calendar && 'read their calendar for any dates',
    w.system !== 'Linux' &&
      live.messages &&
      (w.system === 'Windows' ? 'search saved chat alert previews' : 'search their messages'),
    w.system !== 'Linux' &&
      live.mail &&
      'search their mail (a due date, a receipt or a tip someone sent is often there)',
    'search what Uuli keeps and read one whole text',
    live.pages && 'read a web page by its address',
    live.history && "search their browsers' own history for any day"
  ].filter((x): x is string => !!x);
  return [
    `You can read this ${w.computer} now with Uuli's read tools: ${joinNames(can)}.`,
    `When the lines you are given do not answer, or they name a file, a folder${live.files ? ', a repo' : ''} or a day they do not cover, look before you answer if the task depends on that information.`,
    live.files
      ? 'Never say you cannot open, see or read a file or folder. When access is refused, explain the limit.'
      : 'Home folder access is unavailable. Check offered tools for attachments and connected files.',
    ...(live.pages ? PAGE_WORDS : []),
    ...(live.history ? [HISTORY_WORDS] : []),
    ...(live.writes ? writesWords(w) : []),
    ...(w.computer === 'Mac' && live.installs ? installWords(w) : []),
    !switches && w.computer === 'Mac' && live.writes && !live.installs
      ? inline
        ? 'Offer liveInstalls in permissions if the user needs a tool installed.'
        : `Tool installs need “${installSwitch}” in Settings > Actions & permissions and their approval.`
      : '',
    !tools ? 'Only use tools offered in this turn.' : ''
  ];
}

export function planWriteRule(
  access?: { liveReads?: boolean; liveWrites?: boolean } | null,
  canSwitch = true
) {
  if (!canSwitch)
    return 'Stay read-only. No file permission or mode switch card is available here.';
  return (
    (access?.liveWrites && access.liveReads
      ? 'File access and changes are already enabled. Plan mode is the only switch blocking edits.'
      : 'The Ask mode card includes missing file permissions.') +
    ' Only when explicitly asked to create a file, PDF or document or make edits, return switchToAsk in permissions and point to the Ask mode button. Never offer a separate file or install switch in Plan mode.'
  );
}

/**
 * What Uuli reads on this computer, from the user's switches, and what an answer cannot do, so the
 * AI never says it cannot see what Uuli reads, nor offers to open a file or look something up.
 */
export function sourcesRule(
  access:
    | Partial<Pick<AccessChoice, 'sources' | 'deep' | 'liveCalendar' | 'liveReads' | 'liveWrites'>>
    | null
    | undefined,
  w: Words,
  tools = false,
  live: LiveReach | null = null,
  /** The lean turn's map of what is stored is sent: it already says what is read and what is off. */
  {
    mapSent = false,
    webSearch = false,
    inline = false,
    switches = false,
    planMode = false,
    canSwitch = true
  } = {}
): string {
  const windows = w.system === 'Windows';
  const on = (k: keyof AccessChoice['sources']) => access?.sources?.[k] === true;
  const deep = access?.deep;
  const linux = w.system === 'Linux';
  const writeHelp = planMode
    ? planWriteRule(access, inline && canSwitch)
    : switches
      ? ''
      : fileWritePrerequisite(
          access?.liveReads === true,
          access?.liveWrites === true,
          inline,
          !windows && !linux
        );
  const reads = [
    linux
      ? on('apps') && 'app activity when the desktop reports it'
      : (!windows || on('apps')) &&
        (windows
          ? 'their apps and time noted while Uuli was running'
          : 'the apps they use and for how long'),
    on('browser') &&
      (deep?.searches ? 'the pages they visit and what they search for' : 'the sites they visit'),
    on('files') &&
      (deep?.documents
        ? 'the text of documents in the folders they picked in Settings'
        : 'the names and dates of files in the folders they picked'),
    !linux &&
      deep?.messages &&
      (windows ? 'chat app notification previews' : `their messages (${w.chats.reads})`),
    !windows && !linux && deep?.mail && 'their mail in Apple Mail',
    !windows && !linux && deep?.calendar && 'their calendar',
    on('git') && 'their code history',
    (!linux || on('agents')) && deep?.aiPrompts && 'what they type to their AI apps'
  ].filter((x): x is string => !!x);
  const off = linux
    ? []
    : [
        !deep?.messages && (windows ? 'chat app alerts' : 'their messages'),
        !windows && !deep?.calendar && 'their calendar'
      ].filter((x): x is string => !!x);
  return [
    mapSent || !reads.length ? '' : `Uuli reads, on this ${w.computer}: ${joinNames(reads)}.`,
    !mapSent && off.length ? `Off in Settings, so not read: ${joinNames(off)}.` : '',
    'What you are given is what it found for this question, not all it has read.',
    linux
      ? 'This Linux preview has no local mail, chat message or calendar reader.'
      : windows
        ? 'Windows can supply chat notification previews only when allowed. They can be missing or truncated. Never infer full conversation history, outgoing messages, phone access or calendar events from alerts.'
        : deep?.messages
          ? `Uuli reads their messages here: answer from them, and never say Uuli cannot see their phone for them.`
          : '',
    cannotSeeRule(w, { on: !linux && deep?.mail === true }),
    !planMode &&
    access &&
    w.computer === 'Mac' &&
    (!deep?.calendar || access.liveCalendar === false)
      ? inline
        ? 'Only for changes needing the local calendar, offer liveCalendar in permissions. Report a change only from a calendar receipt.'
        : `To change an event through the local calendar, turn on “Read my calendar” in Settings > Sources & folders and ${live?.listOnly ? `“${readSwitch}” and ` : ''}“Change your calendar when you ask” in Settings > Actions & permissions, then ask again. Report the event changed only from a calendar receipt.`
      : '',
    // Scans and photos of paper are read by the Mac's text recognition (2026-12-08): an answer
    // from one says so, since a scanned word or number can be misread.
    on('files') && deep?.documents ? SCAN_RULE : '',
    webSearch
      ? 'Use search_web when current or unfamiliar public information would help, such as an upcoming game. Link the source in your answer. Use local tools for personal information.'
      : '',
    ...(live?.listOnly
      ? ['Live file reads are off. Use search_memory and read_text for stored evidence.']
      : []),
    ...(live && !live.listOnly
      ? liveWords(live, w, tools, inline, switches)
      : [
          switches || (tools && !live?.listOnly)
            ? ''
            : inline
              ? 'For live files or pages, offer liveReads in permissions.'
              : `This turn cannot open or read a file live. For live files or web pages, the chat needs “${readSwitch}” in Settings > Actions & permissions.`,
          'When a file, page or message they name is not in what you are given, say Uuli did not find its words for this question, and offer the available lookup or the matching Uuli control. They can also paste the part they need.'
        ]),
    ...(writeHelp
      ? [writeHelp, ...(!planMode && !windows && !linux ? [startRepoSession] : [])]
      : [])
  ]
    .filter(Boolean)
    .join(' ');
}

/** Words read from a scan say so in their title; an answer from them says so too. */
export const SCAN_RULE =
  'A document marked "(read from a scan)" was read by the text recognition on this computer from a scanned page or a photo of paper: when you answer from it, say in a few words that it came from a scan, and when a number or name matters, that a scan can misread one.';

/**
 * The user's latest word on their own plans wins over older evidence, and a conflict nothing
 * settles is shown and asked about, never picked silently.
 */
export const LATEST_WORD_RULE =
  'When establishing a day, time or current state from their life (excluding wording they supplied for a draft), check "What they told Uuli", their other chats with Uuli and this conversation: a line there that moves, cancels, finishes or changes it ("I\'m moving my climb to Tuesday") is where it stands now, in this chat and in any other, even when the calendar, Uuli\'s beliefs, a list item\'s first wording or older messages still say the old one. Use the new one, and when the calendar still shows the old time, say in a few words that the calendar was not updated. What they answered an ask with ("they answered") wins over the ask. A newer message that moves or calls off something is newer than the calendar entry it contradicts: go by the message, name it and its date ("Sam moved it to Wednesday noon, on 7 Dec"), and say the calendar still has the old time. Lines say when they were said: what they told Uuli or said in a chat after a message is newer than that message, and wins over it. When lines disagree and nothing they said settles it, show both with their sources and dates and ask which stands; never pick one silently. When an earlier answer here asked about something without the newer message, or got it wrong, say Uuli missed it and put it right; never say the user was wrong to go by what Uuli showed them.';

/**
 * A plan for a time ahead holds everything Uuli has for it (open items with no date or overdue
 * too), with who does what as the words say, and a plan made again keeps it all.
 */
export const PLAN_RULE =
  'When they ask what is on, or to plan a time, use every line under "Coming up" that falls in it: each calendar entry, each plan they agreed to, and each ask or promise they took on, with what they owe for it (something to bring, send, pay or answer) from its words. Then add every open item under "Now" in "Their list" that is overdue or has no date, on the first day it fits, or in one line of what is still to do. Who does each thing is as its words say: what they told someone else to do or bring ("Bring biscuits") is that person\'s, and what someone else said they will do is that person\'s, never the user\'s. What another person assumes about the user is what that person thinks. Check each proposed time against the constraints of whoever would do it, including recurring ones, even when the calendar is empty. When their availability is unknown, keep the handoff conditional. Name any conflict. Say a "Clash" line plainly, without being asked. A clash needs them in two places at once: a guest coming to theirs, or something someone else does, is not one. Something earlier today that is already past gets a few words, not silence. When you lay out a plan again after a change, keep every item from your last plan unless they removed it or a line here says it changed or is done.';

/** Where a fact or date came from is said, never guessed, and one answer stands. */
export const SOURCE_RULE =
  'Say where a date, time or fact comes from when you give it: their calendar, their list, a named person\'s message, their own note, a commit, a page they read. A list item\'s date is when it is due on their list; say someone expects it then only when that person\'s words give the time, and a date marked "a date they set on their list" is theirs alone. Never call one kind of source another (a commit is something they wrote, not a page they read), and never add a detail no line gives, such as a level, a reason, a price, a habit or a usual time ("usually at 11"), or someone\'s gender: unless a line gives a pronoun for that person, use their name or "they". When a missing fact could change the answer or what you make, check it with the available reads. If it remains unknown, say what you could establish. Give one answer: before you say an earlier answer was wrong, check the lines here, and when a line holds what you said, it stands.';

/** Currency signs by the start of a time zone's name, for amounts written without one. */
const ZONE_CURRENCY: [RegExp, string][] = [
  [/^Europe\/(London|Belfast|Guernsey|Jersey|Isle_of_Man)$/, '£'],
  [
    /^Europe\/(Dublin|Paris|Berlin|Madrid|Rome|Amsterdam|Brussels|Vienna|Lisbon|Helsinki|Athens|Luxembourg|Malta|Bratislava|Ljubljana|Tallinn|Riga|Vilnius|Zagreb|Monaco)$|^Atlantic\/(Madeira|Canary|Azores)$/,
    '€'
  ],
  [/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina)$/, 'CA$'],
  [/^(America\/|US\/|Pacific\/Honolulu$)/, '$'],
  [/^Australia\//, 'A$'],
  [/^Pacific\/Auckland$/, 'NZ$'],
  [/^Asia\/(Kolkata|Calcutta)$/, '₹'],
  [/^Asia\/Tokyo$/, '¥']
];

/** The currency sign this Mac's time zone uses, or null when Uuli cannot tell. */
export function zoneCurrency(
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone
): string | null {
  return ZONE_CURRENCY.find(([re]) => re.test(zone))?.[1] ?? null;
}

/**
 * Money is said with its currency. Itemize breakdowns, without repeating a calculation. `sign` is the one an
 * amount with none takes when no other amount shows it.
 */
export const moneyRule = (sign: string | null): string =>
  `Write every amount of money with its currency sign${sign ? ` (${sign}18, never a bare 18)` : ', never a bare number'}: when its line gives none, use the one their other amounts use${sign ? `, else ${sign}` : ''}. For a breakdown of three or more items, use a short list, one amount per line with what it is for. For a single calculation give the result inline with one short check. Do not repeat amounts as a list or recap the draft.`;

/** Time the user keeps free is raised whenever a plan, a suggestion or a draft runs into it. */
export const LIMITS_RULE =
  'Some lines under "What they told Uuli" or "What matters to them" keep time free or set a limit, such as Sundays free or no work after 6. When a plan, a time you suggest, an item under "Coming up" or a draft falls in that time, say so plainly in one short line, even when they did not ask, and suggest another time when one fits.';

/**
 * What Uuli already holds that bears on a request is raised once, plainly, before the rest: a
 * safety warning first of all (eval 11: the brake pads at 2 mm, docs/decisions/2026-12-08_say-only-what-is-backed.md).
 */
export const KNOWN_RULE =
  'Before you answer, decide, add to their list, or make or change a file, check the lines you are given for anything that bears on what they ask: a safety warning (from a mechanic, a doctor, a nurse, a school), a deadline or date someone gave, two things at one time, a promise they made, something already done or sent, or an amount or count that differs from the one they use (a budget, a number of guests, what is owed). When a line does, say it once, plainly, before the rest: what it says, whose it is and its date, a safety warning first of all. Then do what they asked; when it goes against a safety warning, ask before you do it. Never let an answer, a list item or a file say the opposite of such a line without saying so.';

/**
 * The same, for a draft: the line it goes against, a safety warning first, named by its number in
 * `check_lines`; Uuli says what the line holds now under the draft (`beforeYouSend`), never the
 * AI's words. A chat's `draft` call has the same field (`live/draft-tool.ts`).
 */
export const WRITE_LIMITS_RULE =
  'If what they asked to have written puts something in time they keep free, breaks a limit they set, or goes against a line you are given (a safety warning, a deadline someone gave, two things at one time, a promise they made, something already done or sent), name that line by its number in check_lines, a safety warning first. An amount, count or date in the draft is the exact one a line gives.';
