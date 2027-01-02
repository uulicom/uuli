<script lang="ts">
  import { getContext } from 'svelte';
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
    type FileOrder
  } from './diff-review.ts';
  import { filePane, minFiles } from './workbench.ts';
  import type { Details } from './workflow-activity.ts';

  let {
    task,
    details,
    docked = false
  }: { task: string; details: Details; docked?: boolean } = $props();
  const insert = getContext<((text: string) => void) | undefined>(insertDiffComment);
  const files = $derived(details.receipt?.changedFiles ?? []);
  let query = $state('');
  let order = $state<FileOrder>('path');
  let list = $state<HTMLDivElement>();
  const ordered = $derived(sortedFiles(files, order));
  const matched = $derived(
    ordered.filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase()))
  );
  let selection = $state.raw<{ path: string; patch: Promise<string> }>();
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
  function toggle(path: string) {
    if (editing) return;
    if (selection?.path === path) {
      selection = undefined;
      listOpen = undefined;
      return;
    }
    const url =
      '/api/agents?details=' + encodeURIComponent(task) + '&path=' + encodeURIComponent(path);
    selection = { path, patch: get<{ patch: string }>(url).then((r) => r.patch) };
    listOpen = undefined;
  }
</script>

{#if files.length}
  <div
    bind:clientWidth={width}
    class={['flex min-h-0 min-w-0 flex-1 flex-col bg-surface-page', { standalone: !docked }]}
  >
    <header
      class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle px-2 py-1.5"
    >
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
    <div class="relative flex min-h-0 min-w-0 flex-1">
      {#if showFiles}
        <div
          class="relative flex min-w-0 shrink-0 flex-col gap-2 border-e border-border-subtle p-3"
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
          <div bind:this={list} class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {#each matched as file (file.path)}
              <button
                type="button"
                aria-expanded={selection?.path === file.path}
                title={file.path}
                disabled={editing}
                onclick={() => toggle(file.path)}
                class="pressable flex w-full items-center gap-2 rounded-8 px-2 py-2 text-start hover:bg-surface-card-hover aria-expanded:bg-accent-surface"
              >
                <Icon name="file" size={15} class="shrink-0 text-content-secondary" />
                <span class="min-w-0 flex-1 truncate text-small" dir="auto">{file.path}</span>
                {#if file.added != null}<span class="text-caption text-code-added tabular-nums">
                    +{file.added}
                  </span>{/if}
                {#if file.removed != null}<span class="text-caption text-code-removed tabular-nums">
                    −{file.removed}
                  </span>{/if}
              </button>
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
      {/if}
      {#if selection}
        <div
          hidden={narrow && showFiles}
          bind:clientWidth={contentWidth}
          class="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-surface-card"
        >
          {#await selection.patch}
            <p role="status" class="p-3 text-content-secondary">Loading diff…</p>
          {:then patch}
            {const detail = $derived(patchLines(patch))}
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
          {:catch}
            <p role="status" class="p-3 text-content-secondary">
              No tracked diff available. Check the worker chat.
            </p>
          {/await}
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
</style>
