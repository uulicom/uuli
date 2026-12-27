<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount, type Snippet } from 'svelte';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { land } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';
  import {
    answerIdea,
    besideStart,
    counterLine,
    IDEA_PLACE,
    ideaContext,
    IDEAS_DONE,
    IDEAS_LOOKING,
    loadIdeas,
    needsLine,
    makeIdeaContext,
    startWords,
    turnOff,
    turnOn,
    unanswerIdea
  } from './ideas.ts';
  import type { IdeaView } from './types.ts';

  /**
   * Uuli's ideas, one at a time: the one idea whole, the next two peeking under it, and dots for
   * where the person is. Next idea brings the next one up; Not for me sets it aside for good, with
   * Undo. Start is Home's filled button unless an overdue item holds it (`filled`).
   * docs/decisions/2026-12-10_home-leads-with-one-idea.md
   */
  let {
    empty,
    filled = false,
    showing = $bindable(false)
  }: {
    empty?: Snippet;
    filled?: boolean;
    /** An idea is on the card, so its Start may hold Home's filled button. */
    showing?: boolean;
  } = $props();

  let ideas = $state<IdeaView[]>([]);
  let looking = $state(false);
  let loaded = $state(false);
  let at = $state(0);
  let busy = $state(false);

  const idea = $derived(ideas[at] as IdeaView | undefined);
  const left = $derived(Math.max(0, ideas.length - 1 - at));
  const done = $derived(ideas.length > 0 && at >= ideas.length);
  $effect(() => {
    showing = !!idea;
  });

  // While a look runs, the card says so and reads again every few seconds, a few minutes at most.
  onMount(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let mounted = true;
    const read = async () => {
      try {
        const v = await loadIdeas();
        if (!mounted) return;
        ideas = v.ideas;
        looking = v.looking && !v.ideas.length;
        if (v.looking && tries++ < 60) timer = setTimeout(read, 4000);
      } catch {
        // No ideas is a Home without the card, never an error on it.
      } finally {
        if (mounted) loaded = true;
      }
    };
    void read();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  });

  async function start(i: IdeaView) {
    if (busy) return;
    busy = true;
    try {
      if (i.start.kind === 'make') {
        await startChat(i.start.ask, makeIdeaContext(i.id));
        return;
      }
      if (i.needs.length) {
        const on = await runSave(() => turnOn(i.needs), toast);
        if (!on) return;
        const needs = i.needs;
        toast(`Turned on ${i.needsSaid.map((n) => `"${n}"`).join(' and ')}.`, async () => {
          await runUndo(() => turnOff(needs), toast);
        });
      }
      if (i.start.kind === 'chat') {
        if (!(await startChat(i.start.ask, ideaContext(i.id)))) return;
      } else await goto(IDEA_PLACE[i.start.kind]);
      await runSave(() => answerIdea(i.id, 'started'), toast);
    } finally {
      busy = false;
    }
  }

  /** Not for me, or Already sorted on a guess: never offered again, with Undo. */
  async function setAside(i: IdeaView) {
    const was = ideas.indexOf(i);
    const ok = await runSave(() => answerIdea(i.id, i.guess ? 'sorted' : 'not-for-me'), toast);
    if (!ok) return;
    ideas = ideas.filter((x) => x.id !== i.id);
    toast(i.guess ? 'Marked as sorted.' : 'Uuli will not suggest that again.', async () => {
      const back = await runUndo(() => unanswerIdea(i.id), toast);
      if (!back) return;
      ideas = [...ideas.slice(0, was), i, ...ideas.slice(was)];
      at = was;
    });
  }
</script>

