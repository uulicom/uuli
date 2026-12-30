// Only these IDs may come from a reply. Labels, scope and save operations belong to Uuli.
import { readSwitch, writeSwitch, installSwitch, voiceStudySwitch } from '../capabilities.ts';

export const permissionLabels = {
  switchToAsk: 'Switch this chat to Ask mode',
  liveReads: readSwitch,
  liveWrites: writeSwitch,
  liveInstalls: installSwitch,
  calendar: 'Read my calendar',
  liveCalendar: 'Change your calendar when you ask',
  messages: 'Read Messages and chats',
  mail: 'Read my mail',
  mailAttachments: 'Read attachments',
  browser: 'Browser history',
  searches: 'Searches and pages',
  files: 'Files',
  documents: 'Inside documents',
  agentTools: "Let Uuli use this AI's tools",
  writingStudy: voiceStudySwitch,
  noteDay: 'Note my day',
  aiSort: 'Let my AI sort what Uuli flags',
  learnChats: 'Learn from my chats',
  aiSaves: 'Let my AI save to Uuli',
  aiReadsText: 'Let my AI read the full text'
} as const;

export type Permission = keyof typeof permissionLabels;
export type PermissionState = Partial<Record<Permission, boolean>>;
export const permissionIds = Object.keys(permissionLabels) as Permission[];

export const needs: Partial<Record<Permission, Permission[]>> = {
  switchToAsk: ['liveWrites'],
  liveWrites: ['liveReads'],
  liveInstalls: ['liveWrites'],
  liveCalendar: ['liveReads', 'calendar'],
  mailAttachments: ['mail'],
  searches: ['browser'],
  documents: ['files']
};

export function permissionRequests(value: unknown): Permission[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (id): id is Permission => typeof id === 'string' && Object.hasOwn(permissionLabels, id)
      )
    )
  ].slice(0, 3);
}

// Previous versions sent people to Settings. Recognize only explicit switch instructions.
export function permissionsIn(answer: string, declared: unknown): Permission[] {
  if (declared !== undefined) return permissionRequests(declared);
  const text = answer
    .replace(/```[^]*?```/g, '')
    .replace(/\*\*/g, '')
    .toLowerCase();
  if (!text.includes('settings')) return [];
  return permissionIds
    .filter((id) => {
      if (id === 'switchToAsk') return false;
      // Older replies used "automatic notes" for this switch.
      if (
        id === 'learnChats' &&
        /\b(?:turn on automatic notes|turn automatic notes on|enable automatic notes)\b/.test(text)
      )
        return true;
      const label = permissionLabels[id].toLowerCase();
      return (
        label.split(' ').length >= 4 &&
        ['turn on ', 'enable '].some((verb) =>
          ['', '"', '“'].some((quote) => text.includes(verb + quote + label))
        )
      );
    })
    .slice(0, 3);
}

/** Include missing prerequisites first. An absent state is unavailable, never an implicit off. */
export function missingPermissions(requested: Permission[], state: PermissionState): Permission[] {
  const result = new Set<Permission>();
  function add(id: Permission) {
    if (typeof state[id] !== 'boolean') return;
    for (const parent of needs[id] ?? []) add(parent);
    if (!state[id]) result.add(id);
  }
  for (const id of requested) add(id);
  return [...result];
}

/** The action on the button and the sentence left in the conversation. */
export const permissionChoices: Record<Permission, [string, string]> = {
  switchToAsk: ['Switch to Ask mode & continue', 'You switched this chat to Ask mode.'],
  liveReads: ['Allow file access', 'You let Uuli open files when you ask.'],
  liveWrites: ['Allow file changes', 'You let Uuli change files when you ask.'],
  liveInstalls: ['Enable install requests', 'You enabled software install requests.'],
  calendar: ['Allow calendar access', 'You let Uuli read your calendar.'],
  liveCalendar: ['Allow calendar changes', 'You let Uuli change your calendar when you ask.'],
  messages: ['Allow message access', 'You let Uuli read messages and chats.'],
  mail: ['Allow mail access', 'You let Uuli read your mail.'],
  mailAttachments: ['Allow attachment access', 'You let Uuli read mail attachments.'],
  browser: ['Include browser history', 'You included browser history in future scans.'],
  searches: ['Include searches and pages', 'You included searches and pages in future scans.'],
  files: ['Include selected folders', 'You included selected folders in future scans.'],
  documents: ['Allow document access', 'You let Uuli read the contents of your documents.'],
  agentTools: ['Enable connected tools', 'You enabled connected tools for your AI.'],
  writingStudy: ['Learn my writing style', 'You let your AI learn your writing style.'],
  noteDay: ['Turn on Note my day', 'You turned on Note my day.'],
  aiSort: ['Enable AI sorting', 'You let your AI sort what Uuli flags.'],
  learnChats: [
    'Turn on automatic notes',
    'You turned on automatic notes for future messages across Uuli chats.'
  ],
  aiSaves: [
    'Allow saving to Uuli',
    'You allowed connected AI profiles with “Allow changes” to save, update and forget thoughts in Uuli.'
  ],
  aiReadsText: ['Allow full text access', 'You let your AI read the full text.']
};

const bundled = new Set<Permission>(['switchToAsk', 'liveWrites', 'liveCalendar']);

function available(id: Permission, state: PermissionState): boolean {
  return typeof state[id] === 'boolean' && (needs[id] ?? []).every((key) => available(key, state));
}

/** A combined card must show the same settings the server will actually enable. */
export function permissionGrants(id: Permission, state: PermissionState): Permission[] {
  if (!available(id, state)) return [];
  if (bundled.has(id)) return missingPermissions([id], state);
  return state[id] ? [] : [id];
}

export function offeredPermissions(
  requested: Permission[],
  state: PermissionState,
  answered: readonly string[]
) {
  const cards = new Set<Permission>();
  const included = new Set<Permission>();
  for (const id of requested) {
    if (bundled.has(id)) {
      const grants = permissionGrants(id, state);
      // A duplicate prerequisite must not reappear after declining the combined card.
      for (const key of grants) if (key !== id) included.add(key);
      if (grants.length && !answered.includes(id) && !grants.some((key) => answered.includes(key)))
        cards.add(id);
    } else {
      for (const key of missingPermissions([id], state)) {
        if (!answered.includes(key) && (needs[key] ?? []).every((parent) => state[parent] === true))
          cards.add(key);
      }
    }
  }
  return [...cards].filter((key) => !included.has(key));
}

export function canContinuePermission(id: Permission) {
  return !['writingStudy', 'learnChats', 'aiSaves'].includes(id);
}

/** Only the final decision may restart an idle answer. */
export function postTurn(
  counts: { permissions: number; folders: number; installs: number; checks: number; work: number },
  busy: boolean
) {
  const pending = Object.values(counts).reduce((n, count) => n + count, 0);
  return { canContinue: !busy && pending === 1, showSetup: !busy && pending === 0 };
}
