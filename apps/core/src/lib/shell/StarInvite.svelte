<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import StarThanks from './StarThanks.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { toasts } from '#lib/ui/toast.svelte.ts';

  let { place }: { place: 'home' | 'idle' | 'hud' } = $props();
  const idle = $derived(place === 'idle');
  const home = $derived(place === 'home');
  const endpoint = '/api/github-star';
  const pending = 'uuli-star-browser';
  const repo = 'https://github.com/uulicom/uuli';
  let phase = $state<'hidden' | 'invite' | 'choose' | 'browser' | 'failed' | 'thanks'>('hidden');
  let choice = $state<{ accounts: string[]; id: string }>();
  let busy = $state(false);
  let looking = $state(false);
  let lift = $state(0);
  let panel = $state<HTMLElement>();
  let channel: BroadcastChannel | undefined;
  let retired = false;
  let problem = $state(false);
  const act = (body: object) =>
    send<{ ok: boolean; accounts?: string[]; id?: string }>(endpoint, 'POST', body);

  function hide() {
    retired = true;
    phase = 'hidden';
    choice = undefined;
    try {
      sessionStorage.removeItem(pending);
    } catch {}
  }

  onMount(() => {
    if (platform.sample) return;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('uuli-star');
      channel.onmessage = () => {
        if (!retired) hide();
      };
    }
    let timer: ReturnType<typeof setTimeout>;
    let generation = 0;
    const events = [
      'keydown',
      'pointerdown',
      'wheel',
      'input',
      'focusin',
      'focus',
      'blur',
      'visibilitychange'
    ];
    const cancel = new AbortController();
    function reset(e?: Event) {
      if (e?.type === 'blur' && e.target !== window) return;
      if (retired || (e?.target instanceof Node && panel?.contains(e.target))) return;
      if (phase !== 'hidden' && phase !== 'thanks' && !busy) {
        if (phase !== 'browser' || e?.type === 'pointerdown' || e?.type === 'keydown') hide();
        return;
      }
      if (phase !== 'hidden') return;
      clearTimeout(timer);
      const turn = ++generation;
      if (document.hasFocus() && !document.hidden) timer = setTimeout(() => void show(turn), 30000);
    }
    async function show(turn: number) {
      try {
        if (idle && document.querySelector('dialog[open], [role="dialog"], [role="menu"]')) return;
        const status = await get<{ eligible: boolean; prompted: boolean }>(endpoint);
        if (!status.eligible || retired || generation !== turn || (idle && status.prompted)) {
          if (idle && status.prompted) cancel.abort();
          return;
        }
        if (idle) {
          if (
            !document.hasFocus() ||
            !(await act({ action: 'idle' })).ok ||
            retired ||
            generation !== turn
          )
            return;
        }
        phase = 'invite';
        try {
          if (sessionStorage.getItem(pending)) phase = 'browser';
        } catch {}
      } catch {
        /* Optional and local. */
      }
    }
    if (idle) {
      for (const event of events)
        window.addEventListener(event, reset, {
          capture: true,
          passive: true,
          signal: cancel.signal
        });
      reset();
    } else void show(generation);
    return () => {
      retired = true;
      clearTimeout(timer);
      cancel.abort();
      channel?.close();
    };
  });

  $effect(() => {
    const above = toasts.above;
    if (!idle || !above || phase === 'hidden') return;
    const measure = () => (lift = window.innerHeight - above.getBoundingClientRect().top + 10);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(above);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  });

  async function choose() {
    phase = 'choose';
    looking = true;
    try {
      const { accounts, id } = await act({ action: 'accounts' });
      if (retired) return;
      if (accounts && id && phase === 'choose') choice = { accounts, id };
    } catch {
      /* Offer the browser. */
    } finally {
      looking = false;
    }
  }
  function finish(thanks: boolean) {
    if (typeof BroadcastChannel !== 'undefined') {
      const notice = new BroadcastChannel('uuli-star');
      notice.postMessage('dismiss');
      notice.close();
    }
    if (retired) return;
    hide();
    if (thanks) phase = 'thanks';
  }
  async function dismiss(thanks = false) {
    busy = true;
    try {
      await act({ action: 'dismiss' });
      finish(thanks);
    } catch {
      problem = true;
    } finally {
      busy = false;
    }
  }
  async function star(login: string) {
    if (busy || !choice) return;
    busy = true;
    let ok = false;
    try {
      ok = (await act({ action: 'star', id: choice.id, login })).ok;
    } catch {
      /* Check on GitHub before trying anything else. */
    } finally {
      busy = false;
    }
    if (ok) finish(true);
    else if (!retired) phase = 'failed';
  }
  function browser() {
    phase = 'browser';
    try {
      sessionStorage.setItem(pending, '1');
    } catch {}
  }
