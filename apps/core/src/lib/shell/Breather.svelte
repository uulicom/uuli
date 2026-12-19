<script lang="ts">
  import type { Snippet } from 'svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { fade, fly } from 'svelte/transition';
  import { notingOf } from '#lib/keepers/filled.ts';
  import { filledOnHome } from '#lib/keepers/home-page.svelte.ts';
  import { clock } from '#lib/keepers/types.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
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
  let menu = $state<HTMLElement | undefined>();

  const v = $derived(watch.view);
  const mode = $derived(notingOf(v));
  /** I'm back and Start are filled, except on Home, whose one filled button `filledOnHome` picks. */
  const backFilled = $derived(filledOnHome('back') ?? true);
  const startFilled = $derived(filledOnHome('start') ?? true);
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

  $effect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (menu && !menu.contains(e.target as Node)) open = false;
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (open = false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', esc);
    };
  });
</script>

<div class="relative @container flex items-center gap-1">
  <a
    href="/home"
    class="pressable relative shrink-0 rounded-full dark:ring-1 dark:ring-border-control"
    aria-label="Uuli, home"
    title={!v
      ? 'Uuli'
      : mode === 'on'
        ? 'Noting your day'
        : mode === 'paused'
          ? until
            ? 'On a breather until ' + until
            : 'On a breather'
          : 'Not noting your day'}
  >
    <MarkCircle size={36} label="" />
    {#if v}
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
  {#if v}
    <span class="sr-only" role="status">
      {mode === 'on'
        ? 'Uuli is noting your day'
        : mode === 'paused'
          ? 'Uuli is on a breather'
          : 'Uuli is not noting your day'}
    </span>
    <div class="min-w-0 flex-1" bind:this={menu}>
      {#if mode === 'on'}
        <button
          type="button"
          class="row pressable group flex w-full flex-col gap-0.5 px-1 py-1 text-start"
          aria-expanded={open}
          aria-haspopup="menu"
          title="Take a breather"
          onclick={() => (open = !open)}
        >
          <span class="text-small font-medium">
            <span class="@min-[13.5rem]:hidden">Noting</span>
            <span class="hidden @min-[13.5rem]:inline">Noting your day</span>
          </span>
          <span
            class="text-caption text-content-secondary group-hover:text-content-primary flex items-center gap-1"
          >
            <Icon name="pause" size={12} stroke={2.3} />Breather
          </span>
        </button>
      {:else}
        <div class="flex flex-col items-start gap-0.5 ps-1">
          {#if mode === 'paused'}
            <span
              class="text-caption text-accent-label font-medium"
              title={until ? 'On a breather until ' + until : 'Nothing is read'}
            >
              <span class={until ? '@min-[13.5rem]:hidden' : ''}>Paused</span>
              {#if until}<span class="hidden @min-[13.5rem]:inline">Paused · {until}</span>{/if}
            </span>
            <Button
              size="sm"
              variant={backFilled ? 'primary' : 'secondary'}
              class="px-2!"
              onclick={back}
            >
              I'm back
            </Button>
          {:else}
            <span class="text-caption text-content-secondary font-medium">Not noting</span>
            <Button
              size="sm"
              variant={startFilled ? 'primary' : 'secondary'}
              class="px-2!"
              title="Uuli notes messages, pages, files, the app in front and your calendar as they happen, on this {w.computer}. You can take a breather any time."
              onclick={() => setWatch({ action: 'on' })}
            >
              Start
            </Button>
          {/if}
        </div>
      {/if}
      {#if open && mode === 'on'}
        <div
          role="menu"
          aria-label="Take a breather"
          class="bg-surface-inset border-border-control shadow-3 absolute start-0 bottom-full z-50 mb-1.5 flex w-full flex-col rounded-12 border p-1"
          in:fly={{ y: 8, duration: ms(160) }}
          out:fade={{ duration: ms(100) }}
        >
          <p class="text-content-secondary text-caption px-2.5 pt-2 pb-1.5">
            Uuli stops reading anything. What happens meanwhile is never read later.
          </p>
          {#each CHOICES as [m, label] (label)}
            <button
              type="button"
              role="menuitem"
              class="text-small hover:bg-surface-card-hover pressable rounded-8 px-2.5 py-1.5 text-start"
              onclick={() => pause(m)}
            >
              {label}
            </button>
          {/each}
          <div class="border-border-subtle my-1 border-t"></div>
          <button
            type="button"
            role="menuitem"
            class="text-small text-content-muted hover:bg-surface-card-hover hover:text-content-primary rounded-8 px-2.5 py-1.5 text-start"
            onclick={() => {
              open = false;
              void setWatch({ action: 'off' });
            }}
          >
            Stop noting my day
          </button>
        </div>
      {/if}
    </div>
  {/if}
  {@render children()}
</div>
