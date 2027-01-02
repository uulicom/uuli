import type { IconName } from '../ui/Icon.svelte';

export const sections = [
  ['overview', 'Overview', 'home', ''],
  ['memory', 'Memory & writing', 'pencil', 'Choose what Uuli remembers and how your drafts sound.'],
  ['day', 'Tasks & day', 'list', 'Keep track of requests, promises and upcoming dates.'],
  [
    'sources',
    'Sources & folders',
    'folder',
    'Choose what Uuli reads and review what it already knows.'
  ],
  [
    'connect',
    'AI providers',
    'sparkle',
    'Choose who answers in Uuli and what connected apps can ask Uuli for.'
  ],
  [
    'actions',
    'Actions & permissions',
    'key',
    'Choose what Uuli can do for you and review system access.'
  ],
  [
    'voice',
    'Voice & desktop',
    'speaker',
    'Choose how Uuli sounds and how it works over other apps.'
  ],
  [
    'privacy',
    'Privacy & data',
    'lock',
    'Set boundaries for drafts, manage your data and restore an export.'
  ],
  ['activity', 'Activity & undo', 'clock', 'Review AI requests and changes you can undo.'],
  [
    'help',
    'Help & support',
    'info',
    'Save a report on this computer and choose whether to share it.'
  ]
] as const satisfies readonly (readonly [string, string, IconName, string])[];

export type Section = (typeof sections)[number][0];
const entry = (
  section: Section,
  id: string,
  title: string,
  about: string,
  aliases = '',
  parent?: string
) => ({
  section,
  id,
  title,
  about,
  aliases,
  parent
});
export const privateTopics: Record<string, string> = {
  money: 'Money: banks, bills, taxes, investing, insurance',
  health: 'Health: medical, therapy, diagnoses',
  location: 'Where you live and where you are',
  'home-security': 'Home security and cameras',
  children: 'Children and anything about them',
  relationships: 'Relationships and dating',
  religion: 'Religion',
  politics: 'Politics',
  sexuality: 'Sexuality',
  'career-move': 'Job searches and career moves',
  'other-people': "Other people's employment and HR",
  legal: 'Legal matters',
  body: 'Fitness and your body'
};
export const CATEGORY_WORDS: Record<string, string> = {
  ...privateTopics,
  credentials: 'Passwords, keys and secrets',
  // Not a rule: a message on your list that looked written to steer an AI.
  'aimed-at-an-ai': 'Messages written to steer an AI'
};

