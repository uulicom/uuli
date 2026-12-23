// The page side of Desktop, Documents and Downloads (`lib/server/folder-access.ts`): where each
// stands, and the two presses that change it. Plain TypeScript, so a test loads it.

export type FolderAccess = 'allowed' | 'denied' | 'asking' | 'skipped' | 'unknown';
export type FolderRow = {
  id: 'desktop' | 'documents' | 'downloads';
  name: string;
  access: FolderAccess;
};

/** What each row says. */
export const FOLDER_LINE: Record<FolderAccess, string> = {
  allowed: 'Allowed',
  denied: 'Not allowed',
  asking: 'Waiting for your answer',
  skipped: 'Skipped',
  unknown: 'Not asked yet'
};

/** Where each folder stands, and whether Full Disk Access covers them. Asks macOS nothing. */
export async function folderAccess(): Promise<{ fullDisk: boolean; folders: FolderRow[] }> {
  const r = await fetch('/api/folder-access');
  if (!r.ok) throw new Error(`folder access: ${r.status}`);
  return r.json();
}

/** Has macOS ask the person for one folder; `asking` while its question is up. */
export async function askFolder(id: FolderRow['id']): Promise<FolderAccess> {
  try {
    const r = await fetch('/api/folder-access', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ask: id })
    });
    return r.ok ? ((await r.json()) as { access: FolderAccess }).access : 'asking';
  } catch {
    // The core is restarting: the question, if up, is still waiting.
    return 'asking';
  }
}

/** The person chose not to share the folders not yet answered. */
export async function skipFolders(): Promise<boolean> {
  return fetch('/api/folder-access', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skip: true })
  }).then(
    (r) => r.ok,
    () => false
  );
}

/** Whether the first run should ask: some folder never answered, and no Full Disk Access. */
export const needsAsking = (a: { fullDisk: boolean; folders: FolderRow[] }): boolean =>
  !a.fullDisk && a.folders.some((f) => f.access === 'unknown');

export function selectedFolders(choice: import('@uuli/contract').AccessChoice, rows: FolderRow[]) {
  return rows.filter((row) => choice.folders.some((path) => path.split('/').includes(row.name)));
}

export function requiresPermission(
  choice: import('@uuli/contract').AccessChoice,
  status: Awaited<ReturnType<typeof folderAccess>>
) {
  const s = choice.sources;
  return (
    !status.fullDisk &&
    (!!(s.messages || s.calendar || s.mail || s.browser || s.system) ||
      needsAsking({ ...status, folders: selectedFolders(choice, status.folders) }))
  );
}
