import { json } from '@sveltejs/kit';
import {
  beginImportChange,
  importedCount,
  removeOpenBrain
} from '#lib/server/import/open-brain.ts';

/** How many thoughts were imported from Open Brain. */
export async function GET() {
  return json({ imported: await importedCount() });
}

/** Takes every imported thought out again. */
export async function DELETE() {
  const finish = beginImportChange();
  if (!finish)
    return json({ ok: false, why: 'Wait for the Open Brain import to finish.' }, { status: 409 });
  try {
    return json({ ok: true, removed: await removeOpenBrain() });
  } finally {
    finish();
  }
}
