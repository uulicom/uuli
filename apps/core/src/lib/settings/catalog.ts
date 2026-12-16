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
    'AI connections',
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
  ['help', 'Help & support', 'info', 'Save a report on this Mac and choose whether to share it.']
] as const satisfies readonly (readonly [string, string, IconName, string])[];

export type Section = (typeof sections)[number][0];
const entry = (section: Section, id: string, title: string, about: string, aliases = '') => ({
  section,
  id,
  title,
  about,
  aliases
});
export const settings = [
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
    'not like me edit tone voice'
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
    'inbox apple mail pdf attachments'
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
    'web history safari chrome code git repositories music documents'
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
    'claude codex grok model sign in'
  ),
  entry(
    'connect',
    'profiles',
    'Connect your AI',
    'Let another AI app ask Uuli for context.',
    'mcp agent profiles claude codex grok reconnect'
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
    'hooks mcp'
  ),
  entry('actions', 'files', 'Open files when I ask', 'Read files in a chat.', 'live reads'),
  entry(
    'actions',
    'write',
    'Change files when I ask',
    'Choose where Uuli may create, move or delete files.',
    'save write folders'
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
    'full disk access mac settings screen recording'
  ),
  entry(
    'voice',
    'speech',
    'Speaking voice',
    'Choose how Uuli reads aloud.',
    'pocket tts elevenlabs audio sound'
  ),
  entry(
    'voice',
    'pill',
    'Heads-up display',
    'Choose a microphone, show or hide the floating Uuli circle and set voice shortcuts for Ask Uuli and Dictation.',
    'hud pill overlay menu bar menubar screenshot screen capture desktop hotkey keyboard microphone mic input audio device dictation agent talk disable setup walkthrough draw drawing gestures'
  ),
  entry(
    'voice',
    'dictation-models',
    'Dictation models',
    'Download and choose an offline speech model for Dictation.',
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
    'health money family private'
  ),
  entry(
    'privacy',
    'data',
    'Your data',
    'Export, import or restore your data.',
    'password backup delete reset'
  ),
  entry(
    'activity',
    'left',
    'What left this Mac',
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
  )
];

export const sectionFor = (id: string) =>
  sections.find((s) => s[0] === id) ??
  sections.find((s) => s[0] === settings.find((r) => r.id === id)?.section) ??
  sections[0];

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
export function findSettings(query: string, dev: boolean) {
  const tokens = words(query).split(' ').filter(Boolean);
  const terms = tokens.filter(
    (t) =>
      ![
        'i',
        'my',
        'me',
        'the',
        'do',
        'can',
        'how',
        'uuli',
        'to',
        'turn',
        'on',
        'off',
        'let',
        'a',
        'what',
        'who',
        'is'
      ].includes(t)
  );
  const ranked = settings
    .filter((r) => dev || r.id !== 'debug')
    .map((r) => {
      const fields = [r.title, r.aliases, r.about, sectionFor(r.section)[1]].map(words);
      const score = (terms.length ? terms : tokens).reduce((sum, t) => {
        const i = fields.findIndex((s) => s.includes(t));
        return i < 0 ? sum : sum + 5 - i + Number(fields[i].split(' ').includes(t));
      }, 0);
      return { r, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return ranked.filter((x) => x.score >= ranked[0].score * 0.68).map((x) => x.r);
}
