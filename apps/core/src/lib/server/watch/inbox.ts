// Check only the modification stamps of enabled inboxes. SQLite writes can land
// entirely in the WAL. Checking by name also catches a replaced database or a recreated WAL.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import {
  ENVELOPE_INDEX,
  IMESSAGE_DB,
  mailRoot,
  NOTIFICATIONS_DB,
  WHATSAPP_DB,
  WINDOWS_NOTIFICATIONS_DB
} from '@uuli/funnel';
import { available, os } from '@uuli/platform';
import type { WatchState } from './state.ts';

export const INBOX_MS = 3000;
export type Inbox = 'messages' | 'mail';
export type Stamps = Partial<Record<Inbox, string>>;

async function stamp(file: string) {
  const info = await stat(file).catch(() => null);
  return info ? [info.ino, info.size, info.mtimeMs].join(':') : '';
}

async function stamps(files: string[]) {
  return (await Promise.all(files.flatMap((file) => [stamp(file), stamp(file + '-wal')]))).join(
    '|'
  );
}

export async function inboxStamps(
  home: string | null,
  watch: WatchState,
  access: AccessChoice | null | undefined
): Promise<Stamps> {
  const current: Stamps = {};
  // Even an expired pause must wait for resume to move the cursors beyond the gap.
  if (!home || !watch.on || watch.pausedUntil !== null) return current;
  if (access?.deep?.messages === true && available('messages')) {
    const files = [
      ...(available('imessage') ? [IMESSAGE_DB] : []),
      ...(available('whatsapp') ? [WHATSAPP_DB] : []),
      ...(available('alerts') ? [os === 'win32' ? WINDOWS_NOTIFICATIONS_DB : NOTIFICATIONS_DB] : [])
    ];
    current.messages = await stamps(files.map((path) => join(home, path)));
  }
  if (access?.deep?.mail === true && available('mail')) {
    const dir = await mailRoot(home);
    current.mail = dir.ok ? await stamps([join(dir.root, ENVELOPE_INDEX)]) : '';
  }
  return current;
}

// The full sweep owns first reads. Snapshot BEFORE reading so a change during a slow sort
// stays visible next time. An unchanged, missing or switched-off inbox schedules no read.
export function changedInboxes(previous: Stamps, current: Stamps): Inbox[] {
  return (['messages', 'mail'] as const).filter(
    (k) => current[k] !== undefined && previous[k] !== undefined && current[k] !== previous[k]
  );
}