export const settings = [
  entry(
    'voice',
    'floating-hud',
    'Floating HUD',
    'Ask Uuli, dictate and see chat activity over other windows.',
    'floating pill shortcut provider reasoning'
  ),
  entry(
    'overview',
    'open-at-login',
    'Open Uuli when I log in',
    'Start Uuli when you sign in to this computer.',
    'startup auto start autostart login launch'
  ),
  entry(
    'overview',
    'on-close',
    'Keep Uuli running on close',
    'Minimize Uuli to keep working in the background.',
    'window quit exit ctrl q tray'
  ),
  entry(
    'overview',
    'appearance',
    'Appearance',
    'Follow your system or choose light or dark mode.',
    'theme color colour display contrast mac automatic night day density compact comfortable spacing'
  ),
  entry(
    'overview',
    'spelling',
    'Spelling',
    'Check spelling while typing or correct spelling automatically in messages.',
    'autocorrect spellcheck keyboard typos grammar'
  ),
  entry(
    'overview',
    'learn-uuli',
    'Show Learn Uuli on Home',
    'Show or hide lessons without losing your progress.',
    'education tutorials tips getting started guide practice restore'
  ),
  entry(
    'memory',
    'writing',
    'Make drafts sound like you',
    'Teach Uuli with examples or let your AI study your writing.',
    'write like me sound like me style tone voice study how i write emails'
  ),
  entry(
    'memory',
    'learns',
    'Remember your preferences',
    'Choose which facts from Uuli chats to keep for future answers.',
    'learn from my chats personal memory note automatic remember me'
  ),
  entry(
    'memory',
    'guide',
    'Your writing guide',
    'Review your style, examples and corrections.',
    'not like me edit tone voice',
    'writing'
  ),
  entry(
    'day',
    'track',
    'Keep my list up to date',
    'Note my day and check allowed sources for new requests.',
    'noting breather pause resume realtime watcher'
  ),
  entry(
    'day',
    'sort',
    'Find requests with my AI',
    'Let my AI sort what Uuli flags in messages and mail.',
    'tasks asks commitments'
  ),
  entry(
    'day',
    'due',
    'Due reminders',
    'Set a daily limit for notifications about promises.',
    'notify banners alerts'
  ),
  entry('day', 'late', 'Flag overdue promises', 'Mark promises that are slipping.', 'dates late'),
  entry(
    'sources',
    'messages',
    'Messages & chat alerts',
    'Read Messages, WhatsApp and available notification previews.',
    'slack imessage texts sms'
  ),
  entry(
    'sources',
    'calendar',
    'Read my calendar',
    'Include appointments and plans.',
    'meetings events'
  ),
  entry(
    'sources',
    'mail',
    'Read my mail',
    'Choose email and attachment access.',
    'inbox apple mail'
  ),
  entry(
    'sources',
    'prompts',
    'AI session history',
    'Choose which prompts to read from other AI apps.',
    'codex claude grok transcripts conversations'
  ),
  entry(
    'sources',
    'choices',
    'What Uuli reads',
    'Choose sources, file contents and browser searches.',
    'web history documents'
  ),
  entry(
    'sources',
    'folders',
    'Your folders',
    'Choose which folders use titles and dates only.',
    'files locations'
  ),
  entry(
    'sources',
    'read',
    'What Uuli has read',
    'Review or forget saved information by source.',
    'delete remove history'
  ),
  entry(
    'connect',
    'primary',
    'Primary AI',
    'Choose which AI account Uuli answers with.',
    'claude codex grok antigravity agy ollama lmstudio lm studio local model sign in'
  ),
  entry(
    'connect',
    'profiles',
    'Connect your AI',
    'Let another AI app ask Uuli for context.',
    'ai connections mcp agent profiles claude codex grok build antigravity agy ollama lmstudio lm studio local reconnect'
  ),
  entry(
    'connect',
    'acp',
    'Installed ACP agents',
    'Review an installed agent for chat and Ask Uuli.',
    'agent client protocol custom opencode cursor gemini kiro pi meta muse code antigravity'
  ),
  entry(
    'connect',
    'profile-access',
    'Profile access',
    'Manage access for each AI profile.',
    'read changes disconnect profile limits'
  ),
  entry(
    'connect',
    'agent-concurrency',
    'Concurrent agents',
    'Choose how many agents can work at the same time across all folders.',
    'simultaneous workers parallel limit slots queue workflows'
  ),
  entry(
    'connect',
    'names',
    'People’s names',
    'Use names in the reveal and contact labels shared with AI apps.',
    'know names contacts'
  ),
  entry(
    'connect',
    'access',
    'Full text & saved notes',
    'Manage how other AI apps read passages and save information.',
    'ai save edit permissions'
  ),
  entry(
    'connect',
    'list',
    'Share my list with AI apps',
    'Let a connected AI read requests and update tasks.',
    'deadlines'
  ),
  entry(
    'connect',
    'tools',
    'Agent tools & plugins',
    'Manage your AI app’s own setup and tools.',
    'hooks mcp interactive chats enhanced connector skills computer use'
  ),
  entry(
    'actions',
    'developer-tools',
    'Developer tools',
    'Default terminal and code editor for chat worktrees.',
    'default apps warp terminal iterm2 ghostty vs code cursor zed xcode ptyxis konsole codium'
  ),
  entry('actions', 'files', 'Open files when I ask', 'Read files in a chat.', 'live reads'),
  entry(
    'actions',
    'write',
    'Change files when I ask',
    'Choose where Uuli may create, move or delete files.',
    'save write folders'
  ),
  entry(
    'actions',
    'project-credentials',
    'Credentials',
    'Manage tokens in the system credential store and control folder access.',
    'api service registry npm token cli'
  ),
  entry('actions', 'install', 'Install tools', 'Manage software installs from chat.', 'homebrew'),
  entry(
    'actions',
    'events',
    'Change my calendar',
    'Add or change events from chat.',
    'edit appointments schedule'
  ),
  entry(
    'actions',
    'permissions',
    'System permissions',
    'Check system access and resolve blocks.',
    'mac settings screen recording'
  ),
  entry('voice', 'speech', 'Speaking voice', 'Choose how Uuli reads aloud.', 'tts audio sound'),
  entry(
    'voice',
    'pill',
    'Heads-up display',
    'Set up voice shortcuts for Ask Uuli and Dictation.',
    'hud pill overlay menu bar menubar desktop voice shortcut dictation setup disable walkthrough draw drawing gestures'
  ),
  entry(
    'voice',
    'dictation-models',
    'Dictation models',
    'Download or choose a local speech model for voice input.',
    'whisper tiny base small medium large turbo nvidia parakeet cohere transcribe language local voice recognition'
  ),
  entry(
    'voice',
    'vocabulary',
    'Custom vocabulary',
    'Set preferred spellings for names and phrases in Dictation.',
    'dictation dictionary spelling corrections autocorrect whisper transcription misheard words'
  ),
  entry(
    'voice',
    'updates',
    'Software updates',
    'Check for a new version of Uuli and choose when to restart.',
    'automatic check now install tonight download upgrade version about'
  ),
  entry('voice', 'reactions', 'Chat reactions', 'Choose how Uuli reacts in chats.', 'emoji'),
  entry(
    'privacy',
    'rules',
    'Your rules',
    'Choose who can hear about a topic.',
    'never say private people'
  ),
  entry(
    'privacy',
    'look',
    'Private topics',
    'Leave sensitive topics out of drafts for other people.',
    'family private'
  ),
  entry('privacy', 'data', 'Your data', 'Export, import or restore your data.', 'backup'),
  entry(
    'activity',
    'left',
    'What left this computer',
    'Review when and why Uuli sent information to AI.',
    'shared sent requests log'
  ),
  entry(
    'activity',
    'changed',
    'What Uuli changed',
    'Review changes and undo them where available.',
    'activity history revert'
  ),
  entry(
    'help',
    'diagnostics',
    'Diagnostics',
    'Export a report for support or clear local diagnostic history.',
    'troubleshoot crash error failure logs interrupted chat zip'
  ),
  entry(
    'activity',
    'debug',
    'Chat diagnostics',
    'Review what a chat saw in development.',
    'debug logs'
  ),
  ...Object.entries(privateTopics).map(([key, label]) =>
    entry(
      'privacy',
      'topic-' + key,
      label,
      'Keep this topic out of drafts for other people.',
      key,
      'look'
    )
  ),
  entry(
    'sources',
    'source-apps',
    'Apps you use',
    'Include installed apps and usage.',
    'screen time',
    'choices'
  ),
  entry(
    'sources',
    'source-system',
    'This computer',
    'Include system details and devices.',
    'mac pc hardware',
    'choices'
  ),
  entry(
    'sources',
    'source-tools',
    'Tools and games',
    'Include development tools and games.',
    'homebrew steam',
    'choices'
  ),
  entry(
    'sources',
    'source-git',
    'Your code',
    'Include Git repositories and commit activity.',
    'repos projects',
    'choices'
  ),
  entry(
    'sources',
    'source-agents',
    'AI agents',
    'Include session activity by project.',
    'claude codex grok antigravity agy ollama lmstudio lm studio local',
    'choices'
  ),
  entry(
    'sources',
    'source-browser',
    'Sites you visit',
    'Include browser history and bookmarks.',
    'safari chrome',
    'choices'
  ),
  entry(
    'sources',
    'source-files',
    'Your files',
    'Include file names and dates in your chosen folders.',
    'metadata',
    'choices'
  ),
  entry(
    'sources',
    'source-screenshots',
    'Screenshots',
    'Include screenshot counts and types.',
    'screen shots',
    'choices'
  ),
  entry(
    'sources',
    'source-music',
    'Music and podcasts',
    'Include music and listening history.',
    'apple music spotify',
    'choices'
  ),
  entry(
    'privacy',
    'open-brain',
    'Bring your Open Brain',
    'Import your Open Brain thoughts directly from Supabase.',
    'openbrain thoughts supabase read only access token remove imported notes',
    'data'
  ),
  entry(
    'privacy',
    'export',
    'Export with a password',
    'Save a password-protected backup of your data.',
    'download file',
    'data'
  ),
  entry(
    'privacy',
    'restore',
    'Restore an export',
    'Bring back data from a backup file.',
    'import password',
    'data'
  ),
  entry(
    'privacy',
    'retention',
    'How long to keep source text',
    'Choose when to clear older text from each source.',
    'retention expire delete days',
    'data'
  ),
  entry(
    'privacy',
    'reset',
    'Clear local memory',
    'Schedule a personal reset at the next start.',
    'delete erase start over history',
    'data'
  ),
  entry(
    'privacy',
    'vault',
    'Memory encryption',
    'Manage backup protection and unlocking Uuli at launch.',
    'encrypt vault keychain touch id mac password',
    'data'
  ),
  entry(
    'sources',
    'attachments',
    'Read attachments',
    'Read PDF and Office attachments in Apple Mail.',
    'email files',
    'mail'
  ),
  entry(
    'sources',
    'first-prompt',
    'What you ask your AI',
    'Read the first message in each AI session.',
    'claude codex grok cursor antigravity prompts',
    'prompts'
  ),
  entry(
    'sources',
    'all-prompts',
    'Everything you type to your AI',
    'Include every message you type in AI sessions.',
    'claude codex grok cursor antigravity all prompts',
    'prompts'
  ),
  entry(
    'sources',
    'documents',
    'Inside documents',
    'Read the text of files in your chosen folders.',
    'pdf word markdown notes contents',
    'choices'
  ),
  entry(
    'sources',
    'searches',
    'Searches and pages',
    'Include browser page titles and searches.',
    'web history safari chrome',
    'choices'
  ),
  entry(
    'day',
    'window-titles',
    'Note window titles',
    'Include the page, file or folder in front.',
    'activity',
    'track'
  ),
  entry('connect', 'private-mode', 'Private mode', 'Pause AI sharing or reconnect an AI.'),
  entry(
    'connect',
    'agent-instructions',
    'Instructions for your agent',
    'Copy Uuli instructions for your AI project.',
    'agents md claude codex mcp',
    'profiles'
  ),
  entry(
    'connect',
    'ai-save',
    'Let my AI save to Uuli',
    'Allow connected AI apps to save notes.',
    'edit update forget',
    'access'
  ),
  entry(
    'connect',
    'full-text',
    'Let my AI read the full text',
    'Choose whether your AI can read earlier messages, agent instructions and saved passages.',
    'fulltext chat history context',
    'access'
  ),
  entry(
    'actions',
    'create-files',
    'Create new files without Apply',
    'Requires permission to change files. Skip review for eligible new files in allowed folders.',
    'skip apply automatic',
    'write'
  ),
  entry(
    'actions',
    'edit-files',
    'Edit existing files without Apply',
    'Requires permission to change files. Skip review for eligible edits in allowed folders.',
    'skip apply automatic',
    'write'
  ),
  entry(
    'actions',
    'permission-fulldisk',
    'Full Disk Access',
    'Check Uuli’s access in System Settings.',
    'fulldisk fda',
    'permissions'
  ),
  entry(
    'actions',
    'permission-folders',
    'Files and folders access',
    'Review Desktop, Documents and Downloads access.',
    'your files',
    'permissions'
  ),
  entry(
    'actions',
    'permission-accessibility',
    'Accessibility',
    'Allow Uuli to insert drafts and dictation.',
    'paste selected text note window titles',
    'permissions'
  ),
  entry(
    'actions',
    'permission-accounts',
    'Your calendars',
    'Add work or personal calendar accounts.',
    'google microsoft internet accounts',
    'permissions'
  ),
  entry(
    'actions',
    'permission-notifications',
    'Message previews for chat apps',
    'Review notification previews for chat alerts.',
    'teams discord show previews',
    'permissions'
  ),
  entry(
    'voice',
    'show-pill',
    'Show Uuli over my apps',
    'Show or hide the floating circle.',
    'disable overlay',
    'pill'
  ),
  entry(
    'voice',
    'microphone',
    'Microphone',
    'Choose an input device for Ask Uuli and Dictation.',
    'mic audio input',
    'pill'
  ),
  entry(
    'voice',
    'ask-shortcut',
    'Ask Uuli shortcut',
    'Choose the keys to talk to Uuli.',
    'agent keyboard hotkey remembered apps forget app',
    'pill'
  ),
  entry(
    'voice',
    'dictation-shortcut',
    'Dictation shortcut',
    'Choose the keys to dictate into an app.',
    'keyboard hotkey',
    'pill'
  ),
  entry(
    'voice',
    'cancel-shortcut',
    'Cancel shortcut',
    'Stop Ask Uuli or Dictation and dismiss the pill.',
    'escape esc stop cancel keyboard hotkey',
    'pill'
  ),
  entry(
    'voice',
    'see-window',
    'Let Uuli see the window when you ask',
    'Share a window with Uuli for a question.',
    'ask uuli provider reasoning screenshot screen capture mask hide sensitive text privacy OCR warm up recognition',
    'pill'
  ),
  entry(
    'voice',
    'local-voice',
    'Uuli’s own voice',
    'Use the local voice to read aloud.',
    'pocket tts offline',
    'speech'
  ),
  entry(
    'voice',
    'elevenlabs',
    'ElevenLabs',
    'Manage your API key and voice.',
    'eleven labs speech',
    'speech'
  )
];

