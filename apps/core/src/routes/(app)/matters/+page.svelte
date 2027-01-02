<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { flip } from 'svelte/animate';
  import { slide } from 'svelte/transition';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import CareRow from '#lib/cares/CareRow.svelte';
  import { addCare, AREAS, loadCares, type Care, type LeveledCare } from '#lib/cares/cares.ts';
  import QuestionCard from '#lib/cares/QuestionCard.svelte';
  import { TOLD } from '#lib/cares/told-words.ts';
  import WhatYouTold from '#lib/cares/WhatYouTold.svelte';
  import { api, CORRECTION_NOT_SAVED, READ_FAILED, type ToldRow } from '#lib/api.ts';
  import { forgetAnswers } from '#lib/knowyou/questions.ts';
  import { loadLessons, unlearn, type Lesson } from '#lib/lessons/requests.ts';
  import AiHears from '#lib/matters/AiHears.svelte';
  import { contactNames, heardOf, personModel, type Heard } from '#lib/matters/ai-hears.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import SayIt from '#lib/cares/SayIt.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Count from '#lib/ui/Count.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import { FLIP, ms, receive, send, settle, smoothHeight } from '#lib/ui/motion.ts';
  import Page from '#lib/ui/Page.svelte';
  import Section from '#lib/ui/Section.svelte';
  import ShowLine from '#lib/ui/ShowLine.svelte';

  /**
   * What matters (docs/decisions/2026-11-25_what-you-care-about.md). It answers
   * one question: what does Uuli think I care about, and is it right? The first line says how
   * many things Uuli is sure of and how many it wants to check. Then the questions, one at a
   * time, then every care by the part of a good day it belongs to, each with what Uuli saw and
   * how sure it is. The person is the authority: a yes or their own words win over any score,
   * a no takes a care away for good, and they can add anything in their own words.
   *
   * What the person told Uuli (the lines a chat learned and their corrections) sits after "How
   * Uuli will work with you", so one page answers what Uuli thinks of them. At its foot, what the
   * user's AI hears about them when it asks Uuli who they are, with That's wrong on each line.
   *
   * What Uuli is still only watching (a score under 50) is never listed, only counted.
   * After the first reveal the person lands here (`?first`), with one line saying why.
   */
  let cares = $state<LeveledCare[]>([]);
  let questions = $state<Care[]>([]);
  /**
   * The cares could not be read. A failed reload keeps the cares already shown, without counts:
   * a section whose read failed shows no count, since the list may have changed.
   */
  let caresFailed = $state(false);
  let loaded = $state(false);
  /** The care that just landed (added, or answered in the card): its row wears the ring once. */
  let fresh = $state('');

  const first = $derived(page.url.searchParams.has('first'));

  $effect(() => settle());

  /** What Uuli learned this week from the person's edits, Undos and answers. */
  let lessons = $state<Lesson[]>([]);
  /**
   * The lessons from before this week that Uuli still goes by: a lesson acts with no time limit,
   * so they stay one quiet line under this week's, open on Show, each with Not right.
   */
  let older = $state<Lesson[]>([]);
  let olderOpen = $state(false);
  /** The lessons could not be read, so the section says so instead of showing none. */
  let lessonsFailed = $state(false);
  const learnedCount = $derived(lessons.filter((l) => l.status === 'active').length);

  /** What you told Uuli: its rows, and whether they could not be read. */
  let toldRows = $state<ToldRow[]>([]);
  let toldFailed = $state(false);

  /** What your AI hears about you: null until the first read. */
  let heard = $state<Heard | null>(null);

  async function load() {
    const [got, learned, told, model, names] = await Promise.all([
      loadCares(),
      loadLessons(),
      api.learned().catch(() => null),
      personModel(),
      contactNames()
    ]);
    if (got) ({ cares, questions } = got);
    caresFailed = !got;
    lessons = learned?.lessons ?? [];
    older = learned?.older ?? [];
    lessonsFailed = !learned;
    toldRows = told?.rows ?? [];
    toldFailed = !told;
    heard = heardOf(model, names);
    loaded = true;
  }

  /** "Not right": the lesson stops. A rested question is asked again instead. */
  async function takeBack(l: Lesson) {
    if (!(await unlearn(l.id))) {
      toast(CORRECTION_NOT_SAVED);
      return;
    }
    await load();
    toast(l.kind === 'question' ? 'Uuli will ask again.' : 'Taken back. Uuli will not go by it.');
  }
  $effect(() => void load());

  const sure = $derived(cares.filter((c) => c.level === 'sure'));
  const asking = $derived(cares.filter((c) => c.level === 'asking'));
  const watching = $derived(cares.filter((c) => c.level === 'watching').length);
  /** The question card asks these, so their rows wait until they are answered. */
  const inCard = $derived(new Set(questions.map((q) => q.id)));
  const groups = $derived(
    AREAS.map((a) => ({
      ...a,
      rows: cares.filter(
        (c) =>
          c.area === a.id && c.by !== 'questions' && c.level !== 'watching' && !inCard.has(c.id)
      )
    })).filter((g) => g.rows.length)
  );
  /**
   * How Uuli will work with you: the lines the person's answers to Uuli's questions formed. Each
   * says what Uuli will do. Never a type or a score.
   */
  const how = $derived(cares.filter((c) => c.by === 'questions' && c.level !== 'watching'));
  /** "Start over" asks twice: it takes every answer back. */
  let armed = $state(false);
  let disarm: ReturnType<typeof setTimeout> | undefined;
  async function startOver() {
    if (!armed) {
      armed = true;
      disarm = setTimeout(() => (armed = false), 4000);
      return;
    }
    clearTimeout(disarm);
    armed = false;
    if (!(await forgetAnswers())) {
      toast(CORRECTION_NOT_SAVED);
      return;
    }
    await load();
    toast('Started over. Uuli will ask again on Home.');
  }
  const things = (n: number) => (n === 1 ? 'thing' : 'things');

  /** An answer in the card: read again, and mark the row the care was carried to. */
  async function answered() {
    const asked = questions[0]?.id ?? '';
    await load();
    if (asked && !inCard.has(asked)) fresh = asked;
  }

  async function add(text: string) {
    const r = await addCare(text, load);
    if ('message' in r) return r.message;
    if ('care' in r) fresh = r.care.id;
    return null;
  }
