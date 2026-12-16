import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { setupDraft } from '#lib/flow/setup-draft.ts';

// Separate from active access. The normal personal reset removes this setting too.
const KEY = 'onboarding-draft';

export async function GET() {
  const mem = await memory();
  const draft = setupDraft.safeParse(await mem.getSetting(KEY));
  return json(draft.success && !(await mem.latestReveal()) ? draft.data : null, {
    headers: { 'cache-control': 'no-store' }
  });
}

export async function PUT({ request }: { request: Request }) {
  const draft = setupDraft.nullable().safeParse(await request.json().catch(() => undefined));
  if (!draft.success) return json({ ok: false }, { status: 400 });
  const mem = await memory();
  await mem.setSetting(KEY, draft.data && !(await mem.latestReveal()) ? draft.data : null);
  return json({ ok: true });
}
