<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { starters } from './starts.ts';

  let { suggest }: { suggest: (text: string) => void } = $props();
  const choices = ['Pancake breakfast', 'Game night', 'A sunset walk'];
  let vote = $state('');
</script>

<section
  aria-label="A sample family poll"
  class="card grid gap-4 bg-linear-to-br from-surface-card-hover to-surface-card p-5 shadow-1"
>
  <div class="flex items-center gap-2 text-small font-semibold text-accent-label">
    <Icon name="sparkle" size={16} /> Try a family poll
    <span class="ms-auto text-caption font-normal text-content-secondary" role="status">
      {vote ? 'Sample vote · Only here' : 'Example'}
    </span>
  </div>
  <fieldset class="min-w-0">
    <legend class="font-display text-title font-semibold text-balance">
      Which tradition should we start?
    </legend>
    <div class="mt-3 flex flex-wrap gap-2">
      {#each choices as choice}
        <button
          type="button"
          aria-pressed={vote === choice}
          onclick={() => (vote = vote === choice ? '' : choice)}
          class="pressable inline-flex items-center gap-2 rounded-10 border border-border-subtle bg-surface-card px-3 py-2 text-small font-medium hover:border-accent-line aria-pressed:border-accent-line aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
        >
          <span
            class="grid size-4 shrink-0 place-items-center rounded-full border {vote === choice
              ? 'border-accent-label bg-accent-label text-surface-card'
              : 'border-border-control'}"
          >
            {#if vote === choice}<Icon name="check" size={12} stroke={3} />{/if}
          </span>
          {choice}
        </button>
      {/each}
    </div>
  </fieldset>
  <div class="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-3">
    <Button variant="secondary" onclick={() => suggest(starters.make[0].text)}>
      Make my own <Icon name="arrow-right" size={15} />
    </Button>
    <span class="text-small text-content-secondary">Edit the question before sending.</span>
  </div>
</section>
