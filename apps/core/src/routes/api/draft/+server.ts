import { json } from '@sveltejs/kit';
import {
  DRAFT_MODES,
  draftsDir,
  reopenDraft,
  reviseDraft,
  savedDrafts,
  replyable,
  replyables,
  writeDraft,
  type DraftMode
} from '#lib/server/drafts.ts';

/**
 * Make something: a draft in the person's voice, never sent, saved where `draftsDir` says:
 * Documents/Uuli Drafts, or Uuli's own Drafts folder when Documents syncs to iCloud.
 */
export async function POST({ request }) {
  const { mode, ask, replyTo, pick } = (await request.json()) as {
    mode?: string;
    ask?: string;
    /** For a reply: the message being answered. What to say (ask) may then be empty. */
    replyTo?: string;
    /** For a reply: the ref of the list item or message picked (`replyables`). */
    pick?: unknown;
  };
  // A pick is read again here, so who it is from and where come from Uuli, not from the page.
  const picked = mode === 'reply' && typeof pick === 'string' ? await replyable(pick) : null;
  const answering = replyTo?.trim() || picked?.text;
  if (!mode || !(mode in DRAFT_MODES) || !(ask?.trim() || answering))
    return json({ error: 'empty' }, { status: 400 });
  const result = await writeDraft(
    mode as DraftMode,
    (ask ?? '').trim().slice(0, 4000),
    answering?.slice(0, 8000) || undefined,
    picked
  );
  return 'error' in result ? json(result, { status: 409 }) : json({ draft: result });
}

/**
 * Which folder a draft made now goes to on this Mac, for Make's lede: `{ local }`. With
 * `?replyable`, what Make can reply to instead: `{ replyables }`.
 */
export async function GET({ url }: { url?: URL } = {}) {
  if (url?.searchParams.has('saved')) return json({ drafts: await savedDrafts() });
  const id = url?.searchParams.get('id');
  if (id !== undefined && id !== null) {
    const draft = await reopenDraft(id);
    return draft
      ? json({ draft })
      : json({ error: 'This draft is no longer available.' }, { status: 404 });
  }
  if (url?.searchParams.has('replyable')) return json({ replyables: await replyables() });
  return json({ local: (await draftsDir()).local });
}

export async function PATCH({ request }: { request: Request }) {
  const data = await request.json().catch(() => null);
  if (
    !data ||
    typeof data.id !== 'string' ||
    typeof data.revision !== 'string' ||
    (typeof data.body === 'string') === (typeof data.undo === 'string')
  )
    return json({ error: 'Choose a saved draft and one edit.' }, { status: 400 });
  const result = await reviseDraft(
    data.id,
    data.revision,
    typeof data.body === 'string' ? { body: data.body } : { undo: data.undo }
  );
  return 'error' in result
    ? json({ error: result.error }, { status: result.status })
    : json(result);
}
