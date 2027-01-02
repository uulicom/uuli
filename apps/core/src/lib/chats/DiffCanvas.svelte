<script lang="ts">
  import { tick } from 'svelte';
  import { platform } from '../platform.svelte.ts';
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
    widestLine,
    type Side
  } from './diff-review.ts';

  let {
    file,
    lines,
    split,
    oninsert,
    readOnly = false,
    editing = $bindable(false)
  }: {
    file: string;
    lines: ReviewLine[];
    split: boolean;
    oninsert: (message: string) => void;
    readOnly?: boolean;
    editing?: boolean;
  } = $props();
  let viewport: HTMLDivElement;
  let field = $state<HTMLTextAreaElement>();
  let height = $state(0),
    top = $state(0),
    across = $state(0),
    width = $state(0);
  let selection = $state<{ side: Side; from: number; to: number }>();
  let pointer = $state<number>();
  const first = $derived(selection ? Math.min(selection.from, selection.to) : 0);
  const last = $derived(selection ? Math.max(selection.from, selection.to) : 0);
  const rangeLabel = $derived(
    (selection?.side === 'old' ? 'Original' : 'Updated') +
      (first === last ? ' line ' + first : ' lines ' + first + '–' + last)
  );
  function includesLine(side: Side, n: number | null) {
    return selection?.side === side && n !== null && n >= first && n <= last;
  }
  function drag(e: PointerEvent) {
    if (pointer !== e.pointerId || !selection) return;
    const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.cell');
    if (!cell || !viewport.contains(cell)) return;
    const number = cell.dataset[selection.side];
    if (number) selection.to = Number(number);
  }
  function commentKey(e: KeyboardEvent) {
    if (
      e.isComposing ||
      e.defaultPrevented ||
      e.key !== 'Enter' ||
      e.altKey ||
      e.shiftKey ||
      e.metaKey === e.ctrlKey
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && comment) field?.form?.requestSubmit();
  }
  let note = $state('');
  const data = $derived(alignLines(lines, split));
  const range = $derived(visibleRows(top, height, data.rows.length));
  // Both columns keep half the view and scroll their code sideways together.
  const widest = $derived(split ? widestLine(lines) : 0);
  const visible = $derived(data.rows.slice(range.start, range.end));
  const comment = $derived(
    pointer === undefined &&
      selection &&
      note.trim() &&
      reviewNote(file, lines, selection.side, selection.from, selection.to, note)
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
    // A scroll can still be reported just after this view closes.
    if (!viewport) return;
    top = viewport.scrollTop;
    across = viewport.scrollLeft;
    if (jumped && top !== jumped.position) jumped = undefined;
  }
  function key(event: KeyboardEvent) {
    if (
      viewport?.closest(
        '[inert],[hidden],[data-inspector-active="false"],.tile:not([data-current])'
      ) ||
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
    if (data.hunks.length > 1 && (event.key === 'n' || event.key === 'p')) {
      event.preventDefault();
      move(event.key === 'n' ? 1 : -1);
    }
  }
  function begin(side: Side, n: number, extend: boolean) {
    if (extend && selection?.side === side) selection.to = n;
    else selection = { side, from: n, to: n };
  }
  async function finish() {
    pointer = undefined;
    if (!selection) return;
    editing = true;
    await tick();
    field?.focus();
    field?.form?.scrollIntoView({ block: 'nearest' });
  }
  function cancel() {
    note = '';
    selection = undefined;
    pointer = undefined;
    editing = false;
  }
</script>

<svelte:window
  onkeydown={key}
  onpointermove={drag}
  onpointerup={(e) => {
    if (pointer === e.pointerId) {
      drag(e);
      void finish();
    }
  }}
  onpointercancel={(e) => {
    if (pointer === e.pointerId) {
      pointer = undefined;
      if (!editing) selection = undefined;
    }
  }}
/>

{#snippet gutter(line: ReviewLine, side: Side)}
  {@const n = line[side]}
  {#if readOnly}
    <span class="number">{n ?? ''}</span>
  {:else if n !== null}
    {@const selected = includesLine(side, n)}
    <button
      class="number"
      class:selected
      aria-pressed={!!selected}
      aria-label={'Comment on ' + (side === 'old' ? 'original' : 'updated') + ' line ' + n}
      title="Click or drag to comment"
      onpointerdown={(e) => {
        if (e.button === 0 && pointer === undefined) {
          e.preventDefault();
          begin(side, n, e.shiftKey);
          pointer = e.pointerId;
          viewport.setPointerCapture(e.pointerId);
        }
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
  {@const selected =
    !!line &&
    !!selection &&
    (!split || selection.side === side) &&
    includesLine(selection.side, line[selection.side])}
  <div
    class="cell"
    class:chosen={selected}
    data-old={!split || side === 'old' ? line?.old : undefined}
    data-new={!split || side === 'new' ? line?.new : undefined}
    class:added={line?.op === '+'}
    class:removed={line?.op === '-'}
    class:blank={!line}
  >
    {#if line}
      {#if !split || side === 'old'}{@render gutter(line, 'old')}{/if}
      {#if !split || side === 'new'}{@render gutter(line, 'new')}{/if}
      <span class="sign" aria-hidden="true">{line.op}</span>
      <span class="window">
        <span class="code copyable markdown whitespace-pre">
          {#each changedWords(line.text, other?.text) as part}<span class:marked={part.changed}>
              {@html highlightFragment(part.text, file)}
            </span>{/each}
        </span>
      </span>
    {/if}
  </div>
{/snippet}
{#if data.hunks.length > 1}
  <div
    class="flex shrink-0 flex-wrap items-center justify-between gap-1 border-b border-border-subtle px-3 py-1 text-caption text-content-secondary"
  >
    {#if readOnly}
      <span>Read only</span>
    {:else if pointer !== undefined}
      <span class="font-semibold text-accent-label tabular-nums">{rangeLabel}</span>
    {:else}
      <span class="hidden @min-[27rem]:block">Click or drag line numbers to comment</span>
    {/if}
    <div class="ms-auto flex items-center gap-1">
      <span class="tabular-nums" aria-live="polite">
        {active + 1} of {data.hunks.length}
        changes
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
  </div>
{:else if pointer !== undefined}
  <span
    class="pointer-events-none absolute end-2 bottom-1 rounded-6 bg-surface-page px-2 py-1 text-caption font-semibold text-accent-label tabular-nums"
  >
    {rangeLabel}
  </span>
{/if}
<div
  bind:this={viewport}
  class:select-none={pointer !== undefined}
  bind:clientHeight={height}
  bind:clientWidth={width}
  onscroll={scrolled}
  class="min-h-12 flex-1 overflow-auto overscroll-contain font-mono text-small"
  class:scrollbar-steady={split}
  role="region"
  aria-label="Changed lines"
  dir="ltr"
>
  <div
    style:block-size={data.rows.length * rowHeight + 'px'}
    class={split ? 'columns' : 'min-w-full w-max'}
    style:--widest={widest + 'ch'}
    style:--across={-across + 'px'}
  >
    <div
      class:pinned={split}
      style:inline-size={split ? width + 'px' : undefined}
      style:padding-block-start={range.start * rowHeight + 'px'}
    >
      {#each visible as row, i (range.start + i)}
        <div
          class="line"
          class:jump={!selection && jumped && range.start + i === data.hunks[active]}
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
{#if !readOnly && editing && selection}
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
    <div class="flex min-w-0 items-center gap-2 text-small">
      <span
        class="inline-flex shrink-0 items-center gap-1.5 rounded-8 bg-accent-surface px-2 py-1 text-caption font-semibold text-accent-label tabular-nums"
      >
        <Icon name="chat" size={15} />{rangeLabel}
      </span>
      <span class="truncate text-content-secondary" title={file}>{file.split('/').at(-1)}</span>
    </div>
    <textarea
      onkeydown={commentKey}
      bind:this={field}
      bind:value={note}
      rows="2"
      maxlength="4000"
      class="field w-full resize-none px-3 py-2"
      aria-label="Review comment"
      placeholder="What should change here?"></textarea>
    <div class="flex flex-wrap items-center gap-2">
      {#if pointer === undefined && note.trim() && !comment}<span
          class="text-small text-status-caution-label"
          role="status"
        >
          Select a shorter range without skipped lines.
        </span>{/if}
      <Button class="ms-auto" variant="quiet" onclick={cancel}>Cancel</Button>
      <Button type="submit" disabled={!comment} aria-keyshortcuts={platform.shortcut.aria('Enter')}>
        Add to chat
        <kbd class="font-sans text-caption font-medium opacity-80" aria-hidden="true">
          {platform.shortcut.label('Enter')}
        </kbd>
      </Button>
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
  /* As wide as the view, plus whatever the longest line needs beyond its column. */
  .columns {
    inline-size: calc(100% + max(0px, var(--widest) + 8.5ch + 2rem - 50%));
  }
  /* Column names above keep the same gap, so both line up with or without a scroll bar. */
  .scrollbar-steady {
    scrollbar-gutter: stable;
  }
  .pinned {
    position: sticky;
    inset-inline-start: 0;
  }
  .split .window {
    flex: 1;
    min-inline-size: 0;
    overflow: clip;
  }
  .split .code {
    display: inline-block;
    translate: var(--across);
  }
  .cell {
    --color-code-keyword: var(--color-accent-label);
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
  /* The second tint beneath changed words needs the strongest ink. */
  .marked :global(span) {
    color: var(--color-content-primary);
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
  .cell.chosen {
    background: color-mix(in srgb, var(--color-accent) 15%, transparent);
    box-shadow: inset 3px 0 var(--color-accent);
  }
  .number:is(button) {
    cursor: pointer;
  }
  .number:is(button):hover:not(.selected) {
    color: var(--color-accent-label);
    text-decoration: underline;
  }
  .number.selected {
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
    font-weight: 700;
  }
</style>
