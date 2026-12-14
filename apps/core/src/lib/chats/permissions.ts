// Only these IDs may come from a reply. Labels, scope and save operations belong to Uuli.
import { readSwitch, writeSwitch, installSwitch, voiceStudySwitch } from '../capabilities.ts';

export const permissionLabels = {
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
  aiReadsText: 'Let my AI read the full text'
} as const;

export type Permission = keyof typeof permissionLabels;
export type PermissionState = Partial<Record<Permission, boolean>>;
export const permissionIds = Object.keys(permissionLabels) as Permission[];

export const needs: Partial<Record<Permission, Permission[]>> = {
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