{#if idea}
  <section aria-label="Uuli's ideas" class="flex flex-col gap-3.5">
    <div class="relative {left ? 'pb-3' : ''}">
      <!-- The ideas still to come, peeking under the one shown. -->
      {#if left >= 2}
        <div
          class="bg-surface-card border-border-subtle absolute inset-x-8 bottom-0 h-12 rounded-16 border opacity-50"
          aria-hidden="true"
        ></div>
      {/if}
      {#if left >= 1}
        <div
          class="bg-surface-card border-border-subtle absolute inset-x-4 bottom-1.5 h-12 rounded-16 border opacity-80"
          aria-hidden="true"
        ></div>
      {/if}
      {#key idea.id}
        <article
          class="from-surface-card-hover to-surface-card border-border-control relative flex flex-col gap-4 rounded-16 border bg-linear-to-br p-5 shadow-1"
          in:land
        >
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span class="text-accent-label text-small flex items-center gap-2 font-semibold">
              <Icon name="sparkle" size={16} />
              {counterLine(at, ideas.length)}
            </span>
            {#if idea.bucket}
              <span
                class="text-content-secondary border-border-control text-caption max-w-full truncate rounded-full border px-2.5 py-0.5"
              >
                {idea.bucket}
              </span>
            {/if}
          </div>

          <h2 class="text-title font-semibold text-balance wrap-anywhere">{idea.title}</h2>

          <div class="flex flex-wrap items-center gap-4">
            {#if idea.fact}
              <div
                class="border-border-control flex max-w-full flex-col border-e pe-4 wrap-anywhere"
              >
                <span class="font-display text-accent-label text-level-1 leading-none font-bold">
                  {idea.fact.value}
                </span>
                <span class="text-content-secondary text-caption mt-1">{idea.fact.label}</span>
              </div>
            {/if}
            <div class="flex min-w-0 flex-1 basis-48 flex-col gap-1.5">
              <p class="text-content-secondary text-body">{idea.why}</p>
              <p class="text-body">{idea.does}</p>
            </div>
          </div>

          {#if idea.needs.length}
            <p
              class="bg-surface-inset text-content-secondary text-small flex items-start gap-2 rounded-10 px-3 py-2"
            >
              <Icon name="info" size={15} class="mt-0.5 shrink-0" />
              <span>{needsLine(idea)}</span>
            </p>
          {/if}

          <div
            class="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3"
          >
            <div class="flex min-w-0 flex-wrap items-center gap-3">
              <Button
                class="max-w-full whitespace-normal! h-auto! min-h-8 py-1.5 wrap-anywhere"
                variant={filled ? 'primary' : 'secondary'}
                {busy}
                onclick={() => void start(idea)}
              >
                {startWords(idea)}
              </Button>
              {#if besideStart(idea)}
                <span class="text-content-muted text-small">{besideStart(idea)}</span>
              {/if}
            </div>
            <div class="ms-auto flex flex-wrap items-center gap-1">
              <Button variant="quiet" onclick={() => void setAside(idea)}>
                {idea.guess ? 'Already sorted' : 'Not for me'}
              </Button>
              <Button variant="secondary" onclick={() => (at += 1)}>
                Next idea <Icon name="arrow-right" size={15} />
              </Button>
            </div>
          </div>
        </article>
      {/key}
    </div>

    {#if ideas.length > 1}
      <div class="flex justify-center gap-1.5" aria-hidden="true">
        {#each ideas as i, n (i.id)}
          <span
            class="h-1.5 rounded-full transition-all duration-200 {n === at
              ? 'bg-accent-label w-4.5'
              : n < at
                ? 'bg-content-muted w-1.5'
                : 'bg-content-disabled w-1.5'}"
          ></span>
        {/each}
      </div>
    {/if}
  </section>
{:else if done}
  <section
    aria-label="Uuli's ideas"
    class="border-border-control flex flex-wrap items-center justify-between gap-3 rounded-16 border border-dashed px-7 py-5"
    in:land
  >
    <div class="flex flex-col gap-1">
      <p class="text-reading font-semibold">{IDEAS_DONE.title}</p>
      <p class="text-content-secondary text-body">{IDEAS_DONE.line}</p>
    </div>
    <Button variant="secondary" onclick={() => (at = 0)}>{IDEAS_DONE.again}</Button>
  </section>
{:else if looking}
  <section
    aria-label="Uuli's ideas"
    class="border-border-control text-content-secondary text-body flex items-center gap-3 rounded-16 border border-dashed px-7 py-5"
    aria-live="polite"
  >
    <span class="flex gap-1" aria-hidden="true">
      {#each [0, 1, 2] as d (d)}
        <span class="think-dot bg-accent size-1.5 rounded-full" style:animation-delay="{d * 160}ms"
        ></span>
      {/each}
    </span>
    {IDEAS_LOOKING}
  </section>
{:else if loaded}
  {@render empty?.()}
{/if}
