<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { RunEvent, ScanProgress } from '@uuli/contract';
  import { untrack } from 'svelte';
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { fade } from 'svelte/transition';
  import ScaleQuestion from '#lib/knowyou/ScaleQuestion.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { PHASE_LOOK } from './run-words.ts';

  /** How long a question may wait once the reveal is ready, before the reveal opens anyway. */
  const QUESTION_WAITS = 10;
  /** The seconds left on that wait. */
  let left = $state(0);

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * The run, as it happens. Everything shown is something the run reported: the step it is on, each
   * source as it starts and finishes, the counts it sent, and the heartbeat. The interaction pass
   * made the reporting move: the headline settles in at each step, a finished step fills along its
   * length while the live one carries a slow light, a source's dot becomes a tick (`PHASE_LOOK`
   * says how each phase looks, a read left in part among them), and a count rolls up to its number
   * instead of swapping.
   *
   * Proof of life is part of the screen: the elapsed time ends the step line, a step that runs
   * long says it is still working, and while the AI writes, its progress stands where the sources
   * were. The screen fills the height it is given and never more; the sources scroll inside it.
   */
  let {
    events,
    activity = null,
    finished = false,
    asking = $bindable(false),
    onsettled
  }: {
    events: RunEvent[];
    activity?: Extract<RunEvent, { type: 'activity' }> | null;
    /** The run is over: no new question is asked, and the one on screen is waited for. */
    finished?: boolean;
    /** A getting-to-know-you question is on screen. */
    asking?: boolean;
    /** That question was answered or skipped. */
    onsettled?: () => void;
  } = $props();

  const clock = (t: number) => {
    const s = Math.floor(t / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const STAGES = [
    { id: 'scan', label: 'Looking around' },
    { id: 'guard', label: 'Your guardrails' },
    { id: 'diff', label: 'What changed' },
    { id: 'understand', label: 'Understanding' },
    { id: 'connect', label: 'Connecting the dots' },
    { id: 'think', label: 'Putting it together' }
  ] as const;

  const stage = $derived(
    [...events].reverse().find((e) => e.type === 'stage') as
      Extract<RunEvent, { type: 'stage' }> | undefined
  );
  const stageIndex = $derived(
    stage?.stage === 'done'
      ? STAGES.length
      : stage
        ? Math.max(
            0,
            STAGES.findIndex((s) => s.id === stage.stage)
          )
        : 0
  );
  const scans = $derived(
    events.filter((e) => e.type === 'scan').map((e) => (e as { progress: ScanProgress }).progress)
  );
  /** The latest line per source. */
  const lines = $derived.by(() => {
    const by = new Map<string, ScanProgress>();
    for (const p of scans) by.set(p.source, p);
    return [...by.values()];
  });
  /** The latest value per count, in the order each first arrived. */
  const stats = $derived.by(() => {
    const by = new Map<string, number>();
    for (const e of events) if (e.type === 'stat') by.set(e.label, e.value);
    return [...by].map(([label, value]) => ({ label, value }));
  });

  /** A step is long once it has run this many seconds: then the screen says it is still working. */
  const LONG_MS = 20_000;
  /** The run's clock when the step in hand began, so a step's own length can be told. */
  let stepStart = $state(0);
  $effect(() => {
    void stage?.stage;
    stepStart = untrack(() => activity?.elapsedMs ?? 0);
  });
  const long = $derived(!!activity && activity.elapsedMs - stepStart >= LONG_MS);
  /** While the AI writes: "3 chapters, 12 observations so far", and the chapter it is on. */
  const writing = $derived(activity?.detail ?? '');

  // Each count rolls up to its number: one tween per label, kept across events.
  let rolls = $state.raw<Record<string, Tween<number>>>({});
  $effect(() => {
    let next = untrack(() => rolls);
    for (const s of stats) {
      if (!next[s.label])
        next = { ...next, [s.label]: new Tween(0, { duration: ms(700), easing: cubicOut }) };
      void next[s.label].set(s.value);
    }
    rolls = next;
  });
</script>

<div class="flex max-h-full min-h-0 w-full max-w-[36rem] flex-col items-center gap-5">
  <div class="flex shrink-0 flex-col items-center gap-1 text-center">
    {#key stage?.message}
      <p class="speak-in text-level-3 font-semibold" aria-live="polite">
        {stage?.message ?? `Looking around your ${w.computer}`}
      </p>
    {/key}
    <p class="text-content-muted text-caption">
      Step {Math.min(stageIndex + 1, STAGES.length)} of {STAGES.length}
      <span aria-hidden="true">·</span>
      {STAGES[Math.min(stageIndex, STAGES.length - 1)].label}
      {#if activity}
        <span aria-hidden="true">
          · <span class="tabular-nums">{clock(activity.elapsedMs)}</span>
        </span>
      {/if}
    </p>
  </div>

  <ol class="flex w-full shrink-0 gap-1" aria-hidden="true">
    {#each STAGES as s, i (s.id)}
      <li class="bg-surface-inset relative h-1 flex-1 overflow-hidden rounded-full" title={s.label}>
        <span
          class="bg-accent ease-out-soft absolute inset-y-0 start-0 rounded-full transition-[inline-size] duration-(--motion-slow) {i <
          stageIndex
            ? 'w-full'
            : i === stageIndex
              ? 'live w-full'
              : 'w-0'}"
        ></span>
      </li>
    {/each}
  </ol>

  <!-- While the scan works, Uuli asks short questions about how the person likes to work. -->
  <div class="w-full shrink-0">
    <ScaleQuestion
      during="run"
      more={!finished}
      keys
      intro="A few quick questions while Uuli looks around, so it knows how to help you. Tap how true each one is."
      note="Answers stay on this {w.computer}. Keys 1 to 5 answer, Esc skips."
      bind:asking
      closeAfter={QUESTION_WAITS}
      bind:left
      {onsettled}
    />
  </div>
  {#if finished && asking}
    <p class="text-content-secondary text-small shrink-0 text-center" role="status">
      Your reveal is ready.
      {#if left > 0}
        <span aria-hidden="true">
          It opens in {left}
          {left === 1 ? 'second' : 'seconds'}, or answer this one first.
        </span>
      {/if}
    </p>
  {/if}

  {#if asking}
    <!-- The sources wait behind the question. -->
  {:else if writing}
    <!-- While the AI writes, how far it has got stands where the sources were. -->
    <p
      class="text-content-secondary text-small flex shrink-0 items-center gap-2 text-center"
      role="status"
      in:fade={{ duration: ms(240) }}
    >
      <span class="think-dot bg-accent size-1.5 shrink-0 rounded-full" aria-hidden="true"></span>
      {#key writing}
        <span class="settle-in">{writing}</span>
      {/key}
    </p>
  {:else if lines.length}
    <ul
      class="text-small text-content-secondary grid min-h-0 w-full grid-cols-1 gap-x-6 gap-y-1.5 overflow-y-auto sm:grid-cols-2"
    >
      {#each lines as p (p.source)}
        {const look = $derived(PHASE_LOOK[p.phase])}
        <li class="settle-in flex items-start gap-2">
          <span
            class="flex h-(--text-small--line-height) w-3.5 shrink-0 items-center justify-center"
            aria-hidden="true"
          >
            {#if look.mark === 'tick'}
              <svg
                class={look.tone}
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="3"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="m5 12.5 4.5 4.5L19 7.5" class="draw-in" />
              </svg>
            {:else}
              <span
                class="size-1.5 rounded-full {look.tone} {look.mark === 'live' ? 'think-dot' : ''}"
              ></span>
            {/if}
          </span>
          <span
            class="min-w-0 break-words transition-colors duration-(--motion-base) {look.mark ===
            'live'
              ? 'text-content-primary'
              : ''}"
          >
            {look.words(p, w)}
          </span>
        </li>
      {/each}
    </ul>
  {/if}

  {#if long && !writing && !asking}
    <p
      class="text-content-muted text-caption shrink-0 text-center"
      role="status"
      in:fade={{ duration: ms(240) }}
    >
      Still working. This can take a few minutes, depending on how much there is to read.
    </p>
  {/if}

  {#if stats.length}
    <div
      class="flex shrink-0 flex-wrap justify-center gap-x-8 gap-y-3 pt-1 {asking
        ? '[@media(max-height:720px)]:hidden'
        : ''}"
    >
      {#each stats as s (s.label)}
        <div class="pop-in flex flex-col items-center">
          <span class="text-level-2 font-bold tabular-nums" aria-hidden="true">
            {Math.round(rolls[s.label]?.current ?? 0).toLocaleString()}
          </span>
          <span class="sr-only">{s.value.toLocaleString()}</span>
          <span class="text-content-muted text-caption">{s.label}</span>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  /* The step in hand: a slow light travels along it, so a long step is seen to be alive. */
  .live {
    background-image: linear-gradient(
      90deg,
      transparent 0%,
      color-mix(in srgb, var(--color-content-primary) 55%, transparent) 50%,
      transparent 100%
    );
    background-size: 45% 100%;
    background-repeat: no-repeat;
    animation: travel calc(var(--motion-ambient) * 2) ease-in-out infinite;
  }
  @keyframes travel {
    from {
      background-position: -80% 0;
    }
    to {
      background-position: 180% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .live {
      animation: none;
      background-image: none;
      opacity: 0.6;
    }
  }
</style>
