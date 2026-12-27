<script lang="ts">
  import { tick } from 'svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import { highlightFragment } from '../ui/markdown.ts';
  import type { ReviewLine } from './diff-types.ts';
  import {
    alignLines,
    changedWords,
    reviewNote,
    rowHeight,
    visibleRows,
    type Side
  } from './diff-review.ts';

  let {
    file,
    lines,
    split,
    oninsert,
    editing = $bindable(false)
  }: {
    file: string;
    lines: ReviewLine[];
    split: boolean;
    oninsert: (message: string) => void;
    editing?: boolean;
  } = $props();
  let viewport: HTMLDivElement;
  let field = $state<HTMLTextAreaElement>();
  let height = $state(0),
    top = $state(0);
  let selection = $state<{ side: Side; from: number; to: number }>();
  let dragging = $state(false);
  let note = $state('');
  const data = $derived(alignLines(lines, split));
  const range = $derived(visibleRows(top, height, data.rows.length));
  const visible = $derived(data.rows.slice(range.start, range.end));
  const comment = $derived(
    selection && reviewNote(file, lines, selection.side, selection.from, selection.to, note)
  );
  let jumped = $state<{ index: number; position: number }>();
  const active = $derived(
    jumped && jumped.index < data.hunks.length
      ? jumped.index
      : Math.max(
          0,
          data.hunks.findLastIndex((i) => i * rowHeight <= top + rowHeight)
        )
  );
  function move(step: number) {
    const { hunks } = data;
    if (!hunks.length) return;
    const index = (active + step + hunks.length) % hunks.length;
    viewport.scrollTop = Math.max(0, hunks[index] - 2) * rowHeight;
    jumped = { index, position: viewport.scrollTop };
  }
  function scrolled() {
    top = viewport.scrollTop;
    if (jumped && top !== jumped.position) jumped = undefined;
  }
  function key(event: KeyboardEvent) {
    if (
      viewport?.closest('[inert]') ||
      document.querySelector('[role=alertdialog],dialog[open],[aria-modal=true]') ||
      event.defaultPrevented ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.isComposing ||
      (event.target instanceof Element &&
        event.target.closest('input,textarea,select,[contenteditable]'))
    )
      return;
    if (event.key === 'n' || event.key === 'p') {
      event.preventDefault();
      move(event.key === 'n' ? 1 : -1);
    }
  }
  function begin(side: Side, n: number, extend: boolean) {
    if (extend && selection?.side === side) selection.to = n;
    else selection = { side, from: n, to: n };
  }
  async function finish() {
    dragging = false;
    if (!selection) return;
    editing = true;
    await tick();
    field?.focus();
  }
  function cancel() {
    note = '';
    selection = undefined;
    dragging = false;
    editing = false;
  }
</script>

<svelte:window
  onkeydown={key}
  onpointerup={() => {
    if (dragging) void finish();
  }}
  onpointercancel={() => {
    if (dragging) cancel();
  }}
/>

