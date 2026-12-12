<script lang="ts">
  import { onMount } from 'svelte';
  import Logo from '#lib/brand/Logo.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { ROAST_CAPTION, ROASTS, type RoastId } from './roast.ts';

  let { id, onhome }: { id: RoastId; onhome: () => void } = $props();
  let heading: HTMLElement;
  let busy = $state(false);
  let failed = $state(false);
  let mounted = false;
  onMount(() => {
    mounted = true;
    heading.focus();
    return () => {
      mounted = false;
    };
  });

  async function share() {
    if (busy) return;
    failed = false;
    busy = true;
    try {
      const response = await fetch('/api/reveal/roast', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id })
      });
      if (!response.ok) throw new Error();
      const { url } = await response.json();
      if (mounted) {
        const link = document.createElement('a');
        link.href = url;
        link.rel = 'noreferrer';
        link.click();
      }
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
</script>

<section class="roast">
  <div class="sheet">
    <article class="card p-8">
      <div class="mb-6 flex items-center justify-between gap-4">
        <h1 class="text-heading" bind:this={heading} tabindex="-1">My computer on me</h1>
        <Logo width={56} />
      </div>
      <blockquote class="copyable text-display font-display font-bold">“{ROASTS[id]}”</blockquote>
      <p class="copyable mt-6 text-small text-content-secondary">{ROAST_CAPTION}</p>
    </article>
    <div class="mt-5 flex flex-wrap items-center gap-2">
      <Button onclick={share} {busy}>Share on X</Button>
      <Button variant="quiet" onclick={onhome}>Go Home</Button>
    </div>
    {#if failed}<p role="alert" class="mt-2 text-small">
        Couldn’t open the X draft. Try sharing again.
      </p>{/if}
  </div>
</section>

<style>
  .roast {
    position: absolute;
    inset: 0;
    overflow-y: auto;
    display: grid;
    align-items: safe center;
    justify-items: center;
    padding-block: 2rem;
    padding-inline: 1.5rem;
    background: var(--color-surface-page);
  }
  .sheet {
    inline-size: min(100%, 35rem);
  }
  blockquote {
    text-wrap: pretty;
  }
</style>
