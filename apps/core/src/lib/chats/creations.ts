import type { WorkItem } from './work.svelte.ts';

export const creationComposer = Symbol('creation-composer');
export function livePage(source: string) {
  return /\bUuli\s*\??\.\s*store\s*(?:\?\.)?\(/.test(source);
}

// Desktop review metadata only. No page fields or values are shown here.
export interface ProgressSource {
  id: string;
  title: string;
  revision: number;
  saved: string;
}
export type CreationComposer = (chat: string, kind: 'team' | 'version', file: string) => void;

export interface Creation {
  id: string;
  name: string;
  file: string;
  line: string;
  version: number;
  current: boolean;
  live?: boolean;
  index?: number;
  set?: string;
  item?: string;
  media?: WorkItem['media'];
}

// A title is a display label, never a file name, destination or a prompt.
export function creationTitle(source: string) {
  const title = /<title(?:\s[^>]*)?>([^<>]{1,160})<\/title>/i.exec(source)?.[1];
  return (
    title?.normalize('NFC').replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || ''
  );
}

export function restoredVersion(trail: unknown, index: number) {
  const id = (trail as { activeDrafts?: Record<string, unknown> } | undefined)?.activeDrafts?.[
    String(index)
  ];
  return typeof id === 'string' && /^[0-9a-f]{64}$/.test(id) ? id : undefined;
}

export function seedName(ext: string) {
  if (ext === 'html' || ext === 'htm') return 'index.html';
  if (/^(?:svg|md|txt|csv|docx|xlsx|pptx|pdf|png|jpe?g|webp|gif|wav|mp4|webm|mov|m4v)$/.test(ext))
    return 'draft.' + ext;
}
