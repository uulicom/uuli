<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { renderMarkdown } from '#lib/ui/markdown.ts';
  import { streamingParts } from './streaming.ts';

  let { text }: { text: string } = $props();
  const parts = $derived(streamingParts(text));
</script>

<div data-streaming-answer data-find-text class="min-w-0 text-reading break-words">
  {#each parts as part}
    {#if 'prose' in part}
      <div class="markdown" aria-hidden="true">{@html renderMarkdown(part.prose)}</div>
    {:else}
      <div role="status" class="card my-3 flex min-w-0 items-center gap-3 p-3 text-body">
        <span
          class="bg-accent-surface text-accent-label relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-10"
        >
          <Icon name={part.file === 'File' ? 'file' : 'layers'} size={19} />
          <span class="shine" aria-hidden="true"></span>
        </span>
        <div class="min-w-0">
          <div class="truncate font-semibold">{part.title || part.file}</div>
          <div class="text-small text-content-secondary">
            {part.file === 'Drawing'
              ? 'Drawing…'
              : part.file === 'Web page'
                ? 'Building your page…'
                : 'Writing…'}
          </div>
        </div>
        <span class="ms-auto flex gap-1 pe-2" aria-hidden="true">
          {#each [0, 1, 2] as dot}
            <span
              class="think-dot bg-accent size-1.5 rounded-full"
              style:animation-delay="{dot * 160}ms"
            ></span>
          {/each}
        </span>
      </div>
    {/if}
  {/each}
</div>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .shine {
      position: absolute;
      inset: 0;
      background: linear-gradient(
        110deg,
        transparent 20%,
        var(--color-surface-card) 50%,
        transparent 80%
      );
      opacity: 0.6;
      animation: pass 2.4s ease-in-out infinite;
    }
    @keyframes pass {
      0% {
        transform: translateX(-120%);
      }
      70%,
      100% {
        transform: translateX(120%);
      }
    }
  }
</style>
