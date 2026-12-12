<script lang="ts" module>
  /** Undo refused because the person changed the draft since Uuli wrote it. */
  export const EDITED_DRAFT = 'You changed this draft, so it stays.';
</script>

<script lang="ts">
  import { dateWords } from '@uuli/contract';
  import Button from '#lib/ui/Button.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runUndo } from '#lib/ui/undo.ts';
  import { files, organize, place, size } from './client.ts';
  import type { JournalBatch } from './types.ts';

  /**
   * A history of what Uuli changed, each batch with an Undo. Organize mounts it with its own words;
   * Settings' "What Uuli changed" passes its own.
   */
  let {
    batches,
    onchange,
    intro = 'Everything Uuli has moved for you. Undo puts a whole batch back where it was.',
    empty = {
      title: 'Nothing moved yet.',
      body: 'When you say yes to a group, it shows here with an Undo.'
    }
  }: {
    batches: JournalBatch[];
    onchange: () => void;
    intro?: string;
    empty?: { title: string; body: string };
  } = $props();

  /** How a row's line starts, and whether it gives the size, for each kind of change. */
  const ROW: Record<JournalBatch['action'], { lead: (n: number) => string; size: boolean }> = {
    move: { lead: (n) => `${files(n)} to`, size: true },
    trash: { lead: (n) => `${files(n)} to`, size: true },
    write: { lead: (n) => `${n === 1 ? '1 draft' : `${n} drafts`} in`, size: false }
  };

  let busy = $state<Record<string, boolean>>({});
  let notes = $state<Record<string, string>>({});

  async function undo(b: JournalBatch) {
    busy[b.id] = true;
    const undone = await runUndo(() => organize.undo(b.id), toast);
    busy[b.id] = false;
    if (!undone) return;
    const r = undone.value;
    notes[b.id] = r.refused.some((x) => x.reason === 'edited')
      ? EDITED_DRAFT
      : r.refused.length
        ? `${files(r.refused.length)} stayed: something else now has the name, or the file is gone.`
        : '';
    onchange();
  }
</script>

<section class="flex flex-col gap-3" aria-label="History">
  <p class="text-content-muted text-small">{intro}</p>
  {#if batches.length === 0}
    <Empty icon="undo" title={empty.title}>{empty.body}</Empty>
  {:else}
    <ul class="card flex flex-col gap-0.5 p-1">
      {#each batches as b (b.id)}
        <li class="row flex items-center gap-3 px-3 py-2.5">
          <div class="min-w-0 flex-1">
            <div class="text-body truncate font-medium {b.undone ? 'text-content-secondary' : ''}">
              {b.title}
            </div>
            <div class="text-content-muted text-caption tabular-nums">
              {ROW[b.action].lead(b.count)}
              <span title={b.where}>{place(b.where)}</span>{ROW[b.action].size
                ? ` · ${size(b.bytes)}`
                : ''} · {dateWords(b.at)}
            </div>
            {#if notes[b.id]}
              <div class="text-content-muted text-caption mt-0.5">{notes[b.id]}</div>
            {/if}
          </div>
          {#if b.undone}
            <span class="text-content-muted text-small shrink-0 px-2.5">Undone</span>
          {:else}
            {#if b.undoneCount}
              <span class="text-content-muted text-caption shrink-0 tabular-nums">
                {b.undoneCount} of {b.count} back
              </span>
            {/if}
            <Button size="sm" variant="secondary" busy={busy[b.id]} onclick={() => undo(b)}>
              Undo
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>
