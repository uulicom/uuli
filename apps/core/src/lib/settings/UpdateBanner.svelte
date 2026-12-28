<script lang="ts">
  import RestartReview from './RestartReview.svelte';
  import { onMount } from 'svelte';
  import { still } from '#lib/ui/motion.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { updates, choose, watchUpdates } from './updates.svelte.ts';

  const v = $derived(updates.view);
  const pending = $derived(
    !!updates.review || !!v?.now || v?.phase === 'checking' || v?.phase === 'downloading'
  );
  $effect(() => watchUpdates(pending));

  let dismissed = $state('');
  let celebrate = $state('');
  let reduced = $state(still);
  let attempted = $state(false);
  let visible = $state(false);
  let seen = '';
  const hiddenKey = 'uuli-update-dismissed';
  const seenKey = 'uuli-update-celebrated';
  onMount(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      reduced = motion.matches;
      if (reduced) celebrate = '';
    };
    sync();
    motion.addEventListener('change', sync);
    try {
      dismissed = localStorage.getItem(hiddenKey) ?? '';
      seen = localStorage.getItem(seenKey) ?? '';
    } catch {
      /* Storage can be disabled. */
    }
    const showWhenVisible = () => (visible = !document.hidden);
    showWhenVisible();
    document.addEventListener('visibilitychange', showWhenVisible);
    return () => {
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', showWhenVisible);
    };
  });

  function remember(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Keep the in-memory choice. */
    }
  }

  const active = $derived(
    v?.phase === 'available' || v?.phase === 'ready' || v?.phase === 'downloading'
  );
  const show = $derived(
    active && v?.version && (v.now || v.version !== dismissed) && v.scheduled === null
  );
  $effect(() => {
    if (v?.phase === 'current' || (v?.phase === 'ready' && !v.now)) attempted = false;
    if (!visible || !show || !v?.version || seen === v.version || v.phase !== 'available') return;
    seen = v.version;
    remember(seenKey, seen);
    if (!reduced) celebrate = seen;
  });

  function dismiss() {
    dismissed = v?.version ?? '';
    remember(hiddenKey, dismissed);
    celebrate = '';
    attempted = false;
  }

  function act(action: 'download' | 'now' | 'later' | 'check') {
    attempted = action !== 'later';
    celebrate = '';
    void choose(action);
  }

  const colors = [
    'mark-pink',
    'mark-orange',
    'mark-gold',
    'mark-orchid',
    'accent-label',
    'status-success',
    'status-busy'
  ];
</script>

