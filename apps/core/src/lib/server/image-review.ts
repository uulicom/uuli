import { memory } from '@uuli/memory';
import type { GeneratedImage } from '../chats/progress.ts';

type Batch = { images: GeneratedImage[]; missing: Set<string>; run?: string; context?: string };
const batches = new Map<string, Batch>();

export function beginImageReview(chat: string) {
  const batch: Batch = { images: [], missing: new Set() };
  batches.set(chat, batch);
  return {
    batch,
    track(run: string, key: string, success: boolean) {
      batch.run = run;
      if (success) batch.missing.delete(key);
      else batch.missing.add(key);
    },
    close() {
      if (batches.get(chat) === batch) batches.delete(chat);
    }
  };
}

export function visualApproval(text: string) {
  return (
    /\b(?:designs?|mockups?|renders?|screens?(?:hots?)?|images?|visuals?|ux|ui|layouts?|prototypes?)\b/i.test(
      text
    ) &&
    /\b(?:approve|approval|sign[ -]?off|looks? good|ready for (?:your )?review|proceed|go ahead|start implementation|green light)\b/i.test(
      text
    )
  );
}

export function reviewState(images: GeneratedImage[], missing: number) {
  const team = images.filter((i) => i.delivery);
  const rendered = team.filter((i) => i.delivery === 'rendered').length;
  const failed = team.filter((i) => i.delivery === 'failed').length + missing;
  const expected = team.length + missing;
  return {
    receipts: team.map(({ id, delivery }) => ({ imageId: id, status: delivery })),
    expected,
    rendered,
    failed,
    pending: expected - rendered - failed,
    ready: expected > 0 && rendered === expected
  };
}

export async function reviewStatus(chat: string, run?: string) {
  const live = batches.get(chat);
  if (live && (!run || !live.run || run === live.run)) {
    const state = reviewState(live.images, live.missing.size);
    if (state.expected) return state;
  }
  const { db } = await memory();
  const row = (
    await db.query<{ images: GeneratedImage[] | null; missing: number }>(
      `select trail->'images' images, (trail->>'missingImages')::int missing from chat_messages
 where chat_id=$1 and role='uuli' and not failed and trail ? 'imageReviewRun'
 and ($2::text is null or trail->>'imageReviewRun'=$2)
 order by created_at desc,id desc limit 1`,
      [chat, run ?? null]
    )
  ).rows[0];
  return row ? reviewState(row.images ?? [], row.missing ?? 0) : undefined;
}

export async function holdVisualApproval(chat: string, text: string, run?: string) {
  if (!visualApproval(text)) return false;
  const { workers } = await import('./workflows/active.ts');
  const worker = workers.get(chat);
  const scoped = worker?.run.id ?? run ?? batches.get(chat)?.context;
  const state = await reviewStatus(worker?.run.parent_chat_id ?? chat, scoped);
  return state ? !state.ready : !!scoped;
}

export function reviewMessage(text: string, status: ReturnType<typeof reviewState>) {
  if (status.ready || !visualApproval(text)) return text;
  const notice = !status.expected
    ? 'Image review is on hold until the screens are delivered here.'
    : 'Image review is on hold. ' +
      status.rendered +
      ' of ' +
      status.expected +
      ' images confirmed when this reply was sent. ' +
      (status.failed
        ? 'Some images could not be delivered.'
        : 'Other images may still be loading.');
  // Retain independent progress and any unrelated questions.
  const rest = text
    .split('\n')
    .filter(
      (line) =>
        !visualApproval(line) &&
        !/(?:please approve|can (?:we|i) proceed|shall (?:we|i) proceed|ready for (?:your )?review|start implementation|green light|looks? good|go ahead)/i.test(
          line
        )
    );
  return [notice, rest.join('\n').trim()].filter(Boolean).join('\n\n');
}
