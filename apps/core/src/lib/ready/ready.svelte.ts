// Ready for you: replies Uuli's AI wrote in the person's voice, each for one item on their list,
// waiting for their yes. Nothing goes until they approve that one reply, and an approved one waits
// 10 seconds for Undo. Home and Your list read one copy, so a reply got ready in one place is there
// in the other.
import { heldReady } from '#lib/held.ts';
import { sayLearned } from '#lib/lessons/learned.ts';
import { NO_AI } from '#lib/no-ai.ts';
// A type only: erased at build, so the page loads nothing from the server.
import type { Approve } from '#lib/server/ready/index.ts';
import { toast, type LinkedText } from '#lib/ui/toast.svelte.ts';
import { runSave } from '#lib/ui/undo.ts';
import { approve, dismiss, noteCopied, saveEdit, undo } from './requests.ts';

/** One reply, as `lib/server/ready/index.ts` keeps it. */
export interface Ready {
  id: string;
  item_id: string;
  releasePages?: string[];
  /** `messages`: Uuli can send it, on a yes. `copy`: the person sends it themselves. */
  channel: 'messages' | 'copy';
  app: string | null;
  to_name: string | null;
  to_handle: string | null;
  text: string;
  draft: string;
  /** One line on what to check, about the draft as the AI wrote it. */
  note: string | null;
  /** What needs a second look before it goes: money, a code, someone new. */
  checks: string[];
  /** Each topic the AI left out of it by a rule of theirs; its line is among `checks`. */
  left?: { rule: string; phrase: string; who: string; to: string }[];
  /** A reply to send, or a plan, a checklist or a payment note for the person to use. */
  shape: 'reply' | 'plan' | 'checklist' | 'payment';
  /** The item changed after this was written, so it may not fit now. */
  stale?: boolean;
  status: 'ready' | 'sending' | 'going' | 'sent' | 'copied' | 'dismissed' | 'failed';
  send_at: string | null;
  sent_at: string | null;
  result: string | null;
  created: string;
}

export const ready = $state<{
  list: Ready[];
  /** Items whose reply is being written now, by item id. */
  working: Record<string, boolean>;
  /** Why an item's reply could not be written, by item id; a hold links to where to change it. */
  said: Record<string, string | LinkedText>;
  /** Items whose reply the person asked for ("Draft a reply to Sam"), so a retry asks for one too. */
  asked: Record<string, boolean>;
}>({ list: [], working: {}, said: {}, asked: {} });

// Plain TypeScript, so the server says the same of each item to a chat.
export { answered, canReady } from './lines.ts';

/** The newest reply for an item that is still worth showing. */
export const readyFor = (item: string) =>
  ready.list.find((r) => r.item_id === item && !r.id.startsWith('task:'));

export async function refreshReady() {
  try {
    const r = await fetch('/api/ready');
    if (r.ok) ready.list = ((await r.json()) as { ready: Ready[] }).ready;
  } catch {
    // The core is restarting; the next refresh catches up.
  }
}

// Keep alternatives only in this session. The chosen text stays in the existing draft.
export const versions = $state<Record<string, string[]>>({});
export function rememberVersion(id: string, text: string) {
  const all = versions[id] ?? [];
  if (!all.includes(text)) versions[id] = [...all, text].slice(-12);
}
const WHY: Record<string, string> = {
  'no-item': 'This is no longer open on your list.',
  'no-ai': NO_AI,
  answered: 'You already answered this. What is left is doing it.',
  failed: 'Your AI did not answer. Try again in a moment.'
};

/**
 * "Get it ready": the person's AI writes what this item needs, picked by the job. With `reply`, the
 * person asked for a reply to its person, so a reply is what comes back. It can take a minute.
 */
export async function getReady(
  item: string,
  reply = false,
  options?: { plan: true; checklist?: boolean } | { revision: { id: string; instruction: string } }
) {
  if (ready.working[item]) return;
  ready.working[item] = true;
  if (reply) ready.asked[item] = true;
  else delete ready.asked[item];
  delete ready.said[item];
  try {
    const r = await fetch('/api/ready', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(reply ? { item, reply } : { item, ...options })
    });
    const j = (await r.json()) as
      { ok: true; ready: Ready } | { ok: false; why: string; category?: string };
    if (j.ok) {
      const prior = readyFor(item);
      if (prior && prior.id === j.ready.id) rememberVersion(prior.id, prior.text);
      rememberVersion(j.ready.id, j.ready.text);
      ready.list = [
        j.ready,
        ...ready.list.filter((x) => x.item_id !== item || x.id.startsWith('task:'))
      ];
      if (prior?.id === j.ready.id) await refreshReady();
      return true;
    } else ready.said[item] = j.why === 'held' ? heldReady(j.category) : (WHY[j.why] ?? WHY.failed);
  } catch {
    ready.said[item] = WHY.failed;
  } finally {
    delete ready.working[item];
  }
}

/**
 * The person's yes to this one reply, sent in 10 seconds unless undone. A refused or unanswered
 * request comes back as `failed`, so the card says nothing went out.
 */
export async function approveSend(
  id: string,
  text: string,
  checked: boolean
): Promise<Approve | { ok: false; why: 'failed' }> {
  try {
    return await approve(id, text, checked);
  } catch {
    return { ok: false, why: 'failed' };
  } finally {
    await refreshReady();
  }
}

/**
 * Undo during the 10 seconds. Throws when the core refuses or answers that nothing was held (the
 * time ran out), so the card says "That did not undo." while the reload shows Sending or Sent.
 */
export async function undoSend(id: string) {
  try {
    await undo(id);
  } finally {
    await refreshReady();
  }
}

/**
 * Keeps the person's edit, so it is still there after the card closes or the item changes. False
 * when the core did not keep it; the card then says so.
 */
export async function keepEdit(id: string, text: string, previous?: string): Promise<boolean> {
  try {
    const { ready: saved } = await saveEdit(id, text, previous);
    ready.list = ready.list.map((item) =>
      item.id === id ? { ...item, text: saved.text, checks: saved.checks } : item
    );
    return true;
  } catch {
    return false;
  } finally {
    await refreshReady();
  }
}

/** Not now: the reply goes away; the item stays on the list. A refusal keeps the card and says so. */
export async function dismissReady(id: string) {
  await runSave(() => dismiss(id), toast);
  await refreshReady();
}

/**
 * They copied it to send themselves. Uuli may learn from how they changed the draft, and says
 * what it learned; else it says where to paste. A refusal keeps the card and says it did not save.
 */
export async function markCopied(r: Ready, text: string): Promise<void> {
  const saved = await noteCopied(r.id, text, toast);
  await refreshReady();
  if (!saved) return;
  if (saved.value) sayLearned(saved.value);
  else toast(`Copied. Paste it ${r.app ? `in ${r.app}` : 'where it goes'}.`);
}

/** What happened to a send, in plain words. */
export function outcome(r: Ready): string {
  const to = r.to_name ?? 'them';
  if (r.status === 'sent') return `Sent to ${to} in Messages.`;
  switch (r.result) {
    case 'not-running':
      return "Messages isn't open. Open it, then send again.";
    case 'denied':
      return 'Uuli needs your OK to send through Messages: System Settings › Privacy & Security › Automation.';
    case 'unknown':
      return "Uuli can't tell if it went. Check Messages before sending again.";
    default:
      return "Didn't send. Nothing went out.";
  }
}
