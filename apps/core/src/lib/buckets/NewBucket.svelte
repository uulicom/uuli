<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { tick } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import BucketGlyph from './BucketGlyph.svelte';
  import { kindFor, KINDS } from './types.ts';

  /**
   * A bucket of your own, being made: a name, its kind (guessed from the name until you pick),
   * and a line about it. Enter makes it, Escape steps back. The header's "New bucket" opens it
   * as the grid's first card. With no buckets at all it rests as an open place with a plus
   * (`tile`), the screen's empty state.
   */
  let {
    open = $bindable(false),
    tile = false,
    oncreate,
    onclose = undefined
  }: {
    open?: boolean;
    /** At rest, show the open place to press. */
    tile?: boolean;
    /** Stepped back without making one. */
    onclose?: () => void;
    /** True when it was made. */
    oncreate: (name: string, kind: string, about: string) => Promise<boolean>;
  } = $props();

  let root = $state<HTMLElement | null>(null);
  let name = $state('');
  let about = $state('');
  let picked = $state<string | null>(null);
  let wrong = $state('');
  let saving = $state(false);
  const kind = $derived(picked ?? kindFor(name));

  async function close() {
    open = false;
    name = about = wrong = '';
    picked = null;
    await tick();
    if (tile) root?.querySelector<HTMLElement>('button')?.focus();
    else onclose?.();
  }
  async function create(e: Event) {
    e.preventDefault();
    if (!name.trim()) return void (wrong = 'A bucket needs a name.');
    saving = true;
    const ok = await oncreate(name.trim(), kind, about.trim());
    saving = false;
    if (!ok) return;
    open = false;
    name = about = wrong = '';
    picked = null;
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    void close();
  };
  const focusNow = (node: HTMLInputElement) => {
    node.focus();
    node.scrollIntoView({ block: 'nearest' });
  };
</script>

<div bind:this={root} class="h-full min-w-0">
  {#if open}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <form
      class="bg-surface-card border-accent-line rounded-14 flex h-full min-w-0 flex-col gap-3.5 border p-4"
      aria-label="New bucket"
      onsubmit={create}
      onkeydown={keys}
    >
      <div class="flex items-start gap-3">
        <BucketGlyph {kind} />
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <input
            class="field text-heading h-8.5 w-full px-2.5 font-semibold"
            aria-label="Name"
            aria-invalid={wrong ? true : undefined}
            placeholder="Friends"
            maxlength="60"
            autocomplete="off"
            bind:value={name}
            oninput={() => (wrong = '')}
            {@attach fromAction(focusNow)}
          />
          <input
            class="field text-body h-8.5 w-full px-2.5"
            aria-label="A line about it"
            placeholder="What it is, in a line. You can leave this."
            maxlength="200"
            autocomplete="off"
            bind:value={about}
          />
          {#if wrong}
            <p class="text-status-danger-label text-caption" role="alert">{wrong}</p>
          {/if}
        </div>
      </div>
      <div class="flex flex-wrap gap-1.5" role="group" aria-label="What kind of bucket it is">
        {#each Object.entries(KINDS) as [k, v] (k)}
          <Chip pressed={k === kind} onclick={() => (picked = k)}>
            <BucketGlyph kind={k} size={16} />{v.label}
          </Chip>
        {/each}
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Button size="sm" type="submit" busy={saving}>Make bucket</Button>
        <Button size="sm" variant="quiet" onclick={close}>Cancel</Button>
        <p class="text-content-muted text-caption min-w-0 flex-1 basis-40">
          Then put people, projects and a calendar in it.
        </p>
      </div>
    </form>
  {:else if tile}
    <button
      type="button"
      class="new pressable rounded-14 flex h-full min-h-28 w-full items-center gap-3 border border-dashed p-4 text-start"
      onclick={() => (open = true)}
    >
      <span class="plus rounded-12 grid size-10 shrink-0 place-items-center border border-dashed">
        <Icon name="plus" size={18} />
      </span>
      <span class="min-w-0">
        <span class="text-heading font-display block font-semibold">New bucket</span>
        <span class="text-content-muted text-small mt-0.5 block">
          Friends, a club, a trip. Any part of your life Uuli did not find.
        </span>
      </span>
    </button>
  {/if}
</div>

<style>
  .new {
    border-color: var(--color-border-subtle);
    color: var(--color-content-secondary);
    transition:
      border-color var(--motion-fast) var(--ease-out-soft),
      background-color var(--motion-fast) var(--ease-out-soft),
      color var(--motion-fast) var(--ease-out-soft);
  }
  .new:hover {
    border-color: var(--color-border-strong);
    background: var(--color-surface-card);
    color: var(--color-content-primary);
  }
  .plus {
    border-color: var(--color-border-control);
    color: var(--color-content-muted);
  }
</style>
