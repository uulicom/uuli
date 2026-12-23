<script lang="ts">
  import { dateWords } from '@uuli/contract';
  import { ms } from '#lib/ui/motion.ts';
  import { slide } from 'svelte/transition';
  import { onMount } from 'svelte';
  import {
    api,
    CORRECTION_NOT_SAVED,
    READ_FAILED,
    type MirrorInsight,
    type MirrorView
  } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Page from '#lib/ui/Page.svelte';
  import { NO_AI } from '#lib/no-ai.ts';
  import NoAI from '#lib/chats/NoAI.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import NotRight from '#lib/truth/NotRight.svelte';
  import { undoTruth } from '#lib/truth/fix.ts';

  /**
   * The Mirror: five things your world says about you that you might not see.
   * Shows the last look, and "Look again" asks your AI for new angles. Each insight is a claim
   * found again look after look by what it is about, so "That's wrong" holds across looks: what you corrected moves to its own
   * group, with your words, until you reopen it. Your words also reach every later chat and look.
   */
  let insights = $state<MirrorInsight[]>([]);
  let corrected = $state<MirrorView['corrected']>([]);
  let createdAt = $state<string | null>(null);
  let toldSince = $state(0);
  let looking = $state(false);
  let loaded = $state(false);
  let hasAI = $state(false);
  let error = $state('');
  /** The open insight, by its id. */
  let open = $state<string | null>(null);
  /** The insight whose "That's wrong" field is open, and what is typed in it. */
  let saving = $state(false);

  /** The insights still held: a corrected one shows under "You corrected" instead. */
  const held = $derived(insights.filter((i) => i.status !== 'corrected'));

  function show(view: MirrorView) {
    insights = view.insights;
    corrected = view.corrected;
    createdAt = view.createdAt;
    toldSince = view.toldSince;
  }

  let limit = $state<Awaited<ReturnType<typeof api.mirror>>['limit']>();

  async function load() {
    try {
      const result = await api.mirror();
      show(result.mirror);
      limit = result.limit;
      loaded = true;
    } catch {
      error = READ_FAILED;
    }
  }
  onMount(load);

  async function look() {
    looking = true;
    error = '';
    try {
      const r = await fetch('/api/mirror', { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        error = j.error ?? 'Your AI did not answer just now.';
        // A Forget or permission change may have happened during the request.
        await load();
        return;
      }
      show(j.mirror);
      open = null;
    } catch {
      error = READ_FAILED;
    } finally {
      looking = false;
    }
  }

  /** "Reopen": Undo on the change that replaced it, then the card shows the Mirror as it now is. */
  async function reopen(c: MirrorView['corrected'][number]) {
    saving = true;
    try {
      if (!c.change || !(await undoTruth(c.change))) return toast(CORRECTION_NOT_SAVED);
      show((await api.mirror()).mirror);
    } catch {
      toast(CORRECTION_NOT_SAVED);
    } finally {
      saving = false;
    }
  }

  /** How sure, in words. */
  const SURE: Record<MirrorInsight['confidence'], string> = {
    high: 'High confidence',
    medium: 'Medium confidence',
    low: 'A guess'
  };
</script>

<Page
  title="The Mirror"
  lede="See patterns in what Uuli knows about you. Look again for new angles."
>
  {#snippet actions()}
    {#if loaded && !limit}
      <Button
        size="sm"
        busy={looking}
        variant={insights.length || !loaded ? 'secondary' : 'primary'}
        onclick={look}
      >
        {#if insights.length && !looking}<Icon name="refresh" size={14} />{/if}
        {insights.length ? 'Look again' : 'What do you see in me?'}
      </Button>
    {/if}
  {/snippet}

  <div class="flex flex-col gap-3">
    {#if limit}
      <p class="card text-content-secondary text-body px-4 py-3">
        {#if limit === 'primary'}
          <NoAI />
        {:else}
          The Mirror needs full text to look for patterns in your saved information.
          <a class="text-accent-label underline underline-offset-2" href={'/settings#' + limit}>
            Review access
          </a>
        {/if}
      </p>
    {/if}
    {#if looking}
      <p
        class="settle-in text-content-secondary text-small flex items-center gap-2.5"
        role="status"
      >
        <span class="flex gap-1" aria-hidden="true">
          {#each [0, 1, 2] as d (d)}
            <span
              class="think-dot bg-accent size-1.5 rounded-full"
              style:animation-delay="{d * 160}ms"
            ></span>
          {/each}
        </span>
        Looking at the patterns underneath. This takes about a minute.
      </p>
    {/if}
    {#if error && !limit}<p class="text-status-danger-label text-small" role="alert">
        {#if error === NO_AI}<NoAI />{:else}{error}{/if}
      </p>{/if}

    {#if insights.length}
      <ol class="flex flex-col gap-3">
        {#each held as i, n (i.id)}
          <li class="card in-turn" style:--i={n * 2}>
            <button
              type="button"
              class="hover:bg-surface-card-hover ease-out-soft flex w-full items-start gap-3.5 rounded-14 px-4 py-3.5 text-start transition-colors duration-(--motion-fast)"
              aria-expanded={open === i.id}
              onclick={() => (open = open === i.id ? null : i.id)}
            >
              <span
                class="font-display text-content-muted text-heading w-4 shrink-0 font-semibold tabular-nums"
                aria-hidden="true"
              >
                {n + 1}
              </span>
              <span class="min-w-0 flex-1">
                <span class="text-body block font-semibold">{i.question ?? i.claim}</span>
                {#if i.question}
                  <span class="text-content-muted text-small mt-1 block">A guess: {i.claim}</span>
                {/if}
                <span class="text-content-secondary text-small mt-1 block">{i.because}</span>
                <span
                  class="text-caption mt-2.5 inline-block rounded-full px-2 py-0.5 font-medium {i.confidence ===
                  'high'
                    ? 'bg-accent-surface text-accent-label'
                    : 'bg-surface-inset text-content-muted'}"
                >
                  {SURE[i.confidence]}
                </span>
              </span>
              <Icon
                name="chevron-right"
                size={16}
                class="text-content-muted mt-0.5 ease-out-soft transition-[rotate] duration-(--motion-fast) {open ===
                i.id
                  ? 'rotate-90'
                  : 'rtl:rotate-180'}"
              />
            </button>
            {#if open === i.id}
              <div
                transition:slide={{ duration: ms(200) }}
                class="border-border-subtle ms-[2.875rem] me-4 flex flex-col gap-3 border-t py-3"
              >
                <ul class="flex flex-col gap-2" aria-label="What this rests on">
                  {#each i.evidence as e, k (k)}
                    <li class="flex flex-col gap-x-3 gap-y-0.5 sm:flex-row sm:items-baseline">
                      <span class="text-content-muted text-caption shrink-0 font-medium sm:w-28">
                        {e.source}
                      </span>
                      <span class="copyable text-content-secondary text-small min-w-0 flex-1">
                        {e.detail}
                      </span>
                    </li>
                  {/each}
                </ul>
                <NotRight
                  query={i.claimId ? { claim: i.claimId } : { handle: i.id }}
                  label="That's wrong"
                  about={`the insight "${i.claim}"`}
                />
              </div>
            {/if}
          </li>
        {/each}
      </ol>
      {#if createdAt}
        <p class="text-content-muted text-caption">
          Looked {dateWords(createdAt)}. Open one to see what it rests on.
          {#if toldSince}
            You told Uuli {toldSince === 1 ? 'one thing' : `${toldSince} things`} since, which this look
            could not use. Look again to use {toldSince === 1 ? 'it' : 'them'}.
          {/if}
        </p>
      {/if}
    {:else if loaded && !looking && !limit}
      <Empty icon="sparkle" title="Uuli has not looked yet.">
        Ask, and your AI reads the patterns in what Uuli knows and tells you five things it sees. It
        takes about a minute.
      </Empty>
    {/if}
    {#if corrected.length}
      <h3 class="text-body mt-2 font-semibold">You corrected</h3>
      <ul class="flex flex-col gap-3">
        {#each corrected as c (c.id)}
          <li class="card flex flex-col gap-2 px-4 py-3.5">
            <p class="text-content-secondary text-body">{c.claim}</p>
            {#if c.yourWords}
              <p
                class="copyable bg-accent-surface text-body ms-auto w-fit max-w-[92%] rounded-12 rounded-se-4 px-3 py-1.5"
              >
                {c.yourWords}
              </p>
            {/if}
            <div class="flex items-center justify-between gap-3">
              <p class="text-content-muted text-caption">
                {c.yourWords ? 'You told Uuli' : 'You said this is wrong'}
              </p>
              <Button variant="quiet" size="sm" disabled={saving} onclick={() => reopen(c)}>
                Reopen
              </Button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</Page>
