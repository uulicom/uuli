<script lang="ts">
  import { getContext, tick, untrack } from 'svelte';
  import { innerWidth } from 'svelte/reactivity/window';
  import { get } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import InlineResize from '#lib/ui/InlineResize.svelte';
  import DiffCanvas from './DiffCanvas.svelte';
  import DiffViewControls from './DiffViewControls.svelte';
  import {
    patchLines,
    insertDiffComment,
    sortedFiles,
    fileOrders,
    fileRows,
    type FileOrder
  } from './diff-review.ts';
  import { filePane, minFiles } from './workbench.ts';
  import type { Details } from './workflow-activity.ts';

  let {
    task,
    details,
    docked = false,
    version = '',
    focus,
    sides,
    patch: load
  }: {
    task: string;
    details: Details;
    docked?: boolean;
    /** Changes when the team posts an update, even if the same files are listed. */
    version?: string;
    /** Open this file, and read it again when its version changes. */
    focus?: { path: string; version: string };
    /** Name both columns while comparing the focused file. */
    sides?: [string, string];
    patch?: (path: string) => Promise<string>;
  } = $props();
  const insert = getContext<((text: string) => void) | undefined>(insertDiffComment);
  const files = $derived(details.receipt?.changedFiles ?? []);
  let query = $state('');
  let order = $state<FileOrder>('path');
  let list = $state<HTMLDivElement>();
  const ordered = $derived(sortedFiles(files, order));
  const matched = $derived(
    ordered.filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase()))
  );
  let closed = $state.raw<string[]>([]);
  const searching = $derived(!!query.trim());
  const rows = $derived(fileRows(matched, order, closed, searching));
  /** What the open diff was read from. Polling lists the same files again and again. */
  const revision = $derived(
    JSON.stringify([version, files.map((f) => [f.path, f.added, f.removed])])
  );
  type Selection = { path: string; from: string; patch?: string; failed?: boolean };
  let selection = $state.raw<Selection>();
  let reading = 0;
  let back = $state<HTMLButtonElement>();
  // The list can resize behind a diff, which pulls it up when it was at its end.
  let place: number | undefined;
  // Only a person's own move slides. Resizing and opening the panel do not.
  let sliding = $state(false);
  let width = $state(0),
    contentWidth = $state(0),
    preferred = $state<number>();
  let editing = $state(false);
  let listOpen = $state<boolean>();
  const narrow = $derived(width < 680);
  const pane = $derived(filePane(preferred, width, innerWidth.current ?? width));
  const showFiles = $derived(!selection || (listOpen ?? !narrow));
  // Follow the available code area until the user makes a choice.
  let mode = $derived<'split' | 'unified'>(contentWidth >= 680 ? 'split' : 'unified');
  let chosen = $state<'split' | 'unified'>();
  const canComment = $derived(docked && !!insert);
  $effect(() => {
    if (!narrow) sliding = false;
  });
  async function choose(path: string) {
    if (editing) return;
    if (narrow) {
      sliding = true;
      place = list?.scrollTop;
      // Going back into the same diff keeps its place, unless it failed or the files changed.
      if (selection?.path === path && selection.from === revision && !selection.failed)
        listOpen = undefined;
      else open(path);
      await tick();
      back?.focus({ preventScroll: true });
      return;
    }
    if (selection?.path === path) {
      selection = undefined;
      listOpen = undefined;
      return;
    }
    open(path);
  }
  async function showList() {
    if (editing) return;
    sliding = true;
    listOpen = true;
    await tick();
    if (!list) return;
    if (place !== undefined) list.scrollTop = place;
    place = undefined;
    const path = selection?.path ?? '';
    const shown = [...list.querySelectorAll<HTMLButtonElement>('button[data-path]')];
    // A file in a closed folder gives focus to that folder. One filtered out gives it to the list.
    const row =
      shown.find((b) => b.dataset.path === path) ??
      shown.findLast((b) => b.dataset.path?.endsWith('/') && path.startsWith(b.dataset.path));
    const target = row && !row.disabled ? row : list;
    target.focus({ preventScroll: true });
    if (!row) return;
    const box = list.getBoundingClientRect(),
      at = row.getBoundingClientRect();
    if (at.bottom <= box.top || at.top >= box.bottom)
      list.scrollTop += at.top - box.top - (box.height - at.height) / 2;
  }
  function fold(path: string) {
    closed = closed.includes(path) ? closed.filter((p) => p !== path) : [...closed, path];
  }
  async function read(path: string) {
    const from = revision;
    const turn = ++reading;
    const url =
      '/api/agents?details=' + encodeURIComponent(task) + '&path=' + encodeURIComponent(path);
    let next: Selection;
    try {
      const patch = await (load ? load(path) : get<{ patch: string }>(url).then((r) => r.patch));
      next = { path, from, patch };
    } catch {
      // Keep showing the last diff that loaded. Going back into the file tries again.
      const last = selection?.path === path ? selection.patch : undefined;
      next = { path, from, patch: last, failed: true };
    }
    if (turn === reading && selection?.path === path) selection = next;
  }
  function open(path: string) {
    selection = { path, from: revision };
    listOpen = undefined;
    void read(path);
  }
  // A team update reads the open file again in place. The folders, scroll position
  // and search stay as they are, and a comment being written waits until it is done.
  $effect(() => {
    if (!revision || editing) return;
    untrack(() => {
      if (selection && selection.from !== revision) {
        selection = { ...selection, from: revision };
        void read(selection.path);
      }
    });
  });
  let opened = '';
  $effect(() => {
    const next = focus && files.some((f) => f.path === focus.path) ? focus : undefined;
    const key = next ? next.path + ':' + next.version : '';
    if (key === opened) return;
    opened = key;
    untrack(() => {
      if (!next || editing) return;
      // A newer version of the open file must not pull someone out of the list.
      const keep = selection?.path === next.path ? listOpen : undefined;
      open(next.path);
      listOpen = keep;
      closed = closed.filter((folder) => !next.path.startsWith(folder));
    });
  });
