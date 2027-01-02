<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { dayOf } from '@uuli/contract';
  import { tick } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { awake, start, extend, update, stop, saveDefaults } from './awake.svelte.ts';
  import {
    clockLabel,
    countdown,
    nextTime,
    type Mode,
    type SleepOptions,
    type Unit
  } from './awake.ts';

  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  let panel = $state<HTMLDivElement>();
  let amount = $state<number | undefined>(45);
  let unit = $state<Unit>('m');
  let extra = $state<number | undefined>(30);
  let extraUnit = $state<Unit>('m');
  let time = $state('');
  let now = $state(Date.now());
  const status = $derived(awake.status);
  const end = $derived(status?.endsAtMs);
  const until = $derived(nextTime(time, now));
  const computer = $derived(platform.words.computer);
  const title = $derived(status?.active ? `Keeping ${computer} awake` : `Keep ${computer} awake`);
  const tip = $derived(
    !status?.active
      ? title
      : title +
          ' · ' +
          (end
            ? countdown(end - awake.now, true) + ' left'
            : status.mode === 'indefinite'
              ? 'Indefinite'
              : 'While working')
  );
  const disabled = $derived(awake.busy || awake.saving || !awake.loaded);
  const presets = [15, 30, 60, 120, 240, 480];

  function toggle() {
    open = !open;
    if (!open) return;
    now = Date.now();
    extra = awake.defaults.extendAmount;
    extraUnit = awake.defaults.extendUnit;
    const next = new Date(now + 3600000);
    time =
      String(next.getHours()).padStart(2, '0') + ':' + String(next.getMinutes()).padStart(2, '0');
    void tick().then(() => open && panel?.focus({ preventScroll: true }));
  }

  $effect(() => {
    if (!open) return;
    const timer = setInterval(() => {
      now = Date.now();
    }, 1000);
    const outside = (e: Event) => {
      if (!panel?.contains(e.target as Node) && !trigger?.contains(e.target as Node)) open = false;
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        open = false;
        trigger?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('focusin', outside);
    window.addEventListener('keydown', esc);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('focusin', outside);
      window.removeEventListener('keydown', esc);
    };
  });

  async function begin(mode: Mode, value?: number) {
    if (await start(mode, value)) {
      await tick();
      if (!open) return;
      panel?.scrollTo(0, 0);
      panel?.focus({ preventScroll: true });
    }
  }

  function valid(n: number | undefined, max: number) {
    return n !== undefined && Number.isInteger(n) && n > 0 && n <= max;
  }
  function cutoff(input: HTMLInputElement, previous: number | null, apply: (n: number) => void) {
    if (input.validity.valid) apply(input.valueAsNumber);
    else input.value = String(previous ?? 10);
  }
</script>

