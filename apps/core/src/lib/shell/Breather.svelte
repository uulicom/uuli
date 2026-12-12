<script lang="ts">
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

<div class="relative {v ? '' : 'invisible'}" bind:this={menu}>
  <!-- Said once for a screen reader whenever the state changes; the visible words are below. -->
  <span class="sr-only" role="status">
    {mode === 'on'
      ? 'Uuli is noting your day'
      : mode === 'paused'
        ? 'Uuli is on a breather'
        : 'Uuli is not noting your day'}
  </span>
  {#if mode === 'on'}
    <button
      type="button"
      class="row pressable text-small group flex h-9 w-full items-center gap-2.5 px-2.5 text-start"
      in:fade={{ duration: ms(220) }}
      aria-haspopup="menu"
      aria-expanded={open}
      title="Take a breather: Uuli stops reading until you are back"
      onclick={() => (open = !open)}
    >
      <span class="relative flex size-2 shrink-0" aria-hidden="true">
        <span
          class="bg-status-success absolute inline-flex size-full animate-ping rounded-full opacity-40 motion-reduce:hidden"
        ></span>
        <span class="bg-status-success relative inline-flex size-2 rounded-full"></span>
      </span>
      <span class="text-content-secondary min-w-0 flex-1 truncate">Noting your day</span>
      <span
        class="text-content-muted group-hover:text-content-primary flex items-center gap-1 font-medium"
      >
        <Icon name="pause" size={14} />
        <span class="max-lg:sr-only">Breather</span>
      </span>
    </button>
  {:else if mode === 'paused'}
    <div
      class="bg-accent-surface flex items-center gap-2 rounded-10 py-1.5 ps-2.5 pe-1.5"
      in:fade={{ duration: ms(220) }}
    >
      <span class="relative flex shrink-0">
        <span
          class="ring-out border-accent absolute inset-0 rounded-full border"
          style:--ring-reach="3.2"
          aria-hidden="true"
        ></span>
        <Icon name="pause" size={14} class="text-accent-label" />
      </span>
      <span class="text-small min-w-0 flex-1 leading-tight">
        On a breather
        <span class="text-content-secondary block">
          {v?.pausedIndefinitely ? 'Nothing is read' : `until ${until}`}
        </span>
      </span>
      <Button size="sm" variant={backFilled ? 'primary' : 'secondary'} onclick={back}>
        I'm back
      </Button>
    </div>
  {:else}
    <div
      class="flex items-center gap-2 rounded-10 py-1.5 ps-2.5 pe-1.5"
      in:fade={{ duration: ms(220) }}
    >
      <span class="bg-content-disabled size-2 shrink-0 rounded-full" aria-hidden="true"></span>
      <span class="text-content-secondary text-small min-w-0 flex-1 truncate">
        Not noting your day
      </span>
      <Button
        size="sm"
        variant={startFilled ? 'primary' : 'secondary'}
        title="Uuli notes messages, pages, files, the app in front and your calendar as they happen, on this {w.computer}. You can take a breather any time."
        onclick={() => setWatch({ action: 'on' })}
      >
        Start
      </Button>
    </div>
  {/if}

  {#if open}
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
