// Each beat is a separate Pocket TTS clip, with the same pronunciation and pacing as the reveal.
// Only fixed copy belongs here. Never include profile names, paths or scan results.
export const FULL_DISK_RETURN =
  'If your Mac asks to quit and reopen Uuli, choose “Later” and come back here to continue.';

export const SETUP_SCRIPT = {
  compare: [
    "Hi, I'm Uuli. Your memories stay on this computer.",
    'Fully connected lets your AI read relevant passages, so it can help you remember details.',
    'Balanced lets you pick what text to share. Private keeps AI off.',
    'You can review your choices before I start.'
  ],
  profiles: [
    'Choose an AI profile, or install a provider here.',
    'Already signed in? Choose Connect all, and watch each profile light up.',
    'Pick the AI you want to use most, then continue.'
  ],
  ask: [
    'Want a hand keeping track of promises?',
    "With your permission, I'll look for requests in messages, and check your calendar for commitments.",
    'Yes lets me scan them once. You can choose ongoing updates separately.'
  ],
  alerts: [
    'I can spot requests and promises in your chat alerts.',
    'Choose Yes to include them in this scan.'
  ],
  skip: [
    'Without this access, I may miss requests and commitments.',
    'You can continue without it, and change your mind in Settings.'
  ],
  disk: [
    'Your Mac needs one more permission.',
    'Open System Settings, and switch on Full Disk Access for Uuli.',
    FULL_DISK_RETURN,
    "If you go on without it, I'll wait until you turn it on."
  ],
  folders: [
    "Your Desktop, Documents, and Downloads help me understand what you're working on.",
    'Full Disk Access also covers Safari and Screen Time.',
    FULL_DISK_RETURN,
    'You can allow just these folders, or skip this step.'
  ],
  files: ['Your Mac will ask about each folder.', 'Choose which ones to allow, then continue.'],
  ready: [
    "I'm ready to get to know you.",
    "I'll spend a few minutes learning from the sources you choose, then show you what I found.",
    'You can review those sources here before I start.'
  ],
  more: [
    "I'm ready to get to know you.",
    'For more context, you can include document text, browsing history, searches, and first AI prompts.',
    'You can include Apple Mail too, or turn on all the scan options shown here.',
    "You'll review AI sharing next."
  ],
  access: [
    'These switches control what I read on this computer.',
    'You can also choose folders, or tell me which topics to leave out of drafts.',
    "When you're happy with your choices, select Get to know me."
  ],
  connect: [
    "Here's what your AI can use.",
    "If you allow saved passages, your provider may receive other people's messages, too.",
    'Check the switches, then continue to start the scan.'
  ],
  run: ["I'm getting to know you now.", "This can take a few minutes. I'll show you what I find."]
} as const;

export type SetupStep = keyof typeof SETUP_SCRIPT;

export function setupLine(step: string, beat: number): string | undefined {
  if (!Object.hasOwn(SETUP_SCRIPT, step) || !Number.isSafeInteger(beat)) return;
  return SETUP_SCRIPT[step as SetupStep][beat];
}
