<script lang="ts">
  import type { Snippet } from 'svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { notingOf } from '#lib/keepers/filled.ts';
  import { clock } from '#lib/keepers/types.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { setWatch, watch } from './watch.svelte.ts';

  let { children }: { children: Snippet } = $props();

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * Noting your day, and "Take a breather": a pause during which nothing is read, and the gap is
   * never read later.
   */
  let open = $state(false);

  const v = $derived(watch.view);
  const mode = $derived(notingOf(v));
  const until = $derived(v?.pausedUntil ? clock(v.pausedUntil) : null);

  const CHOICES: [number | null, string][] = [
    [30, 'For 30 minutes'],
    [60, 'For an hour'],
    [180, 'For three hours'],
    [null, 'Until I turn you back on']
  ];

  async function pause(minutes: number | null) {
    open = false;
    if (await setWatch({ action: 'pause', minutes }))
      toast('Uuli is on a breather. Nothing is being read.');
  }

  async function back() {
    if (await setWatch({ action: 'resume' })) toast('Welcome back. Uuli is noting your day again.');
  }

  import { DropdownMenu } from 'bits-ui';
  const control =
    'shortcut pressable grid size-9 shrink-0 place-items-center rounded-10 text-content-secondary hover:bg-surface-card-hover hover:text-content-primary';
</script>

<a
  href="/home"
  class="pressable relative mt-1 mb-2 shrink-0 rounded-full dark:ring-1 dark:ring-border-control"
  aria-label="Uuli, home"
  title={platform.sample
    ? 'Garden club sample'
    : !v
      ? 'Uuli'
      : mode === 'on'
        ? 'Noting your day'
        : mode === 'paused'
          ? until
            ? 'On a breather until ' + until
            : 'On a breather'
          : 'Not noting your day'}
>
  <MarkCircle size={30} label="" />
  {#if v && !platform.sample}
    <span
      class="absolute -end-0.5 -bottom-0.5 grid size-3.5 place-items-center rounded-full border-2 border-surface-window {mode ===
      'on'
        ? 'bg-status-success'
        : mode === 'paused'
          ? 'bg-accent-label text-surface-page'
          : 'bg-content-muted text-surface-page'}"
      aria-hidden="true"
    >
      {#if mode === 'paused'}<Icon
          name="pause"
          size={10}
          stroke={3}
        />{:else if mode === 'off'}<span class="h-0.5 w-1.5 rounded-full bg-current"></span>{/if}
    </span>
  {/if}
</a>
{@render children()}
{#if v && !platform.sample}
  <span class="sr-only" role="status">
    {mode === 'on'
      ? 'Uuli is noting your day'
      : mode === 'paused'
        ? 'Uuli is on a breather'
        : 'Uuli is not noting your day'}
  </span>
  {#if mode === 'on'}
    <DropdownMenu.Root bind:open>
      <DropdownMenu.Trigger class={control} title="Take a breather" aria-label="Take a breather">
        <Icon name="pause" size={18} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="right"
          align="end"
          sideOffset={8}
          class="z-[70] w-60 rounded-12 border border-border-control bg-surface-card p-1.5 text-content-primary shadow-2"
        >
          <p class="text-content-secondary text-caption px-2.5 pt-2 pb-1.5">
            Uuli stops reading anything. What happens meanwhile is never read later.
          </p>
          {#each CHOICES as [m, label] (label)}
            <DropdownMenu.Item
              class="text-small data-highlighted:bg-surface-inset cursor-default rounded-8 px-2.5 py-2"
              onSelect={() => void pause(m)}
            >
              {label}
            </DropdownMenu.Item>
          {/each}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  {:else if mode === 'off' && v.daySource === 'none'}
    <a
      href="/settings#choices"
      class={control}
      aria-label="Choose sources for day notes"
      title="Choose sources for day notes"
    >
      <Icon name="play" size={18} />
    </a>
  {:else}
    <button
      type="button"
      class={control}
      aria-label={mode === 'paused' ? "I'm back" : 'Start noting your day'}
      title={mode === 'paused'
        ? until
          ? 'Paused until ' + until + ' · Resume now'
          : 'Resume noting your day'
        : platform.os === 'win32'
          ? 'Start noting the app in front, file changes, browsing and chat alerts according to your settings.'
          : 'Start noting messages, pages, files, the app in front and your calendar on this ' +
            w.computer}
      onclick={() => (mode === 'paused' ? back() : setWatch({ action: 'on' }))}
    >
      <Icon name="play" size={18} />
    </button>
  {/if}
{/if}
