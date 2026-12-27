<script lang="ts">
  import type { Snippet } from 'svelte';
  import { readAgain } from './store.svelte.ts';
  import { send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { renderFilePreview } from '#lib/ui/markdown.ts';
  import type { WorkflowResult } from '#lib/server/workflows/results.ts';
  import type { WorkItem } from './work.svelte.ts';
  import MediaPreview from './MediaPreview.svelte';
  import FilePreview from './FilePreview.svelte';

  let {
    parent,
    line,
    file,
    child,
    actions,
    refresh
  }: {
    parent: string;
    line: string;
    file: WorkflowResult['files'][number];
    child: string;
    actions: Snippet;
    refresh: () => void;
  } = $props();

  const path = $derived(
    '/api/changes/' +
      encodeURIComponent(file.set) +
      '?' +
      new URLSearchParams({ parent, line, output: file.id })
  );
  type FileView = WorkItem & { canCopy: boolean; version: string };
  let item = $state<FileView>();
  let unavailable = $state(false);
  let message = $state('');
  let busy = $state(false);

  $effect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    item = undefined;
    unavailable = false;
    message = '';
    void send<FileView>(path, 'GET', undefined, undefined, signal)
      .then((next) => {
        if (!signal.aborted) item = next;
      })
      .catch(() => {
        if (!signal.aborted) unavailable = true;
      });
    return () => controller.abort();
  });

  async function save() {
    if (!item?.canCopy || busy) return;
    message = '';
    busy = true;
    try {
      const response = await fetch('/api/chats/' + encodeURIComponent(parent) + '/results', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-uuli-save': 'creation',
          accept: 'application/json'
        },
        body: JSON.stringify({
          action: 'copy',
          line,
          set: file.set,
          item: item.id,
          version: item.version
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        message = result?.message || 'Couldn’t save a copy. Check file access and try again.';
        return;
      }
      message = 'Saved ' + result.name + ' in Uuli Drafts.';
      if (!(await readAgain(parent).catch(() => false)))
        message += ' Reopen the chat to see your copy.';
    } catch {
      message = 'Couldn’t confirm the save. Check Uuli Drafts.';
    } finally {
      busy = false;
    }
  }

  async function open(action: 'open' | 'browser' | 'show') {
    if (!item || busy) return;
    message = '';
    busy = true;
    try {
      const result = await send<{ ok: boolean; message?: string }>(path, 'POST', {
        [action]: item.id,
        revision: item.media?.revision
      });
      if (!result.ok) message = result.message || 'Couldn’t open this file.';
    } catch {
      unavailable = true;
      item = undefined;
    } finally {
      busy = false;
    }
  }
</script>

{#if unavailable}
  <div class="action-detail grid gap-2 text-small">
    <p role="status">Uuli couldn’t verify this saved file. It may have changed or moved.</p>
    <div class="action-footer">
      <Button size="sm" variant="secondary" onclick={refresh}>Refresh files</Button>
      <a class="text-content-link hover:underline" href={'/chats/' + encodeURIComponent(child)}>
        View source chat
      </a>
      {@render actions()}
    </div>
  </div>
{:else if item}
  {#if item.media}
    <MediaPreview
      setId={file.set}
      itemId={item.id}
      name={file.name}
      media={item.media}
      compact
      result={{ parent, line }}
    />
  {:else if item.kind === 'create' && item.diff.length}
    <FilePreview {item} />
  {:else if item.diff.length}
    <details class="action-detail text-small">
      <summary class="cursor-pointer">View saved changes</summary>
      <div class="markdown copyable max-h-72 overflow-auto text-caption">
        {@html renderFilePreview('changes.diff', item.diff.map((l) => l.op + l.text).join('\n'))}
      </div>
    </details>
  {/if}
  <div class="action-footer">
    {#if item.browser}
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onclick={() => void open('browser')}
        title="Opens the saved file outside Uuli’s offline preview"
      >
        <Icon name="external" size={14} /> Open in browser
      </Button>
    {:else if item.opens === 'open'}
      <Button size="sm" variant="secondary" disabled={busy} onclick={() => void open('open')}>
        <Icon name="external" size={14} /> Open file
      </Button>
    {/if}
    {#if item.canCopy}
      <Button
        size="sm"
        variant="quiet"
        title="Save a separate file in Uuli Drafts"
        disabled={busy}
        onclick={save}
      >
        <Icon name="copy" size={14} /> Save a copy
      </Button>
    {/if}
    {#if item.opens}
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => void open('show')}>
        <Icon name="folder" size={14} /> Show in {platform.words.fileManager}
      </Button>
    {/if}
    {@render actions()}
  </div>
  {#if message}<p class="text-small" role="status">{message}</p>{/if}
{:else}
  <p class="text-small text-content-secondary" role="status">Checking saved file…</p>
{/if}
