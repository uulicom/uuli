<script lang="ts">
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import { staticPage } from './static-page.ts';
  import PreviewFrame from './PreviewFrame.svelte';
  import PreviewSizes from './PreviewSizes.svelte';
  import PreviewMedia from './PreviewMedia.svelte';

  let {
    file,
    web,
    video,
    playback
  }: { file: File; web: boolean; video: boolean; playback: { time: number } } = $props();
  let url = $state(''),
    html = $state(''),
    failed = $state(false);
  let width = $state(1280),
    actual = $state(false),
    scale = $state(1);
  let revision = $state(0);
  // Keep file handles in the window only. Never submit a local preview as an attachment.
  $effect(() => {
    revision;
    failed = false;
    html = '';
    if (web) {
      let cancelled = false;
      void file
        .text()
        .then((text) => {
          if (!cancelled) html = staticPage(text);
        })
        .catch(() => {
          if (!cancelled) failed = true;
        });
      return () => {
        cancelled = true;
      };
    }
    const object = URL.createObjectURL(file);
    url = object;
    return () => URL.revokeObjectURL(object);
  });
</script>

{#if failed}
  <div class="m-auto flex flex-col items-center gap-3 text-small text-content-secondary">
    Preview unavailable.
    <Button variant="secondary" size="sm" onclick={() => revision++}>Try again</Button>
  </div>
{:else if web}
  <div class="flex shrink-0 items-center gap-1 border-b border-border-subtle px-2 py-1">
    <button
      class="pressable grid size-8 shrink-0 place-items-center rounded-8 hover:bg-surface-card-hover"
      title="Reload preview"
      aria-label="Reload preview"
      onclick={() => revision++}
    >
      <Icon name="refresh" size={16} />
    </button>
    <span class="truncate text-caption text-content-secondary me-auto">
      Static preview · Scripts off
    </span>
    <PreviewSizes bind:width bind:actual {scale} />
  </div>
  <PreviewFrame {width} {actual} bind:scale name={file.name} {html} />
{:else if url}
  <PreviewMedia {url} {video} {playback} name={file.name} onerror={() => (failed = true)} />
{/if}
