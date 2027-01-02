<script lang="ts">
  import { dateWords } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { EDITED_DRAFT } from '#lib/organize/Journal.svelte';
  import { files, organize, place, size } from '#lib/organize/client.ts';
  import type { JournalBatch } from '#lib/organize/types.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import type { ChatChange } from '#lib/server/live/made.ts';
  import Button from '#lib/ui/Button.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runUndo } from '#lib/ui/undo.ts';
  import { changedRows, chatRowLine, chatUndoLabel, type ChangedRow } from './changed-rows.ts';
  import { changedEmpty, changedLine } from './words.ts';

  /**
   * Every change Uuli made on this Mac, newest first: Organize's moves and the drafts it saved,
   * from the one journal, and what a chat changed (files made, edited, moved or deleted, commands,
   * commits) or installed, each with its Undo. Organize's History is the journal alone.
   */
  let batches = $state<JournalBatch[]>([]);
  let changes = $state<ChatChange[]>([]);
  const w = $derived(platform.words);
  const rows = $derived(changedRows(batches, changes));
  let busy = $state<Record<string, boolean>>({});
  let notes = $state<Record<string, string>>({});

  /** How a journal row's line starts, and whether it gives the size. */
  const ROW: Record<JournalBatch['action'], { lead: (n: number) => string; size: boolean }> = {
    move: { lead: (n) => `${files(n)} to`, size: true },
    trash: { lead: (n) => `${files(n)} to`, size: true },
    write: { lead: (n) => `${n === 1 ? '1 draft' : `${n} drafts`} in`, size: false }
  };

  // A failed read keeps the list it had and logs why.
  async function load() {
    const [j, c] = await Promise.all([
      fetch('/api/organize/journal')
        .then(async (r) => ((await r.json()) as { batches: JournalBatch[] }).batches)
        .catch((e: unknown) => {
          console.error('uuli: could not read what Uuli changed', e);
          return null;
        }),
      fetch('/api/changes')
        .then(async (r) => ((await r.json()) as { changes: ChatChange[] }).changes)
        .catch((e: unknown) => {
          console.error('uuli: could not read what a chat changed', e);
          return null;
        })
    ]);
    if (j) batches = j;
    if (c) changes = c;
  }

  onMount(load);

  /** Posts and throws when the core refuses, so the Undo says it did not undo. */
  async function post<T>(url: string, body: object): Promise<T> {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!r.ok) throw new Error(`${url} answered ${r.status}`);
    return (await r.json()) as T;
  }

  async function undo(row: ChangedRow) {
    busy[row.id] = true;
    if (row.from === 'journal') {
      const undone = await runUndo(() => organize.undo(row.batch.id), toast);
      if (undone) {
        const r = undone.value;
        notes[row.id] = r.refused.some((x) => x.reason === 'edited')
          ? EDITED_DRAFT
          : r.refused.length
            ? `${files(r.refused.length)} stayed: something else now has the name, or the file is gone.`
            : '';
      }
    } else if (row.change.kind === 'install') {
      const id = row.change.id;
      const undone = await runUndo(
        () => post<{ ok: boolean; message?: string }>('/api/installs', { uninstall: id }),
        toast
      );
      if (undone) notes[row.id] = undone.value.ok ? '' : (undone.value.message ?? '');
    } else {
      const id = row.change.id;
      const undone = await runUndo(
        () => post<{ ok: boolean; left?: string[] }>(`/api/changes/${id}`, { undo: true }),
        toast
      );
      if (undone) notes[row.id] = undone.value.left?.join(' ') ?? '';
    }
    busy[row.id] = false;
    await load();
  }
</script>

<section class="flex flex-col gap-3" aria-label="History">
  <p class="text-content-muted text-small">{changedLine(w)}</p>
  {#if rows.length === 0}
    <Empty icon="undo" title={changedEmpty(w).title}>{changedEmpty(w).body}</Empty>
  {:else}
    <ul class="card flex flex-col gap-0.5 p-1">
      {#each rows as row (row.id)}
        {const undone = $derived(row.from === 'journal' ? row.batch.undone : row.change.undone)}
        {const back = $derived(
          row.from === 'journal' ? row.batch.undoneCount : row.change.undoneCount
        )}
        {const count = $derived(row.from === 'journal' ? row.batch.count : row.change.count)}
        <li class="row flex items-center gap-3 px-3 py-2.5">
          <div class="min-w-0 flex-1">
            <div class="text-body truncate font-medium {undone ? 'text-content-secondary' : ''}">
              {row.from === 'journal' ? row.batch.title : row.change.title}
            </div>
            <div class="text-content-muted text-caption tabular-nums">
              {#if row.from === 'journal'}
                {ROW[row.batch.action].lead(row.batch.count)}
                <span title={row.batch.where}>{place(row.batch.where)}</span>{ROW[row.batch.action]
                  .size
                  ? ` · ${size(row.batch.bytes)}`
                  : ''} · {dateWords(row.at)}
              {:else}
                {chatRowLine(row.change)} · {dateWords(row.at)} ·
                <a class="text-accent-label underline" href="/chats/{row.change.chat}">
                  Open the chat
                </a>
              {/if}
            </div>
            {#if notes[row.id]}
              <div class="text-content-muted text-caption mt-0.5">{notes[row.id]}</div>
            {/if}
          </div>
          {#if undone}
            <span class="text-content-muted text-small shrink-0 px-2.5">Undone</span>
          {:else}
            {#if back}
              <span class="text-content-muted text-caption shrink-0 tabular-nums">
                {back} of {count} back
              </span>
            {/if}
            <Button size="sm" variant="secondary" busy={busy[row.id]} onclick={() => undo(row)}>
              {row.from === 'chat' ? chatUndoLabel(row.change) : 'Undo'}
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>
