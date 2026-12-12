<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';
  import { changeHead } from './change-head.ts';
  import { readAgain } from './store.svelte.ts';
  import type { WorkItem, WorkSet } from './work.svelte.ts';

  /**
   * What one answer changed on this Mac: each file with its diff, each check and command, and the
   * commit. Waiting changes have Apply and Discard (the click carries the page's one-time code);
   * applied ones have Undo. After a click the chat is read again, and the card draws its set as that
   * read gives it with its answer; a read that fails says so, with Try again.
   * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
   */
  let { set, chat }: { set: WorkSet; chat: string } = $props();

  let open = $state<Record<string, boolean>>({});
  let busy = $state(false);
  /** The chat read after a click failed: the card may be behind, and says so. */
  let behind = $state(false);

  /** Reads the chat again, with this card's set as it is now. */
  async function again() {
    behind = !(await readAgain(chat));
  }
  // Ready for Apply: waiting, and not waiting for a Yes to its folder first.
  const waiting = $derived(set.items.filter((i) => i.state === 'waiting' && !i.folder));
  const asks = $derived(set.asks ?? []);
  const applied = $derived(set.items.filter((i) => i.state === 'applied' && undoable(i)));
  // "1 changed, 1 waiting for your Apply": what is done is counted beside what waits.
  const head = $derived(changeHead(set.items, asks.length));

  const VERB: Record<WorkItem['kind'], string> = {
    edit: 'Changed',
    write: 'Rewrote',
    create: 'New file',
    delete: 'Deleted',
    move: 'Moved',
    command: 'Ran',
    check: 'Ran the check',
    commit: 'Committed'
  };

  const STATE: Record<WorkItem['state'], string> = {
    waiting: 'Waiting for your Apply',
    applied: 'Done',
    skipped: 'Left as it was',
    undone: 'Undone',
    discarded: 'Dropped',
    failed: 'Did not work'
  };

  function undoable(i: WorkItem): boolean {
    if (i.kind === 'command' || i.kind === 'check') return !!i.changed?.length;
    return true;
  }

  async function act(body: Record<string, unknown>, undo = false) {
    busy = true;
    const run = () =>
      send<{ ok: boolean; message?: string; left?: string[] }>(
        `/api/changes/${set.id}`,
        'POST',
        body
      );
    const r = undo ? await runUndo(run, toast) : await runSave(run, toast);
    if (r && !r.value.ok && r.value.message) toast(r.value.message);
    if (r?.value.left?.length) toast(r.value.left.join(' '));
    await again();
    busy = false;
  }

  /** Opens a file or shows it in Finder: only ever this click (rule 4). */
  async function show(body: { open: string } | { show: string }) {
    try {
      const r = await send<{ ok: boolean; message?: string }>(
        `/api/changes/${set.id}`,
        'POST',
        body
      );
      if (!r.ok && r.message) toast(r.message);
    } catch {
      toast('Uuli could not reach that file just now.');
    }
  }

  /** A size in plain words: 34 KB, 1.2 MB. */
  const size = (n: number) =>
    n < 1024
      ? `${n} bytes`
      : n < 1024 * 1024
        ? `${Math.max(1, Math.round(n / 1024))} KB`
        : `${(n / 1024 / 1024).toFixed(1)} MB`;

  /** "New PDF, 2 pages, 34 KB": what a document came out as. */
  const docWords = (i: WorkItem) =>
    i.doc
      ? [
          `${i.kind === 'create' ? 'New' : 'Replaced with a'} ${i.doc.name}`,
          i.doc.pages ? `${i.doc.pages} ${i.doc.pages === 1 ? 'page' : 'pages'}` : '',
          i.doc.detail ?? '',
          size(i.doc.bytes)
        ]
          .filter(Boolean)
          .join(', ')
      : '';

  const ended = (i: WorkItem) =>
    i.timedOut
      ? `stopped at its time limit after ${i.seconds} s`
      : `exit ${i.code ?? 'none'} after ${i.seconds} s`;
</script>