export const sectionFor = (id: string) =>
  sections.find((s) => s[0] === id) ??
  sections.find((s) => s[0] === settings.find((r) => r.id === id)?.section) ??
  sections[0];

type Setting = (typeof settings)[number];

// Use the words and controls that the Linux settings page actually shows.
// Search, suggestions, the overview and Ctrl+K all read this catalog.
const linuxLabels: Record<string, Partial<Pick<Setting, 'title' | 'about' | 'aliases'>>> = {
  track: {
    title: 'Note my day',
    about:
      'Check allowed sources for app time, site visits, Claude Code projects and file changes.',
    aliases: 'noting breather pause resume realtime watcher keep list up to date'
  },
  'window-titles': {
    about: 'Note active window titles when the app and desktop share them.'
  },
  'source-apps': {
    title: 'Installed apps',
    about:
      'Read the list of installed apps. Day notes can include the app in front when available.',
    aliases: 'usage app time foreground'
  },
  'source-agents': {
    about:
      'Count local Claude Code, Codex and Grok Build sessions, plus Cursor, Antigravity and ChatGPT Desktop activity. ChatGPT Desktop gives dates only. Your day shows Claude Code projects.',
    aliases:
      'claude code codex grok build cursor antigravity chatgpt desktop ai sessions project activity'
  },
  'source-browser': {
    about: 'Read visits from supported browsers and Chromium bookmarks during setup.',
    aliases: 'history firefox chrome chromium edge brave bookmarks'
  },
  'source-screenshots': { about: 'Count files in your Screenshots folder.' },
  'source-music': { about: 'Not available on Linux yet' },
  messages: { title: 'Read chat messages', about: 'Not available on Linux yet' },
  calendar: { about: 'Not available on Linux yet' },
  mail: { about: 'Not available on Linux yet' },
  permissions: {
    title: 'Computer permissions',
    about: 'Review source access, app activity and window titles.',
    aliases: 'system linux folders'
  },
  microphone: {
    title: 'Microphone',
    about: 'Choose and test your chat input.',
    aliases: 'mic audio volume'
  },
  speech: {
    title: 'Voice and chat dictation',
    about: 'Choose how Uuli reads aloud and learn how to dictate in chat.',
    aliases: 'tts audio sound microphone voice input speech recognition transcription'
  },
  updates: {
    about: 'Check for a signed package and approve the update on your system.',
    aliases: 'automatic check now install download upgrade version about rpm deb'
  }
};
const linuxSettings = settings.map((item) => ({ ...item, ...linuxLabels[item.id] }));
export const settingsFor = (os?: string) =>
  os === 'linux' ? linuxSettings : os === 'win32' ? windowsSettings : settings;