{#snippet units(current: Unit, label: string, choose: (unit: Unit) => void)}
  <div class="bg-surface-card-hover flex rounded-8 p-0.5" role="group" aria-label={label}>
    {#each ['m', 'h'] as u}
      <button
        type="button"
        class="pressable size-6 rounded-6 text-caption font-semibold {current === u
          ? 'bg-surface-inset text-accent-label shadow-1'
          : 'text-content-secondary hover:text-content-primary'}"
        aria-pressed={u === current}
        aria-label={u === 'm' ? 'Minutes' : 'Hours'}
        onclick={() => choose(u === 'm' ? 'm' : 'h')}
      >
        {u}
      </button>
    {/each}
  </div>
{/snippet}

{#snippet options(value: SleepOptions, saved: boolean)}
  {const set = $derived((change: Partial<SleepOptions>) =>
    saved
      ? saveDefaults(change)
      : update({
          allowDisplaySleep: value.allowDisplaySleep,
          minBatteryPercent: value.minBatteryPercent,
          ...change
        })
  )}
  {const noBattery = $derived(status?.batteryPercent == null)}
  <fieldset disabled={saved ? !awake.loaded || awake.saving : awake.busy} class="grid gap-1.5">
    <legend class="sr-only">{saved ? 'Session defaults' : 'Current session'}</legend>
    <label class="flex min-h-6 items-center gap-2">
      <input
        type="checkbox"
        checked={value.allowDisplaySleep}
        onchange={(e) => set({ allowDisplaySleep: e.currentTarget.checked })}
      />
      Allow display sleep
    </label>
    <div class="flex items-center gap-1 {noBattery ? 'text-content-muted' : ''}">
      <label class="flex items-center gap-2">
        <input
          type="checkbox"
          disabled={noBattery}
          checked={!noBattery && value.minBatteryPercent !== null}
          onchange={(e) => set({ minBatteryPercent: e.currentTarget.checked ? 10 : null })}
        />
        Stop at
      </label>
      <input
        type="number"
        aria-label="Battery limit in percent"
        min="5"
        max="95"
        required
        class="field w-12"
        disabled={noBattery || value.minBatteryPercent === null}
        value={value.minBatteryPercent ?? 10}
        onchange={(e) =>
          cutoff(e.currentTarget, value.minBatteryPercent, (n) => set({ minBatteryPercent: n }))}
      />
      <span>% on battery</span>
    </div>
    {#if noBattery}<p class="text-caption text-content-muted ps-6">
        No battery detected on this {computer}.
      </p>{/if}
  </fieldset>
{/snippet}

{#if status}
  <button
    type="button"
    bind:this={trigger}
    class="shortcut pressable relative isolate grid size-8 place-items-center rounded-8 hover:bg-surface-card-hover {status.active ||
    open
      ? 'text-accent-label'
      : 'text-content-secondary hover:text-content-primary'} {open ? 'bg-accent-surface' : ''}"
    aria-label={tip}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={toggle}
  >
    <Icon name={status.active ? 'hot-mug' : 'mug'} size={18} stroke={1.8} />
    {#if !open}
      <span
        aria-hidden="true"
        class="tooltip pointer-events-none text-caption bg-surface-inverted text-content-inverted rounded-6 absolute start-full ms-2 z-50 hidden w-max px-2 py-1 font-medium"
      >
        {tip}
      </span>
    {/if}
  </button>

  {#if open}
    <div
      bind:this={panel}
      tabindex="-1"
      role="dialog"
      aria-label={title}
      class="panel bg-surface-inset border-border-control shadow-3 text-content-primary text-small absolute bottom-full z-50 mb-1.5 w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-12 border p-3 outline-none"
      in:fly={{ y: 8, duration: ms(160) }}
      out:fade={{ duration: ms(100) }}
    >
      {#if status.active}
        <div class="flex items-center gap-2.5 mb-3" role="group" aria-label="Session status">
          <div
            class="relative text-accent-label bg-accent-surface size-11 shrink-0 grid place-items-center rounded-full"
          >
            {#if end && status.startedAtMs}
              <svg
                class="absolute inset-0 size-full -rotate-90"
                viewBox="0 0 44 44"
                aria-hidden="true"
              >
                <circle
                  cx="22"
                  cy="22"
                  r="20.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  pathLength="100"
                  stroke-dasharray={Math.min(
                    100,
                    Math.max(0, (100 * (end - awake.now)) / (end - status.startedAtMs))
                  ) + ' 100'}
                />
              </svg>
            {/if}
            <Icon name="hot-mug" size={23} stroke={1.8} />
          </div>
          <div>
            <h2 class="text-accent-label font-semibold">{title}</h2>
            {#if end}
              <p class="text-[1.125rem] leading-6 tabular-nums font-semibold">
                {countdown(end - awake.now)} left
              </p>
              <p class="text-caption text-content-secondary tabular-nums">
                Ends {clockLabel(end, awake.now)}
              </p>
            {:else}
              <p class="text-content-secondary">
                {status.mode === 'indefinite'
                  ? 'Indefinitely'
                  : awake.idleUntil
                    ? 'Idle · ends in ' + countdown(awake.idleUntil - awake.now)
                    : 'While Uuli is working'}
              </p>
            {/if}
          </div>
        </div>
        {@render options(status, false)}
        {#if end}
          <form
            class="row mt-2"
            onsubmit={(e) => {
              e.preventDefault();
              if (extra && !awake.saving) void extend(extra, extraUnit);
            }}
          >
            <label for="extend-session" class="me-auto">Extend by</label>
            <input
              id="extend-session"
              class="field w-14"
              type="number"
              min="1"
              max="720"
              required
              bind:value={extra}
            />
            {@render units(extraUnit, 'Extension unit', (u) => (extraUnit = u))}
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              aria-label="Extend session"
              disabled={disabled || awake.saving || !valid(extra, 720)}
            >
              <Icon name="plus" size={15} />
            </Button>
          </form>
          {#if extra && end + extra * (extraUnit === 'm' ? 60000 : 3600000) > now + 604800000}
            <p class="text-caption text-content-secondary mt-1">Extends up to 7 days from now.</p>
          {/if}
        {/if}
        <Button
          class="mt-3 w-full"
          size="sm"
          variant="secondary"
          disabled={awake.busy}
          onclick={() => void stop()}
        >
          End session
        </Button>
        <h3
          class="border-border-subtle text-caption text-content-secondary mt-3 border-t pt-3 font-semibold"
        >
          Start a new session
        </h3>
      {:else}
        <h2 class="font-semibold text-body">{title}</h2>
        <p class="text-caption text-content-secondary mt-0.5">
          {awake.defaults.allowDisplaySleep
            ? 'Display can sleep'
            : 'Display stays on'}{#if status.batteryPercent !== null && awake.defaults.minBatteryPercent}
            · Stops at {awake.defaults.minBatteryPercent}% on battery{/if}
        </p>
      {/if}

      <fieldset {disabled} class="mt-2 grid gap-1.5">
        <legend class="sr-only">Start a session</legend>
        <button type="button" class="choice pressable" onclick={() => begin('while-working')}>
          <Icon name="sparkle" class="text-accent-label" size={16} /> While Uuli is working
          {#if status.mode === 'while-working'}<Icon
              name="check"
              class="ms-auto text-accent-label"
              size={16}
            />{/if}
        </button>
        <button type="button" class="choice pressable" onclick={() => begin('indefinite')}>
          <Icon name="infinity" class="text-accent-label" size={16} /> Indefinitely
          {#if status.mode === 'indefinite'}<Icon
              name="check"
              class="ms-auto text-accent-label"
              size={16}
            />{/if}
        </button>
        <div class="grid grid-cols-3 gap-1.5 my-1">
          {#each presets as minutes}
            <Button size="sm" variant="secondary" onclick={() => begin('timed', minutes * 60)}>
              {minutes < 60 ? minutes + 'm' : minutes / 60 + 'h'}
            </Button>
          {/each}
        </div>
        <form
          class="row"
          onsubmit={(e) => {
            e.preventDefault();
            if (amount) void begin('timed', amount * (unit === 'm' ? 60 : 3600));
          }}
        >
          <label class="me-auto" for="awake-duration">For</label>
          <input
            id="awake-duration"
            aria-label="Custom duration"
            class="field w-16"
            type="number"
            min="1"
            max={unit === 'm' ? 10080 : 168}
            required
            bind:value={amount}
          />
          {@render units(unit, 'Duration unit', (u) => (unit = u))}
          <Button
            type="submit"
            aria-label="Start custom duration"
            variant="secondary"
            size="sm"
            disabled={!valid(amount, unit === 'm' ? 10080 : 168)}
          >
            Start
          </Button>
        </form>
        {#if !valid(amount, unit === 'm' ? 10080 : 168)}
          <p class="text-caption text-content-secondary">
            Choose a whole number up to {unit === 'm' ? '10,080 minutes' : '168 hours'}.
          </p>
        {/if}
        <form
          class="row"
          onsubmit={(e) => {
            e.preventDefault();
            const at = nextTime(time, Date.now());
            if (at) void begin('until', at);
          }}
        >
          <label class="me-auto" for="awake-clock">Until</label>
          <input
            id="awake-clock"
            class="field w-[7.625rem]"
            type="time"
            required
            bind:value={time}
          />
          <Button
            type="submit"
            aria-label="Start until selected time"
            variant="secondary"
            size="sm"
            disabled={!until}
          >
            Start
          </Button>
        </form>
        {#if until && dayOf(until) !== dayOf(now)}
          <p class="text-accent-label text-caption text-center">{clockLabel(until, now)}</p>
        {/if}
      </fieldset>

      <details
        ontoggle={(e) => {
          if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' });
        }}
        class="border-border-subtle mt-3 border-t pt-1.5"
      >
        <summary
          class="pressable text-content-secondary hover:text-content-primary flex items-center gap-1.5 rounded-6 py-1.5 font-medium"
        >
          <Icon name="chevron-right" size={14} /> Session defaults
        </summary>
        <div class="grid gap-2 py-2">
          {@render options(awake.defaults, true)}
          <label class="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={!awake.loaded || awake.saving}
              checked={awake.defaults.autoWhileWorking}
              onchange={(e) => saveDefaults({ autoWhileWorking: e.currentTarget.checked })}
            />
            Start automatically during chats
          </label>
          <p class="text-content-muted text-caption">
            “While Uuli is working” ends 30 seconds after the last reply.
          </p>
        </div>
      </details>
      <p class="text-content-muted text-caption mt-1">
        {#if platform.os === 'darwin'}
          Closing the lid or quitting Uuli lets your Mac sleep.
        {:else}
          Quitting Uuli ends this session. Your power settings stay the same.
        {/if}
      </p>
    </div>
  {/if}
{/if}

<style>
  .tooltip {
    max-inline-size: min(18rem, 100vw - 4rem);
  }
  .shortcut:focus-visible .tooltip,
  .shortcut:hover .tooltip {
    display: block;
  }
  .panel {
    inset-inline-start: 0;
    max-block-size: calc(100dvh - 6.5rem);
  }
  .choice,
  .row {
    display: flex;
    align-items: center;
    gap: 0.375rem;
  }
  .choice {
    gap: 0.5rem;
    font-weight: 500;
    padding-inline: 0.5rem;
    block-size: 2rem;
    border-radius: var(--radius-8);
    background: var(--color-surface-card);
  }
  .choice:hover {
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
  }
  .field {
    background: var(--color-surface-card);
    border: 1px solid var(--color-border-control);
    border-radius: var(--radius-8);
    block-size: 1.75rem;
    text-align: center;
    font-variant-numeric: tabular-nums;
    padding-inline: 0.25rem;
  }
  input[type='checkbox'] {
    accent-color: var(--color-accent-label);
    inline-size: 0.9375rem;
    block-size: 0.9375rem;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  details[open] summary :global(svg) {
    transform: rotate(90deg);
  }
</style>
