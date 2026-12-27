<script lang="ts">
  import type { Artifact } from '@uuli/remote-protocol';
  import { get } from '#lib/api.ts';
  import MediaPreview from './MediaPreview.svelte';
  import type { Creation } from './creations.ts';
  import type { WorkSet } from './work.svelte.ts';

  let {
    endpoint,
    live,
    version,
    source,
    name,
    file,
    revision,
    stored
  }: {
    endpoint: string;
    live?: Artifact;
    stored?: string;
    version?: Creation;
    source?: string;
    name: string;
    file: string;
    revision: string;
  } = $props();
  async function read(v: Creation) {
    if (!v.set || /\.(md|txt|csv)$/.test(v.file))
      return (await get<{ source: string }>(endpoint + '?source=' + v.id)).source;
    const set = await get<WorkSet>('/api/changes/' + encodeURIComponent(v.set));
    const item = set.items.find((i) => i.id === v.item);
    if (set.expired || !item || item.state !== 'applied') throw Error();
    return item.source;
  }
  const requested = $derived(
    stored
      ? get<{ source: string }>(endpoint + '?source=' + stored).then((v) => v.source)
      : version && !version.media && !source
        ? read(version)
        : source
  );
</script>

{#if version?.media && version.set && version.item}
  <MediaPreview compact setId={version.set} itemId={version.item} {name} media={version.media} />
{:else}
  {#await requested}
    <span class="text-caption text-content-secondary" role="status">Loading version…</span>
  {:then text}
    {#if text && (file === 'index.html' || file === 'draft.svg')}
      <MediaPreview
        compact
        setId=""
        itemId=""
        {name}
        media={{ type: file === 'index.html' ? 'html' : 'image', revision }}
        {live}
        documentSource={file === 'index.html' ? text : undefined}
        drawing={file === 'draft.svg' ? text : undefined}
      />
      <details class="text-small text-content-secondary mt-1">
        <summary class="cursor-pointer py-1 hover:text-accent-label">
          {file === 'index.html' ? 'View HTML' : 'SVG source'}
        </summary>
        <pre class="max-h-80 overflow-auto"><code>{text}</code></pre>
      </details>
    {:else if text}
      <pre class="copyable text-small max-h-80 overflow-auto whitespace-pre-wrap">{text}</pre>
    {:else}
      <div class="text-caption text-content-secondary">Save a copy to inspect this version.</div>
    {/if}
  {:catch}
    <span class="text-small text-status-caution-label" role="alert">
      This preview is unavailable. Reopen the draft to try again.
    </span>
  {/await}
{/if}
