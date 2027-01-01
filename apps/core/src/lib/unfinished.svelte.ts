import { withPassages, type ChatPassage } from './chats/passages.ts';
import { withoutMarkers, type Attachment } from './chats/attachments.ts';
import { get, Refused } from '#lib/api.ts';
import { toast } from '#lib/ui/toast.svelte.ts';

type Entry = {
  body: string;
  original: string | null;
  files?: Attachment[];
  passages?: ChatPassage[];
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
  const write = async () => {
    try {
      if (entry !== entries[slot] && submitting.get(slot) !== entry) return;
      // Attachments live only in this window. A restored draft cannot refer to missing files.
      const saved = entry?.files?.length
        ? withoutMarkers(entry.body, entry.files).trim()
        : entry?.body;
      const body = JSON.stringify({
        slot,
        body: withPassages(saved ?? '', entry?.passages) || null,
        hasAttachments: !!entry?.files?.length,
        original: entry?.original
      });
      const result = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        keepalive: new Blob([body]).size < 64000
      });
      if (!result.ok) throw new Refused(endpoint, result.status);
    } catch (e) {
      if (entry !== entries[slot] && submitting.get(slot) !== entry) return;
      toast('Uuli couldn’t save this draft. Keep this window open and try again.');
    }
  };
  const next = saving.get(slot)?.then(write) ?? write();
  saving.set(slot, next);
  void next.finally(() => {
    if (saving.get(slot) === next) saving.delete(slot);
  });
}

export function offerChatDraft(chat: string, body: string) {
  const slot = 'chat:' + chat;
  if (!loaded || submitting.has(slot) || entries[slot]) return false;
  unfinished(slot).text = body;
  return true;
}

export function unfinishedWorkflows() {
  return Object.keys(entries).flatMap((slot) => {
    if (!slot.startsWith('workflow:')) return [];
    const entry = entries[slot];
    return entry ? [{ slot, body: entry.body }] : [];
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
  function compose(body: string, files = entries[slot]?.files, passages = entries[slot]?.passages) {
    update(
      body || files?.length || passages?.length ? { body, original: null, files, passages } : null
    );
  }
  return {
    setPassages(items: ChatPassage[]) {
      compose(entries[slot]?.body ?? '', entries[slot]?.files, items);
    },
    get entry() {
      return entries[slot];
    },
    get text() {
      return entries[slot]?.body ?? '';
    },
    set text(body: string) {
      compose(body);
    },
    get files() {
      return entries[slot]?.files ?? [];
    },
    attach(body: string, files: Attachment[]) {
      compose(body, files);
    },
    edit(body: string, original: string) {
      const base = entries[slot]?.original ?? original;
      update(body === base ? null : { body, original: base });
    },
    clear() {
      update(null);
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