export function settingGroup(item: Setting, os?: string) {
  const section = sectionFor(item.section)[1];
  const parent = settingsFor(os).find((r) => r.id === item.parent);
  return parent ? section + ' › ' + parent.title : section;
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const filler = new Set(
  'i my me the do can how uuli to turn on off let a what who is where find settings for your and in of with from'.split(
    ' '
  )
);
function terms(query: string) {
  const all = words(query.replace(/\bopenbrain\b/gi, 'open brain'));
  const meaningful = all.filter((t) => !filler.has(t));
  return [...new Set(meaningful.length ? meaningful : all)];
}

// Only match complete words and the beginnings of words. Short queries like "AI"
// should not find "mail", and "Open Brain" should never match "Open files".
function match(word: string, term: string) {
  return word === term ? 2 : word.startsWith(term) ? 1 : 0;
}

// Both search paths and the overview use the same labels as the controls.
const windowsSettings = settings.map((item) => {
  switch (item.id) {
    case 'messages':
      return entry(
        'sources',
        'messages',
        'Read chat app alerts',
        'Read available notification previews from chat apps.',
        'messages slack teams discord'
      );
    case 'sort':
      return { ...item, about: 'Let my AI sort what Uuli flags in chat app alerts.' };
    case 'microphone':
      return entry(
        'voice',
        'microphone',
        'Microphone',
        'Choose and test your chat input.',
        'mic sound volume'
      );
    case 'pill':
      return entry(
        'voice',
        'pill',
        'Ask Uuli from another app',
        'Open the floating panel with Ctrl+Alt+U.',
        'keyboard panel shortcut selection'
      );
    case 'left':
      return { ...item, title: 'What left this computer' };
    default:
      return item;
  }
});

const indexSettings = (os?: string) =>
  settingsFor(os).map((item) => ({
    item,
    fields: [item.title, item.aliases, item.about, settingGroup(item, os)].map(words)
  }));
const index = indexSettings();
const linuxIndex = indexSettings('linux');
const windowsIndex = indexSettings('win32');
// Controls implemented by the Mac shell or its system services. Keep them out of
// results on Windows, including the children of the two Mac-only groups.
const macControls = new Set([
  'calendar',
  'mail',
  'source-music',
  'install',
  'events',
  'permissions',
  'vocabulary',
  'due'
]);

export function availableSetting(
  id: string,
  dev: boolean,
  os: string,
  macDesktop = !dev && os === 'darwin'
) {
  if ((os === 'win32' || os === 'linux') && id === 'microphone') return true;
  if (
    os === 'linux' &&
    (['sort', 'install', 'events', 'pill', 'vocabulary'].includes(id) ||
      settings.some(
        (row) => row.id === id && (row.parent === 'pill' || row.parent === 'permissions')
      ))
  )
    return false;
  if (id === 'project-credentials' || id === 'developer-tools') return macDesktop;
  if (id === 'acp') return macDesktop || os === 'linux' || os === 'win32';
  if (id === 'floating-hud' || id === 'open-at-login') return os === 'linux' || os === 'win32';
  if (id === 'spelling') return os === 'darwin';
  if (id === 'on-close') return os === 'linux';
  if (id === 'debug') return dev;

  if (
    os === 'win32' &&
    (macControls.has(id) ||
      id.startsWith('permission-') ||
      settings.some((row) => row.id === id && row.parent === 'pill'))
  )
    return false;
  if (id === 'vault') return !dev && os === 'darwin';
  if (id === 'window-titles') return os === 'win32' || os === 'linux';
  if (id === 'attachments') return os === 'darwin';
  return true;
}

export function findSettings(
  query: string,
  dev: boolean,
  os = 'darwin',
  macDesktop = !dev && os === 'darwin'
) {
  const search = terms(query);
  if (!search.length) return [];
  const title = words(query).join(' ');
  const ranked = [];
  for (const { item, fields } of os === 'win32'
    ? windowsIndex
    : os === 'linux'
      ? linuxIndex
      : index) {
    if (!availableSetting(item.id, dev, os, macDesktop)) continue;
    let score = 0;
    for (const term of search) {
      let best = 0;
      for (const [i, field] of fields.entries()) {
        for (const word of field) {
          const quality = match(word, term);
          if (quality) best = Math.max(best, (4 - i) * 2 + quality);
        }
      }
      if (!best) {
        score = 0;
        break;
      }
      score += best;
    }
    if (!score) continue;
    // Prefer the complete label, then the individual control over its containing group.
    const bonus = fields[0].join(' ') === title ? 1 : item.parent ? 0.5 : 0;
    ranked.push({ item, score: score + bonus });
  }
  return ranked.sort((a, b) => b.score - a.score).map(({ item }) => item);
}

export function highlighted(text: string, query: string) {
  const search = terms(query);
  const tokens = words(text);
  const phrase = tokens.findIndex((_, start) =>
    search.every((term, i) => tokens[start + i]?.startsWith(term))
  );
  // Prefer the phrase itself, so "Open Br" marks "Open Brain" without also marking "Bring".
  return text
    .split(/([\p{L}\p{N}]+)/u)
    .map((part, index) => {
      const pos = (index - 1) / 2;
      const hit =
        index % 2 === 1 &&
        (phrase >= 0
          ? pos >= phrase && pos < phrase + search.length
          : search.some((term) => tokens[pos].startsWith(term)));
      return { text: part, hit };
    })
    .filter((part) => part.text);
}