</script>

<!-- One lesson: its line, its reason, and Not right (Ask again for a rested question). -->
{#snippet lessonRow(l: Lesson)}
  {const gone = $derived(l.status === 'undone')}
  <div class="row flex items-start gap-3 px-2.5 py-2">
    <div class="min-w-0 flex-1">
      <p class="text-body font-medium {gone ? 'text-content-muted line-through' : ''}">
        {l.text}
      </p>
      {#if l.why}<p class="text-content-muted text-small mt-0.5">{l.why}</p>{/if}
    </div>
    {#if gone}
      <span class="text-content-muted text-caption flex h-7 shrink-0 items-center">
        Taken back
      </span>
    {:else}
      <Button size="sm" variant="quiet" onclick={() => takeBack(l)}>
        {l.kind === 'question' ? 'Ask again' : 'Not right'}
      </Button>
    {/if}
  </div>
{/snippet}

<Page title="What matters">
  {#snippet lede()}
    <p aria-live="polite">
      {#if !loaded}
        &nbsp;
      {:else}
        {#if first}Here's what Uuli thinks matters to you. Fix anything that's off.{/if}
        <!-- While the cares cannot be read, nothing is said about them: none read would say
             "still learning", and a reload that failed would count cares that may have changed. -->
        {#if caresFailed}{:else if sure.length && asking.length}
          Uuli is sure of <Count value={sure.length} />
          {things(sure.length)} and has <Count value={asking.length} /> to check with you.
        {:else if sure.length}
          Uuli is sure of <Count value={sure.length} />
          {things(sure.length)} and has nothing to check right now.
        {:else if asking.length}
          Uuli has <Count value={asking.length} />
          {things(asking.length)} to check with you.
        {:else}
          Uuli is still learning what matters to you. You can tell it yourself, below.
        {/if}
        {#if learnedCount}
          It learned <Count value={learnedCount} />
          {things(learnedCount)} from you this week.
        {/if}
      {/if}
    </p>
  {/snippet}
  {#snippet actions()}
    {#if first}
      <Button variant="secondary" onclick={() => goto('/home')}>Go to Home</Button>
    {/if}
  {/snippet}

  {#if questions.length}
    <Section
      title={questions.length === 1 ? 'A quick question' : 'Quick questions'}
      count={questions.length > 1 && !caresFailed ? questions.length : undefined}
      about="One tap each. Your answer wins over anything Uuli guessed."
    >
      <QuestionCard {questions} lit onchange={answered} />
    </Section>
  {/if}

  <div {@attach fromAction(smoothHeight)}>
    <div class="flex flex-col gap-7">
      {#if how.length}
        <Section
          title="How Uuli will work with you"
          count={caresFailed ? undefined : how.length}
          about="From your answers to Uuli's questions. Fix any line that is off."
        >
          {#snippet actions()}
            <Button
              size="sm"
              variant="quiet"
              title="Takes back every answer, and these lines with them"
              onclick={startOver}
            >
              {armed ? 'Click again to start over' : 'Start over'}
            </Button>
          {/snippet}
          <div class="card flex flex-col p-1.5">
            {#each how as c (c.id)}
              <div animate:flip={FLIP} in:receive={{ key: c.id }} out:send={{ key: c.id }}>
                <CareRow {c} fresh={fresh === c.id} onchange={load} />
              </div>
            {/each}
          </div>
        </Section>
      {/if}
      {#if toldRows.length || toldFailed}
        <Section
          title={TOLD.heading}
          count={toldFailed ? undefined : toldRows.length}
          about="From your chats and your corrections. Uuli goes by these in its chats; an AI you connect hears your corrections and the lines you mark {TOLD.thatsMe}."
        >
          <WhatYouTold rows={toldRows} failed={toldFailed} onchange={load} />
        </Section>
      {/if}
      {#if caresFailed}
        <p class="text-status-danger-label text-small" role="alert">{READ_FAILED}</p>
      {/if}
      {#each groups as g (g.id)}
        <div animate:flip={FLIP}>
          <Section title={g.name} count={caresFailed ? undefined : g.rows.length}>
            <div class="card flex flex-col p-1.5">
              {#each g.rows as c (c.id)}
                <div animate:flip={FLIP} in:receive={{ key: c.id }} out:send={{ key: c.id }}>
                  <CareRow {c} fresh={fresh === c.id} onchange={load} />
                </div>
              {/each}
            </div>
          </Section>
        </div>
      {/each}

      <!-- Only when every list came back and all are empty: a list not read may hold something. -->
      {#if loaded && !caresFailed && !toldFailed && !lessonsFailed && !groups.length && !how.length && !questions.length && !toldRows.length && !lessons.length && !older.length}
        <Empty icon="heart" title="Nothing here yet.">
          As Uuli notes your days, what you make time for shows up here: the people you answer
          first, the hours you keep free, the work and the things you love.
        </Empty>
      {/if}
    </div>
  </div>

  <Section
    title="Tell Uuli what matters to you"
    about="Say it in your own words. Uuli takes your word for it."
  >
    <SayIt
      label="Something that matters to you"
      placeholder="“Dinner with the kids comes before work”"
      action="Add"
      primary={loaded && !questions.length}
      onsave={add}
    />
  </Section>

  {#if lessons.length || older.length || lessonsFailed}
    <Section
      id="learned"
      title="Learned this week"
      count={learnedCount || undefined}
      about="From your edits, Undos and answers. Never from words in someone else's message."
    >
      {#if lessonsFailed}
        <p class="text-status-danger-label text-small" role="alert">{READ_FAILED}</p>
      {:else}
        <div class="flex flex-col gap-2">
          {#if lessons.length}
            <div class="card flex flex-col p-1.5">
              {#each lessons as l (l.id)}
                <div animate:flip={FLIP}>{@render lessonRow(l)}</div>
              {/each}
            </div>
          {:else}
            <p class="text-content-muted text-small">Nothing new this week.</p>
          {/if}
          {#if older.length}
            <!-- One quiet line, shut until asked for, as Home's lines for what can wait. -->
            <ShowLine open={olderOpen} onclick={() => (olderOpen = !olderOpen)}>
              Older, still followed.
            </ShowLine>
            {#if olderOpen}
              <div class="card flex flex-col p-1.5" transition:slide={{ duration: ms(200) }}>
                {#each older as l (l.id)}
                  <div animate:flip={FLIP}>{@render lessonRow(l)}</div>
                {/each}
              </div>
            {/if}
          {/if}
        </div>
      {/if}
    </Section>
  {/if}

  {#if watching}
    <p class="text-content-muted text-small">
      Uuli is still watching {watching} other {things(watching)}. It will ask once it has seen
      enough.
    </p>
  {/if}

  {#if heard}
    <AiHears {heard} onchange={load} />
  {/if}
</Page>
