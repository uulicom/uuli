import {
  artifactSession,
  readArtifact,
  type Artifact,
  type ArtifactRequest
} from '@uuli/remote-protocol';
import type { ProgressSource } from './creations.ts';

async function post(action: unknown) {
  const response = await fetch('/api/artifacts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-uuli-save': 'artifact' },
    body: JSON.stringify(action)
  });
  if (!response.ok) throw Error();
  return response.json();
}
export const artifactCall: ArtifactRequest = post;

type PageRef = { id: string; chatId: string; line: string; index: number };
export function previousProgress(
  page: PageRef
): Promise<{ live: boolean; sources: ProgressSource[] }> {
  return post({ type: 'artifacts.progress', ...page });
}
export async function continueArtifact(page: PageRef, from: ProgressSource, title?: string) {
  await post({ type: 'artifacts.continue', ...page, from, title, confirmed: true });
}

let pending: ReturnType<ArtifactRequest> | undefined;
export function savedPages() {
  if (!pending)
    pending = artifactCall({ type: 'artifacts.list' }).finally(() => (pending = undefined));
  return pending;
}
export async function pageKey(chat: string, line: string, index: number, source: string) {
  const hash = async (text: string) =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
      (b) => b.toString(16).padStart(2, '0')
    ).join('');
  return hash(JSON.stringify([chat, line, String(index), await hash(source)]));
}

// Always pair edits with the saved bytes, even if a comparison or draft changes
// while the page is being loaded.
export async function livePreview(item: Artifact, request: ArtifactRequest = artifactCall) {
  const session = artifactSession(item, request);
  const source = await session.prepare(await readArtifact(item, request));
  return { source, tick: session.tick };
}