{#snippet gutter(line: ReviewLine, side: Side)}
  {@const n = line[side]}
  {#if n !== null}
    {@const selected =
      selection?.side === side &&
      n >= Math.min(selection.from, selection.to) &&
      n <= Math.max(selection.from, selection.to)}
    <button
      class="number hover:bg-accent-surface hover:text-accent-label"
      class:selected
      aria-pressed={!!selected}
      aria-label={'Comment on ' + (side === 'old' ? 'original' : 'updated') + ' line ' + n}
      title="Click or drag to comment"
      onpointerdown={(e) => {
        if (e.button === 0) {
          e.preventDefault();
          begin(side, n, e.shiftKey);
          dragging = true;
        }
      }}
      onpointerenter={() => {
        if (dragging && selection?.side === side) selection.to = n;
      }}
      onclick={(e) => {
        if (e.detail === 0) {
          begin(side, n, e.shiftKey);
          void finish();
        }
      }}
    >
      {n}
    </button>
  {:else}
    <span class="number"></span>
  {/if}
{/snippet}

{#snippet cell(line: ReviewLine | undefined, side: Side, other?: ReviewLine)}
  <div
    class="cell"
    class:added={line?.op === '+'}
    class:removed={line?.op === '-'}
    class:blank={!line}
  >
    {#if line}
      {#if !split || side === 'old'}{@render gutter(line, 'old')}{/if}
      {#if !split || side === 'new'}{@render gutter(line, 'new')}{/if}
      <span class="sign" aria-hidden="true">{line.op}</span>
      <span class="copyable markdown whitespace-pre">
        {#each changedWords(line.text, other?.text) as part}<span class:marked={part.changed}>
            {@html highlightFragment(part.text, file)}
          </span>{/each}
      </span>
    {/if}
  </div>
{/snippet}
<div
  class="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3 py-1 text-caption text-content-secondary"
>
  <span>Click or drag line numbers to comment</span>
  {#if data.hunks.length}
    <div class="flex items-center gap-1">
      <span class="tabular-nums" aria-live="polite">
        {active + 1} of {data.hunks.length}
        {data.hunks.length === 1 ? 'change' : 'changes'}
      </span>
      <Button
        variant="quiet"
        size="sm"
        title="Previous change (P)"
        aria-label="Previous change"
        onclick={() => move(-1)}
      >
        <Icon name="chevron-down" class="rotate-180" size={14} />
      </Button>
      <Button
        variant="quiet"
        size="sm"
        title="Next change (N)"
        aria-label="Next change"
        onclick={() => move(1)}
      >
        <Icon name="chevron-down" size={14} />
      </Button>
    </div>
  {/if}
</div>
<div
  bind:this={viewport}
  bind:clientHeight={height}
  onscroll={scrolled}
  class="min-h-0 flex-1 overflow-auto overscroll-contain font-mono text-small"
  role="region"
  aria-label="Changed lines"
  dir="ltr"
>
  <div style:block-size={data.rows.length * rowHeight + 'px'} class="min-w-full w-max">
    <div style:padding-block-start={range.start * rowHeight + 'px'}>
      {#each visible as row, i (range.start + i)}
        <div
          class="line"
          class:jump={jumped && range.start + i === data.hunks[active]}
          class:split
          style:block-size={rowHeight + 'px'}
        >
          {#if row.gap !== undefined}
            <div class="bg-surface-inset text-content-muted col-span-full px-4 text-caption">
              {row.gap || '⋯'}
            </div>
          {:else if split}
            {@render cell(row.old, 'old', row.new)}
            {@render cell(row.new, 'new', row.old)}
          {:else}
            {@render cell(row.old ?? row.new, 'new', row.peer)}
          {/if}
        </div>
      {/each}
    </div>
  </div>
</div>
{#if editing && selection}
  <form
    class="grid gap-2 border-t border-border-subtle bg-surface-page p-3"
    onsubmit={(e) => {
      e.preventDefault();
      if (comment) {
        oninsert(comment.message);
        cancel();
      }
    }}
  >
    <div class="text-small font-semibold">
      {selection.side === 'old' ? 'Original' : 'Updated'}
      {selection.from === selection.to
        ? 'line ' + selection.from
        : 'lines ' +
          Math.min(selection.from, selection.to) +
          ' to ' +
          Math.max(selection.from, selection.to)}
    </div>
    <textarea
      bind:this={field}
      bind:value={note}
      rows="2"
      maxlength="4000"
      class="field w-full resize-none px-3 py-2"
      aria-label="Review comment"
      placeholder="What should change here?"></textarea>
    <div class="flex flex-wrap items-center gap-2">
      {#if note.trim() && !comment}<span class="text-small text-status-caution-label" role="status">
          Select a shorter range without skipped lines.
        </span>{/if}
      <Button class="ms-auto" variant="quiet" onclick={cancel}>Cancel</Button>
      <Button type="submit" disabled={!comment}>Add to chat</Button>
    </div>
  </form>
{/if}

<style>
  .line {
    display: grid;
    line-height: 24px;
  }
  .line.jump {
    outline: 2px solid var(--color-accent-line);
    outline-offset: -2px;
  }
  .split {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .cell {
    display: flex;
    white-space: pre;
    tab-size: 4;
    padding-inline-end: 1rem;
  }
  .cell + .cell {
    border-inline-start: 1px solid var(--color-border-subtle);
  }
  .cell.blank {
    background: var(--color-surface-inset);
  }
  .added {
    --tone: var(--color-code-added);
  }
  .removed {
    --tone: var(--color-code-removed);
  }
  .added,
  .removed {
    background: color-mix(in srgb, var(--tone) 9%, transparent);
  }
  .marked {
    background: color-mix(in srgb, var(--tone) 22%, transparent);
    border-radius: 3px;
  }
  .sign {
    color: var(--tone);
    inline-size: 2.5ch;
    text-align: center;
    user-select: none;
  }
  .number {
    inline-size: 6ch;
    text-align: end;
    padding-inline-end: 1ch;
    user-select: none;
    color: var(--color-content-secondary);
    font-size: var(--text-caption);
    touch-action: none;
  }
  .number.selected {
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
    font-weight: 700;
  }
</style>