</script>

{#if phase === 'thanks'}
  <StarThanks hud={place === 'hud'} done={() => (phase = 'hidden')} />
{:else if phase !== 'hidden'}
  <div
    bind:this={panel}
    class="flex flex-wrap items-center gap-2 text-small text-content-primary {home
      ? 'ms-auto'
      : ''} {home && phase === 'invite'
      ? ''
      : 'bg-surface-card rounded-16 border border-border-control p-3 ps-4'} {idle
      ? 'fixed end-5 z-40 shadow-2 w-fit max-w-[min(29rem,calc(100vw-2.5rem))] max-h-[55vh] overflow-y-auto'
      : 'max-w-full'}"
    style:inset-block-end={idle ? (lift || 134) + 'px' : undefined}
  >
    <div class="flex flex-1 items-center gap-2 flex-wrap max-w-full min-w-0">
      {#if phase === 'invite'}
        <div class="me-1">
          <span class={home ? 'text-content-secondary' : 'font-semibold'}>Enjoying Uuli?</span>
          {#if !home}<p class="text-caption text-content-secondary">
              A star helps others discover us.
            </p>{/if}
        </div>
        <Button
          variant="quiet"
          size="sm"
          class="text-accent-label! {home ? '' : 'bg-accent-surface'}"
          {busy}
          onclick={choose}
        >
          <Icon name="star" size={16} class="fill-current text-mark-gold" /> Star on GitHub
        </Button>
      {:else if phase === 'browser'}
        <span>Starred Uuli on GitHub?</span>
        <Button size="sm" variant="secondary" {busy} onclick={() => dismiss(true)}>
          I starred it
        </Button>
      {:else}
        {#if phase === 'failed'}
          <span role="status">Couldn’t confirm your star. Check on GitHub.</span>
        {:else if looking}
          <span role="status">Checking GitHub accounts…</span>
        {:else if choice}
          <span class="basis-full font-semibold">Give uulicom/uuli a public star</span>
          {#each choice.accounts as login}
            <Button
              size="sm"
              variant="secondary"
              class="max-w-full"
              disabled={busy}
              onclick={() => star(login)}
            >
              <Icon name="star" size={14} /> <span class="truncate">Star as @{login}</span>
            </Button>
          {/each}
        {:else}
          <span>Star uulicom/uuli in your browser.</span>
        {/if}
        {#if !busy}
          <a
            class="pressable inline-flex items-center gap-1 text-accent-label font-semibold py-1"
            href={repo}
            target="_blank"
            rel="noopener noreferrer"
            onclick={browser}
          >
            Open GitHub <Icon name="external" size={14} />
          </a>
        {/if}
      {/if}
      {#if problem}<span role="status">Couldn’t save. Please try again.</span>{/if}
    </div>
    <button
      type="button"
      aria-label="Dismiss GitHub invitation"
      title="Don’t ask again"
      disabled={busy}
      class="pressable text-content-secondary hover:text-content-primary p-1 self-start"
      onclick={() => dismiss()}
    >
      <Icon name="x" size={16} />
    </button>
  </div>
{/if}