<div class="card flex flex-col gap-2 px-3.5 py-3" aria-label="What this answer changed">
  <p class="text-small font-semibold">{head}</p>
  {#each asks as f (f.path)}
    <div class="flex flex-wrap items-center gap-2">
      <p class="text-small">Let Uuli save in <span class="font-medium">{f.shown}</span>?</p>
      <Button size="sm" disabled={busy} onclick={() => void act({ saveIn: f.path, yes: true })}>
        Yes
      </Button>
      <Button
        variant="quiet"
        size="sm"
        disabled={busy}
        onclick={() => void act({ saveIn: f.path, yes: false })}
      >
        No
      </Button>
    </div>
  {/each}
  <ul class="flex flex-col gap-1.5">
    {#each set.items as i (i.id)}
      <li class="flex flex-col gap-1">
        <div class="text-small flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span class="font-medium">{i.doc ? docWords(i) : VERB[i.kind]}</span>
          {#if i.kind === 'command' || i.kind === 'check' || i.kind === 'commit'}
            <code class="bg-surface-inset min-w-0 truncate rounded-4 px-1">{i.command}</code>
            {#if i.kind !== 'commit'}<span class="text-content-muted">{ended(i)}</span>{/if}
            {#if i.sha}<span class="text-content-muted">{i.sha.slice(0, 8)}, not pushed</span>{/if}
            {#if i.changed?.length && i.kind !== 'commit'}
              <span class="text-content-muted">
                {i.changed.length}
                {i.changed.length === 1 ? 'file' : 'files'} changed
              </span>
            {/if}
          {:else if i.doc}
            <span class="min-w-0 truncate">{i.shown}</span>
          {:else}
            <span class="min-w-0 truncate">{i.shown}{i.toShown ? ` to ${i.toShown}` : ''}</span>
            {#if i.kind !== 'move' && i.kind !== 'delete' && !i.binary}
              <span class="text-status-success-label">+{i.added}</span>
              <span class="text-status-danger-label">−{i.removed}</span>
            {/if}
          {/if}
          <span class="text-content-muted text-caption ms-auto">
            {i.folder && i.state === 'waiting' ? 'Waiting for your Yes' : STATE[i.state]}
          </span>
          {#if i.source !== undefined}
            <button
              type="button"
              class="pressable text-content-muted hover:text-content-primary text-caption rounded-4"
              aria-expanded={!!open[i.id]}
              onclick={() => (open[i.id] = !open[i.id])}
            >
              {open[i.id] ? 'Hide what it came from' : 'Show what it came from'}
            </button>
          {:else if i.diff.length}
            <button
              type="button"
              class="pressable text-content-muted hover:text-content-primary text-caption rounded-4"
              aria-expanded={!!open[i.id]}
              onclick={() => (open[i.id] = !open[i.id])}
            >
              {open[i.id] ? 'Hide changes' : 'Show changes'}
            </button>
          {/if}
          {#if i.opens === 'open'}
            <button
              type="button"
              class="pressable text-accent-label text-caption rounded-4 hover:underline"
              disabled={busy}
              onclick={() => void show({ open: i.id })}
            >
              Open
            </button>
          {/if}
          {#if i.opens}
            <button
              type="button"
              class="pressable text-content-muted hover:text-content-primary text-caption rounded-4"
              disabled={busy}
              onclick={() => void show({ show: i.id })}
            >
              Show in Finder
            </button>
          {/if}
          {#if i.state === 'applied' && undoable(i)}
            <button
              type="button"
              class="pressable text-accent-label text-caption flex items-center gap-1 rounded-4 hover:underline"
              disabled={busy}
              onclick={() => void act({ undo: i.id }, true)}
            >
              <Icon name="undo" size={12} /> Undo
            </button>
          {/if}
        </div>
        {#if i.why && i.state === 'waiting'}
          <p class="text-status-caution-label text-caption">{i.why}</p>
        {/if}
        {#if i.note}<p class="text-content-muted text-caption">{i.note}</p>{/if}
        {#if open[i.id] && i.source !== undefined}
          <pre
            class="bg-surface-inset text-caption max-h-80 overflow-auto rounded-8 px-2 py-1.5 font-mono whitespace-pre-wrap">{i.source}</pre>
        {:else if open[i.id]}
          <pre
            class="bg-surface-inset text-caption max-h-80 overflow-auto rounded-8 px-2 py-1.5 font-mono"><code
              >{#each i.diff as d, k (k)}<span
                  class="block {d.op === '+'
                    ? 'text-code-added'
                    : d.op === '-'
                      ? 'text-code-removed'
                      : d.op === '…'
                        ? 'text-content-muted'
                        : ''}">{d.op === '…' ? `⋯ ${d.text}` : `${d.op} ${d.text}`}</span
                >{/each}</code
            ></pre>
        {/if}
      </li>
    {/each}
  </ul>
  {#if waiting.length || applied.length > 1}
    <div class="flex flex-wrap gap-2">
      {#if waiting.length && set.code}
        <Button size="sm" disabled={busy} onclick={() => void act({ apply: set.code })}>
          Apply {waiting.length === 1 ? 'this change' : `${waiting.length} changes`}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          onclick={() => void act({ discard: set.code })}
        >
          Discard
        </Button>
      {/if}
      {#if applied.length > 1}
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          onclick={() => void act({ undo: true }, true)}
        >
          <Icon name="undo" size={14} /> Undo all of these
        </Button>
      {/if}
    </div>
  {/if}
  {#if behind}
    <p class="text-content-muted text-caption flex flex-wrap items-center gap-2" role="status">
      This card may be out of date: Uuli could not read the chat again.
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void again()}>
        Try again
      </Button>
    </p>
  {/if}
</div>
