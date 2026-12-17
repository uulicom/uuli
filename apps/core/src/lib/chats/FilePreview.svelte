<script lang="ts">
  import Segmented from '#lib/ui/Segmented.svelte';
  import { renderFilePreview } from '#lib/ui/markdown.ts';
  import type { WorkItem } from './work.svelte.ts';

  let { item }: { item: WorkItem } = $props();
  let mode = $state<'preview' | 'raw'>('preview');
  // Keep the server's truncation notice outside both views of the file.
  const lines = $derived(item.diff.filter((line) => line.op !== '…'));
  const text = $derived(lines.map((line) => line.text).join('\n'));
  const preview = $derived(renderFilePreview(item.path ?? item.shown, text));
</script>

<div class="bg-surface-page border-border-subtle min-w-0 rounded-10 border">
  <div class="border-border-subtle flex flex-wrap items-center justify-end gap-2 border-b p-2">
    {#if lines.length < item.diff.length}
      <span class="text-caption text-content-secondary me-auto">
        Showing the first {lines.length} of {item.added} lines
      </span>
    {/if}
    <Segmented
      label="File view"
      bind:value={mode}
      options={[
        { id: 'preview', label: 'Preview' },
        { id: 'raw', label: 'Raw' }
      ]}
    />
  </div>
  {#if mode === 'preview'}
    <div class="markdown copyable text-body max-h-96 overflow-auto p-3 wrap-anywhere">
      {@html preview}
    </div>
  {:else}
    <pre class="copyable text-small max-h-96 overflow-auto p-3 font-mono whitespace-pre"><code
        >{text}</code
      ></pre>
  {/if}
</div>
