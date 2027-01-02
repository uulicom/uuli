<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms, smoothHeight, still } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { answerQuestion, nextQuestion, type Question } from './questions.ts';

  /**
   * One question about how the person likes to work. It must read as a question, not a statement
   * about them, so the card always asks "How much is this like you?", shows the item under it as a
   * quoted statement in the scale's own words, never reworded, and a row of five runs from "Not
   * like me" to "Very like me"; one tap answers. Skip is always there. Before the first one, a line says what these are. The next
   * question rises into the same place. When an answer forms a line about how Uuli will work with
   * them, that line appears under the card, so the person sees Uuli learning. An answer that did
   * not save says so, and the question stays. A Skip that did not save says so too, and stays while
   * more may be asked; once the run has finished it settles anyway, since the first run's reveal
   * waits for it and a core that refuses every write would hold the reveal forever.
   *
   * During the first run it is asked while the scan works (`during`), takes the keys 1 to 5 and
   * Escape (`keys`), and stops asking once the run has finished (`more` false): the question on
   * screen stays until it is answered or skipped. `asking` tells the screen whether one is showing.
   * With `closeAfter`, once the run has finished, a question left unanswered that many seconds goes
   * on its own, saving nothing, so it can be asked another day; `left` counts the seconds down, and
   * stands still while an answer is being saved. The reveal waits for nobody: a person who stepped
   * away, or never saw the question, must not come back to a screen that looks frozen.
   */
  let {
    during = undefined,
    more = true,
    most = Infinity,
    keys = false,
    note = '',
    intro = '',
    asking = $bindable(false),
    closeAfter = 0,
    left = $bindable(0),
    onsettled
  }: {
    during?: 'run';
    /** Whether to ask another once this one is answered. */
    more?: boolean;
    /** How many to ask in one sitting. Home asks a few at a time. */
    most?: number;
    keys?: boolean;
    /** A line at the card's foot: "Answers stay on this Mac". */
    note?: string;
    /** Said above the first question only: what these are, and how to answer. */
    intro?: string;
    asking?: boolean;
    /** Once no more are asked, close an unanswered question after this many seconds. 0 never. */
    closeAfter?: number;
    /** The seconds before the question on screen closes on its own, or 0. */
    left?: number;
    /** The question on screen was answered, skipped, or closed on its own. */
    onsettled?: () => void;
  } = $props();

  let q = $state<Question | null>(null);
  let formed = $state('');
  /** The dot just picked, held for a beat so the tap is seen. */
  let picked = $state(0);
  let busy = $state(false);
  let done = $state(0);

  /** What each of the five says, for the eye (the ends), a pointer's title and a screen reader. */
  const STEPS = ['Not like me', 'A little like me', 'Somewhat', 'Mostly like me', 'Very like me'];

  $effect(() => {
    asking = !!q;
  });

  // The countdown, once no more are asked: the question on screen closes when it ends, unanswered.
  $effect(() => {
    if (more || !q || closeAfter <= 0) {
      left = 0;
      return;
    }
    const id = q.id;
    left = closeAfter;
    const tick = setInterval(() => {
      if (busy) return;
      left -= 1;
      if (left > 0) return;
      clearInterval(tick);
      if (q?.id === id) {
        q = null;
        onsettled?.();
      }
    }, 1000);
    return () => clearInterval(tick);
  });

  async function load() {
    q = more && done < most ? await nextQuestion(during) : null;
  }
  // The first question, once. Later ones follow an answer, so the run finishing (`more` going
  // false) never takes away the question on screen.
  onMount(() => void load());

  async function answer(value: number | null) {
    if (!q || busy) return;
    busy = true;
    const id = q.id;
    picked = value ?? 0;
    const saved = await runSave(
      () =>
        Promise.all([
          answerQuestion(id, value),
          new Promise((r) => setTimeout(r, value && !still ? 220 : 0))
        ]),
      toast
    );
    picked = 0;
    // Not saved: the toast said so, and the same question stays to answer again, unless it was a
    // Skip after the run finished: then the question goes and the reveal is let through.
    if (!saved) {
      busy = false;
      if (value === null && !more) {
        q = null;
        onsettled?.();
      }
      return;
    }
    const [line] = saved.value;
    if (line) formed = line;
    done++;
    await load();
    busy = false;
    onsettled?.();
  }

  function onkey(e: KeyboardEvent) {
    if (!keys || !q || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (e.key >= '1' && e.key <= '5') {
      e.preventDefault();
      void answer(Number(e.key));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      void answer(null);
    }
  }
</script>

<svelte:window onkeydown={onkey} />

{#if q || formed}
  <div class="flex w-full flex-col gap-2">
    {#if q && intro && done === 0}
      <p class="text-content-secondary text-small px-1 text-start">{intro}</p>
    {/if}
    {#if q}
      <article class="card px-4 py-3.5" aria-label="A question from Uuli" aria-busy={busy}>
        <div {@attach fromAction(smoothHeight)}>
          <div class="grid">
            {#key q.id}
              <div
                class="col-start-1 row-start-1 flex min-w-0 flex-col gap-3"
                in:fly={{ y: 8, duration: ms(240), delay: ms(80) }}
              >
                <div class="flex flex-col gap-2">
                  <h3 class="text-reading text-start font-sans font-medium">
                    How much is this like you?
                  </h3>
                  <blockquote
                    class="copyable bg-surface-inset text-reading w-fit max-w-full rounded-12 rounded-ss-4 px-3 py-1.5 text-start"
                  >
                    “{q.text}”
                  </blockquote>
                </div>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div
                    class="flex items-center gap-2.5"
                    role="group"
                    aria-label="How much is this like you? From {STEPS[0]} to {STEPS[4]}"
                  >
                    <span class="text-content-secondary text-small" aria-hidden="true">
                      {STEPS[0]}
                    </span>
                    {#each [1, 2, 3, 4, 5] as n (n)}
                      <button
                        type="button"
                        class="pressable group grid size-8 place-items-center rounded-full"
                        disabled={busy}
                        aria-label={STEPS[n - 1]}
                        title={STEPS[n - 1]}
                        onclick={() => answer(n)}
                      >
                        <span
                          class="ease-out-soft block size-4 rounded-full border transition-[background-color,border-color,scale] duration-(--motion-fast) {picked ===
                          n
                            ? 'bg-accent border-accent scale-125'
                            : 'border-border-strong group-hover:border-accent group-hover:bg-accent-surface'}"
                        ></span>
                      </button>
                    {/each}
                    <span class="text-content-secondary text-small" aria-hidden="true">
                      {STEPS[4]}
                    </span>
                  </div>
                  <button
                    type="button"
                    class="pressable text-content-secondary hover:text-content-primary hover:bg-surface-card-hover text-small ms-auto h-7 rounded-8 px-2.5 font-medium"
                    disabled={busy}
                    title="Uuli may ask again in a month"
                    onclick={() => answer(null)}
                  >
                    Skip
                  </button>
                </div>
                {#if note}<p class="text-content-muted text-caption text-start">{note}</p>{/if}
              </div>
            {/key}
          </div>
        </div>
      </article>
    {/if}
    {#if formed}
      {#key formed}
        <p
          class="speak-in text-content-secondary text-small flex items-start gap-1.5 px-1 text-start"
          role="status"
        >
          <Icon name="sparkle" size={14} class="text-accent-label mt-0.5" />
          {formed}
        </p>
      {/key}
    {/if}
  </div>
{/if}
