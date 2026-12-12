import { json } from '@sveltejs/kit';
import { chatChanges } from '#lib/server/live/made.ts';

/**
 * What chats changed on this Mac, newest first: each answer's applied changes and each tool Uuli
 * installed, for Settings' "What Uuli changed" beside Organize's moves and saved drafts. Undo is
 * the change card's own (`/api/changes/[id]` `{ undo: true }`) and an install's uninstall
 * (`/api/installs` `{ uninstall }`).
 */
export async function GET() {
  return json({ changes: await chatChanges() });
}