{#if v && (show || (attempted && v.phase === 'failed'))}
  <div
    class="banner border-accent-line relative mx-2 mt-2 flex min-h-[46px] shrink-0 items-center justify-center gap-3 overflow-hidden rounded-12 border px-10 py-2 max-sm:ms-11"
  >
    {#if !reduced && celebrate === v.version && v.phase === 'available'}
      <div
        class="spray pointer-events-none absolute inset-0"
        aria-hidden="true"
        onanimationend={(e) => {
          if (e.target === e.currentTarget) celebrate = '';
        }}
      >
        {#each [-1, 1] as side}
          {#each Array(32) as _, i}
            <i
              style:--side={side}
              style:--duration={(i * 17 + side + 32) % 8}
              style:--n={(i * 17 + side + 32) % 32}
              style:--dx={side * (24 + ((i * 73 + side * 12 + 300) % 300)) + 'px'}
              style:--dy={-1 * ((i * 11 + side * 7 + 55) % 48) - 12 + 'px'}
              style:--turn={side * (190 + ((i * 71) % 410)) + 'deg'}
              style:background={'var(--color-' + colors[(i + side + 1) % colors.length] + ')'}
            ></i>
          {/each}
        {/each}
      </div>
    {/if}
    <div class="relative flex min-w-0 flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
      <div role="status" class="text-small flex min-w-0 items-center gap-2 font-semibold">
        {#if v.phase === 'available'}
          <span aria-hidden="true" class="text-lg">🎉</span>
          Uuli {v.version} is available
          {#if reduced}<span aria-hidden="true">🙌</span>{/if}
        {:else if v.phase === 'downloading'}
          <span class="text-accent-label"><Icon name="refresh" size={16} /></span>
          Downloading Uuli {v.version}
          <span class="text-content-secondary font-normal tabular-nums">
            {v.progress?.note ||
              (v.progress?.percent != null
                ? v.progress.percent + '%'
                : (v.progress?.detail ?? 'Connecting…'))}
          </span>
        {:else if v.phase === 'failed'}
          {v.failure ?? 'Uuli couldn’t complete the update.'}
        {:else if v.now}
          Waiting for work to finish before restarting.
        {:else}
          <span aria-hidden="true">🙌</span> Uuli {v.version} is ready
        {/if}
      </div>
      {#if v.phase === 'available'}
        <Button size="sm" disabled={updates.saving} onclick={() => act('download')}>
          Download
        </Button>
      {:else if v.phase === 'ready'}
        {#if v.now}
          <Button size="sm" disabled={updates.saving} onclick={() => choose('review')}>
            Review
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={updates.saving}
            onclick={() => act('later')}
          >
            Cancel restart
          </Button>
        {:else}
          <Button
            size="sm"
            disabled={updates.saving}
            title={platform.os === 'linux'
              ? 'Approve installation and restart when idle'
              : 'Install and restart when idle'}
            onclick={() => act('now')}
          >
            Install
          </Button>
        {/if}
      {:else if v.phase === 'failed'}
        <Button size="sm" disabled={updates.saving} onclick={() => act('check')}>
          Check again
        </Button>
      {/if}
      {#if updates.problem}<span role="alert" class="text-small text-status-danger-label">
          {updates.problem}
        </span>{/if}
    </div>
    {#if !v.now}
      <Button
        size="sm"
        variant="quiet"
        class="absolute end-2 w-7 px-0"
        aria-label="Dismiss update"
        title="Dismiss this version. Find it in Settings."
        onclick={dismiss}
      >
        <Icon name="x" size={15} />
      </Button>
    {/if}
    {#if v.phase === 'downloading' && v.progress?.percent != null}
      <div
        role="progressbar"
        aria-label="Update download"
        aria-valuenow={v.progress.percent}
        class="bg-accent absolute inset-s-0 [inset-block-end:0] h-0.5"
        style:inline-size={v.progress.percent + '%'}
      ></div>
    {/if}
  </div>
{/if}

{#if updates.review && v?.version === updates.review && v.phase === 'ready'}
  <RestartReview work={v.work ?? []} waiting={v.now} />
{/if}

<style>
  .banner {
    background: linear-gradient(
      105deg,
      color-mix(in srgb, var(--color-mark-pink) 8%, transparent),
      var(--color-accent-surface) 55%,
      color-mix(in srgb, var(--color-status-busy) 11%, transparent)
    );
  }
  .spray {
    animation: celebrate calc(2 * var(--motion-ambient)) both;
  }
  .spray i {
    position: absolute;
    inset-inline-start: calc(50% + var(--side) * 153px);
    inset-block-start: 82%;
    inline-size: 5px;
    block-size: 9px;
    border-radius: 1px;
    animation: burst calc(var(--motion-ambient) + var(--motion-step) * var(--duration)) ease-out
      both;
    animation-delay: calc(var(--motion-step) * var(--n) / 3);
  }
  .spray i:nth-child(3n) {
    block-size: 5px;
    border-radius: 50%;
  }
  .spray i:nth-child(5n) {
    inline-size: 3px;
  }
  @keyframes celebrate {
    0%,
    90% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }
  @keyframes burst {
    0% {
      opacity: 0;
      transform: translate(0, 10px);
    }
    12% {
      opacity: 1;
    }
    40% {
      transform: translate(calc(var(--dx) * 0.65), var(--dy)) rotate(calc(var(--turn) * 0.6));
    }
    75% {
      opacity: 1;
    }
    100% {
      opacity: 0;
      transform: translate(var(--dx), 38px) rotate(var(--turn));
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spray {
      display: none;
    }
  }
</style>