</script>

{#if files.length}
  <div
    bind:clientWidth={width}
    class="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-page"
    class:standalone={!docked}
  >
    <header
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle px-2 py-1.5"
    >
      {#if !narrow}
        <Button
          size="sm"
          variant="quiet"
          aria-label="Files"
          aria-expanded={showFiles}
          disabled={!selection || editing}
          title={showFiles ? 'Hide files' : 'Show files'}
          onclick={() => (listOpen = !showFiles)}
        >
          <Icon name="list" size={18} />
        </Button>
      {:else if showFiles}
        <span class="flex h-7 items-center ps-2.5"><Icon name="list" size={18} /></span>
      {:else}
        <button
          bind:this={back}
          type="button"
          disabled={editing}
          onclick={showList}
          class="pressable flex h-7 shrink-0 items-center gap-1 rounded-8 px-2 font-medium text-accent-label hover:bg-accent-surface disabled:opacity-45"
        >
          <Icon name="arrow-right" size={16} class="rotate-180 rtl:rotate-0" />
          Back to files
        </button>
      {/if}
      <h3 class="font-semibold tabular-nums">
        {files.length} changed {files.length === 1 ? 'file' : 'files'}
      </h3>
      {#if files.length > 1 && showFiles}
        <Dropdown
          label="Sort files by"
          size="sm"
          class="w-auto"
          options={fileOrders}
          value={order}
          onchange={(next) => {
            order = next;
            if (list) list.scrollTop = 0;
          }}
        />
      {/if}
      <span class="ms-auto flex gap-2 text-caption tabular-nums">
        <span class="text-code-added">+{files.reduce((n, f) => n + (f.added ?? 0), 0)}</span>
        <span class="text-code-removed">−{files.reduce((n, f) => n + (f.removed ?? 0), 0)}</span>
      </span>
    </header>
    <div class="relative flex min-h-0 min-w-0 flex-1" class:overflow-clip={narrow}>
      <!-- The list stays in the page while a diff covers it, so it keeps its place. -->
      <div
        hidden={!narrow && !showFiles}
        inert={!showFiles}
        class="relative flex min-w-0 shrink-0 flex-col gap-2 border-border-subtle p-3"
        class:border-e={!narrow}
        class:sliding
        class:before={narrow && !showFiles}
        style:inline-size={!selection || narrow ? '100%' : pane.size + 'px'}
      >
        {#if files.length > 1}
          <input
            class="field h-8 w-full px-3 text-small"
            type="search"
            aria-label="Filter files"
            placeholder="Filter files…"
            bind:value={query}
          />
        {/if}
        <div
          bind:this={list}
          tabindex="-1"
          class="min-h-0 flex-1 overflow-y-auto overscroll-contain focus:outline-none"
        >
          {#each rows as row (row.path)}
            {@const indent = 0.5 + Math.min(row.depth, 6) * 0.875 + 'rem'}
            {#if row.kind === 'folder'}
              <button
                type="button"
                data-path={row.path}
                aria-expanded={row.open}
                title={row.path.slice(0, -1)}
                disabled={searching}
                onclick={() => fold(row.path)}
                style:padding-inline-start={indent}
                class="pressable flex w-full items-center gap-2 rounded-8 py-2 pe-2 text-start font-medium enabled:hover:bg-surface-card-hover"
              >
                <Icon
                  name={row.open ? 'chevron-down' : 'chevron-right'}
                  size={14}
                  class="shrink-0 {row.open ? '' : 'rtl:rotate-180'}"
                />
                <Icon name="folder" size={16} class="shrink-0 text-accent-label" />
                <span class="min-w-0 truncate text-small" dir="auto">{row.label}</span>
                <span class="text-caption text-content-secondary tabular-nums">{row.count}</span>
              </button>
            {:else}
              {@const file = row.file}
              <button
                type="button"
                data-path={row.path}
                aria-current={selection?.path === row.path ? 'true' : undefined}
                title={row.path}
                disabled={editing}
                onclick={() => choose(row.path)}
                style:padding-inline-start={indent}
                class="pressable flex w-full items-center gap-2 rounded-8 py-2 pe-2 text-start hover:bg-surface-card-hover aria-[current=true]:bg-accent-surface aria-[current=true]:font-semibold aria-[current=true]:text-accent-label"
              >
                <Icon name="file" size={15} class="shrink-0 text-content-secondary" />
                <span class="min-w-0 flex-1 truncate text-small" dir="auto">{row.label}</span>
                {#if file.added != null}<span class="text-caption text-code-added tabular-nums">
                    +{file.added}
                  </span>{/if}
                {#if file.removed != null}<span class="text-caption text-code-removed tabular-nums">
                    −{file.removed}
                  </span>{/if}
                {#if narrow}<Icon
                    name="chevron-right"
                    size={14}
                    class="shrink-0 text-content-secondary rtl:rotate-180"
                  />{/if}
              </button>
            {/if}
          {:else}
            <p class="p-2 text-content-secondary">No matches in these files.</p>
          {/each}
        </div>
        {#if !narrow && selection}
          <InlineResize
            label="Resize files"
            minimum={minFiles}
            limit={pane.limit}
            width={pane.size}
            resize={(next) => (preferred = next)}
          />
        {/if}
      </div>
      {#if selection || narrow}
        <div
          inert={narrow && showFiles}
          bind:clientWidth={contentWidth}
          class="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-surface-card"
          class:over={narrow}
          class:sliding
          class:after={narrow && showFiles}
        >
          {#if selection}
            {#if selection.patch !== undefined}
              {@const patch = selection.patch}
              {@const detail = patchLines(patch)}
              <div
                class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle px-2.5 py-1.5"
              >
                <span title={selection.path} class="copyable min-w-0 flex-1 truncate font-medium">
                  {selection.path}
                </span>
                {#if detail.lines.length}
                  <DiffViewControls
                    bind:mode={() => chosen ?? mode, (value) => (chosen = value)}
                    comment={canComment}
                  />
                {/if}
              </div>
              {#if sides && detail.lines.length && selection.path === focus?.path && (chosen ?? mode) === 'split'}
                <div
                  class="grid shrink-0 grid-cols-2 overflow-hidden [scrollbar-gutter:stable] border-b border-border-subtle bg-surface-window font-semibold"
                >
                  {#each sides as side, i}
                    <div
                      class="min-w-0 truncate px-4 py-2 {i ? 'border-s border-border-subtle' : ''}"
                      title={side}
                    >
                      {side}
                    </div>
                  {/each}
                </div>
              {/if}
              {#if selection.failed}<p
                  role="status"
                  class="px-4 py-2 text-caption text-status-caution-label"
                >
                  Couldn’t load the latest changes. This is the previous diff.
                </p>{/if}
              {#if detail.truncated}<p class="px-4 py-2 text-caption text-status-caution-label">
                  Only part of this file is shown.
                </p>{/if}
              {#if detail.binary}
                <p class="p-3 text-content-secondary">Binary file. No text preview.</p>
              {:else if detail.lines.length}
                <DiffCanvas
                  file={selection.path}
                  lines={detail.lines}
                  split={(chosen ?? mode) === 'split'}
                  readOnly={!canComment}
                  bind:editing
                  oninsert={(text) => insert?.(text)}
                />
              {:else if patch}
                <pre class="copyable overflow-auto p-3 text-caption">{patch}</pre>
              {:else}
                <p class="p-3 text-content-secondary">No tracked changes in this file.</p>
              {/if}
            {:else if selection.failed}
              <p role="status" class="p-3 text-content-secondary">
                No tracked diff available. Check the worker chat.
              </p>
            {:else}
              <p role="status" class="p-3 text-content-secondary">Loading diff…</p>
            {/if}
          {/if}
        </div>
      {/if}
    </div>
  </div>
{:else}
  <p role="status" class="p-3 text-small text-content-secondary">
    No file changes reported for this step.
  </p>
{/if}

<style>
  .standalone {
    block-size: min(60vh, 36rem);
    flex: none;
  }
  /* In a narrow panel the diff sits over the list, and the two slide past each other. */
  .over {
    position: absolute;
    inset: 0;
  }
  .before {
    translate: -100%;
    visibility: hidden;
  }
  .after {
    translate: 100%;
    visibility: hidden;
  }
  .before:dir(rtl) {
    translate: 100%;
  }
  .after:dir(rtl) {
    translate: -100%;
  }
  /* The motion token is zero when someone asks for less motion. */
  .sliding {
    transition: translate var(--motion-base) var(--ease-out-soft);
  }
  .sliding:is(.before, .after) {
    transition:
      translate var(--motion-base) var(--ease-out-soft),
      visibility 0s linear var(--motion-base);
  }
</style>
