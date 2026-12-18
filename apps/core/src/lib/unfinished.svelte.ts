import { withMarkers, withoutMarkers, type Attachment } from './chats/attachments.ts';
import { editorHint, readInputHint, reviewInput, type InputHint } from './input-warning.ts';
import { get, Refused } from '#lib/api.ts';
import { toast } from '#lib/ui/toast.svelte.ts';

type Entry = {
  submittedHint?: InputHint;
  body: string;
  original: string | null;
  hint?: InputHint;
  files?: Attachment[];
};
const entries = $state<Record<string, Entry | null>>({});
const submitting = new Map<string, Entry>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Map<string, Promise<void>>();
const endpoint = '/api/unfinished';
let loaded = false;

export function restoreTyping() {
  if (!loaded) {
    void get<(Entry & { slot: string })[]>(endpoint)
      .then((rows) => {
        for (const { slot, body, original } of rows) {
          // Typing or clearing during startup wins over a late read.
          if (!Object.hasOwn(entries, slot)) entries[slot] = { body, original };
        }
        loaded = true;
      })
      .catch(() => toast('Uuli couldn’t load unfinished drafts.'));
  }
  const flush = () => {
    for (const slot of timers.keys()) save(slot);
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', flush);
  return () => {
    flush();
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', flush);
  };
}

// Serialize changes per editor. A slow save must never put back text that was sent or discarded.
function save(slot: string) {
  clearTimeout(timers.get(slot));
  timers.delete(slot);
  const entry = entries[slot];
  // Submitted messages trim leading whitespace and may append file markers.
  const reviewText =
    entry?.files?.length && slot.startsWith('chat:')
      ? withMarkers(entry.body, entry.files)
      : undefined;
  const write = async () => {
    try {
      if (entry !== entries[slot] && submitting.get(slot) !== entry) return;
      // Attachments live only in this window. A restored draft cannot refer to missing files.
      const saved = entry?.files?.length
        ? withoutMarkers(entry.body, entry.files).trim()
        : entry?.body;
      const body = JSON.stringify({
        slot,
        body: saved || null,
        original: entry?.original,
        reviewText
      });
      const result = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        keepalive: new Blob([body]).size < 64000
      });
      if (!result.ok)
        throw new Refused(
          endpoint,
          result.status,
          result.status === 422 ? await readInputHint(result) : undefined
        );
    } catch (e) {
      if (entry !== entries[slot] && submitting.get(slot) !== entry) return;
      if (e instanceof Refused && e.status === 422) {
        // The chat editor keeps one warning next to the affected draft, including on retry.
        if (entry && e.hint && slot.startsWith('chat:')) {
          entry.hint = reviewText ? editorHint(entry.body, e.hint) : e.hint;
          return;
        }
        toast(
          e.hint
            ? reviewInput(e.hint, 'your draft') + ' It stays in this window only.'
            : 'This draft looks like it contains a password or code. It stays in this window only.'
        );
      } else {
        toast('Uuli couldn’t save this draft. Keep this window open and try again.');
      }
    }
  };
  const next = saving.get(slot)?.then(write) ?? write();
  saving.set(slot, next);
  void next.finally(() => {
    if (saving.get(slot) === next) saving.delete(slot);
  });
}

export function unfinished(slot: string) {
  function update(entry: Entry | null) {
    submitting.delete(slot);
    entries[slot] = entry;
    // Save periodically even during continuous typing. Clearing takes effect immediately.
    if (!entry) save(slot);
    else if (!timers.has(slot))
      timers.set(
        slot,
        setTimeout(() => save(slot), 300)
      );
  }
  return {
    get entry() {
      return entries[slot];
    },
    get hint() {
      return entries[slot]?.submittedHint ?? entries[slot]?.hint;
    },
    get text() {
      return entries[slot]?.body ?? '';
    },
    set text(body: string) {
      const files = entries[slot]?.files;
      update(body || files?.length ? { body, original: null, files } : null);
    },
    get files() {
      return entries[slot]?.files ?? [];
    },
    attach(body: string, files: Attachment[]) {
      update(body || files.length ? { body, original: null, files } : null);
    },
    edit(body: string, original: string) {
      const base = entries[slot]?.original ?? original;
      update(body === base ? null : { body, original: base });
    },
    clear() {
      update(null);
    },
    review(hint: InputHint) {
      const entry = submitting.get(slot);
      if (entry) entry.submittedHint = editorHint(entry.body, hint);
    },
    // A later answer must not clear what the user is already typing next.
    submit() {
      const entry = entries[slot];
      if (!entry) return;
      if (timers.has(slot)) save(slot);
      submitting.set(slot, entry);
      entries[slot] = null;
      return (ok: boolean) => {
        if (submitting.get(slot) !== entry) return;
        submitting.delete(slot);
        if (ok) save(slot);
        else update(entry);
      };
    }
  };
}

export function dropChatTyping(id: string) {
  for (const slot of Object.keys(entries)) {
    const [kind, chat] = slot.split(':');
    if (['chat', 'card', 'feedback', 'correction'].includes(kind) && chat === id) {
      clearTimeout(timers.get(slot));
      timers.delete(slot);
      submitting.delete(slot);
      delete entries[slot];
    }
  }
}
