<script lang="ts">
  import { BUCKETS, type Observation, type Reveal } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { api } from '#lib/api.ts';
  import { cannotSee, type MailState } from '#lib/cannot-see.ts';
  import { fellBackLine } from '#lib/flow/run-words.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import BucketGlyph from '#lib/buckets/BucketGlyph.svelte';
  import Face from '#lib/people/Face.svelte';
  import type { RevealPeople } from '#lib/people/types.ts';
  import type { RevealBuckets } from '#lib/reveal/buckets.ts';
  import { peopleLine } from '#lib/people/words.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { attentionWords, things, type ChapterView } from './chapters.ts';
  import RevealAnswer from './RevealAnswer.svelte';
  import { fixes, lineText, loadFixes } from './fixes.svelte.ts';
  import RevealQuestion from './RevealQuestion.svelte';
  import RevealWrong from './RevealWrong.svelte';
  import NotRight from '#lib/truth/NotRight.svelte';
  import SourceGlyph from './SourceGlyph.svelte';
  import { SOURCE_LABEL, distinctSources, readHeroes } from './sources.ts';

  /**
   * Where the reveal comes to rest: everything Uuli just said, on one page the
   * person can read at their own speed, and the two ways forward. Nothing here
   * is new, so nothing here performs: it rises in once and then holds still.
   *
   * A reveal told in chapters rests on its chapters instead: one large card
   * each, strongest first, with the claim that stands for it and how much is
   * inside. Opening one is how the person reaches everything that was found
   * and not said.
   *
   * When the owner has named people in Photos, one more card sits under the
   * chapters: "Your people", which opens the page where they say who each is.
   */
  let {
    reveal,
    chapters = [],
    returning = undefined,
    answered = undefined,
    helped = false,
    onanswer,
    onhelp,
    onexplore,
    onroast,
    onconnect,
    onreplay,
    onopen = undefined,
    people = undefined,
    onpeople = undefined,
    buckets = undefined,
    onbuckets = undefined
  }: {
    reveal: Reveal;
    /** The reveal's chapters, read by the player. Empty: an older reveal, shown by bucket. */
    chapters?: ChapterView[];
    /** The chapter the person has just come back from: it takes focus, and nothing re-enters slowly. */
    returning?: string;
    onopen?: (chapter: number) => void;
    /** The people the owner named in Photos, when there are any. */
    people?: RevealPeople;
    onpeople?: () => void;
    /** The parts of their life: a card under the people that opens Your buckets. */
    buckets?: RevealBuckets;
    onbuckets?: () => void;
    answered?: string;
    helped?: boolean;
    onanswer: (text: string) => void;
    onhelp: () => void;
    onexplore: () => void;
    onroast: () => void;
    onconnect: () => void;
    onreplay: () => void;
  } = $props();

  // The first sentence is who you are; the rest is colour. They are set differently. Read through
  // the truth layer, a sentence whose lines no longer stand is gone, and what the user told Uuli
  // shows in its place.
  const sentences = $derived(
    fixes.headline.length
      ? fixes.headline
      : reveal.headline
          .split(/(?<=[.!?])\s+/)
          .filter(Boolean)
          .map((text) => ({ text, told: false }))
  );

  /** Your buckets, each with what sits inside it, so the two stay together on the card. */
  const bucketGroups = $derived.by(() => {
    const out: NonNullable<typeof buckets>['items'][] = [];
    for (const b of buckets?.items.slice(0, 8) ?? []) {
      if (b.inside && out.length) out[out.length - 1].push(b);
      else out.push([b]);
    }
    return out;
  });

  /** The observations under their buckets, in the buckets' own order, empty buckets left out. */
  const groups = $derived.by(() => {
    const out: { name: string; items: Observation[] }[] = [];
    for (const bucket of BUCKETS) {
      const items = reveal.observations.filter((o) => o.bucket === bucket.slug);
      if (items.length) out.push({ name: bucket.name, items });
    }
    return out;
  });

  let cards: HTMLButtonElement[] = $state([]);
  /** The Mail switch as it is now, so the line on what Uuli cannot see is true (`cannotSee`). */
  let mail = $state<MailState>({ on: false });
  onMount(() => {
    void loadFixes();
    api
      .sources()
      .then((s) => (mail = { on: s.saved?.deep?.mail === true }))
      .catch(() => {});
    if (returning === undefined) return;
    cards[chapters.findIndex((c) => c.id === returning)]?.focus({ preventScroll: false });
  });

  const facts = $derived([
    `${reveal.stats.items.toLocaleString('en-US')} things read`,
    `${reveal.stats.sources} sources`,
    `${(reveal.stats.ms / 1000).toFixed(1)} seconds`
  ]);
</script>

<div class="summary" class:returning={returning !== undefined}>
  <section class="who" aria-labelledby="rv-who">
    <p class="rv-eyebrow tag rv-a-fade" style:--d="500ms">
      {reveal.name ? `${reveal.name}, as Uuli sees you` : 'You, as Uuli sees you'}
    </p>
    {#snippet said(part: { text: string; told: boolean })}
      {#if part.told}<span class="told">
          <span class="toldtag">You corrected</span>
          {part.text}
        </span>{:else}{part.text}{/if}
    {/snippet}
    <h1 id="rv-who" class="rv-a-rise" style:--d="250ms">
      {#if sentences[0]}{@render said(sentences[0])}{/if}
    </h1>
    {#if sentences.length > 1}
      <p class="more rv-a-rise" style:--d="400ms">
        {#each sentences.slice(1) as part, i (i)}{i ? ' ' : ''}{@render said(part)}{/each}
      </p>
    {/if}
    <!-- Each headline sentence is a claim of its own: ticking one marks it wrong by id. -->
    <div class="rv-a-fade" style:--d="450ms">
      <NotRight
        query={{ rendering: 'reveal:headline' }}
        label="That's wrong"
        about="what Uuli says about you"
        onsaved={() => void loadFixes()}
        onundone={() => void loadFixes()}
      />
    </div>
    <ul class="facts rv-a-rise" style:--d="550ms">
      {#each facts as fact (fact)}<li>{fact}</li>{/each}
    </ul>
    <div class="actions rv-a-rise" style:--d="700ms">
      <button type="button" class="primary" onclick={onexplore}>
        Go Home
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5 12h14m-5.5-6 6 6-6 6"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button type="button" class="quiet" onclick={onroast}>Continue to Roast Me</button>
    </div>
    <button type="button" class="replay rv-a-fade" style:--d="1100ms" onclick={onreplay}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4.5v4.5h4.5"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      Play it again
    </button>
    <div class="text-small flex flex-wrap items-center justify-center gap-3">
      <span class="text-content-secondary">Make Uuli yours</span>
      <a class="text-accent-label hover:underline" href="/settings#writing">Personalize drafts</a>
      <a class="text-accent-label hover:underline" href="/settings#learns">
        Choose what to remember
      </a>
    </div>
    <button type="button" class="replay" onclick={onconnect}>Connect your AI</button>
    <!-- What Uuli cannot see, and, when the AI picked could not be reached, that Uuli wrote this. -->
    <p class="limits rv-a-fade" style:--d="1200ms">
      {reveal.fellBack ? `${fellBackLine(platform.words)} ` : ''}{cannotSee(platform.words, mail)}
    </p>
  </section>

  <section class="what" aria-label="What Uuli noticed">
    {#if chapters.length}
      <div class="lead rv-a-fade" style:--d="400ms">
        <h2 class="rv-eyebrow">
          {chapters.length} chapters, {things(reveal.observations.length)} noticed
        </h2>
        <p>Open one to see everything inside</p>
      </div>
      <ol class="chapters">
        {#each chapters as chapter, i (chapter.id)}
          {@const words = attentionWords(chapter.attention)}
          <li class="rv-a-rise" style:--d="{450 + i * 80}ms">
            <button type="button" class="chapter" bind:this={cards[i]} onclick={() => onopen?.(i)}>
              <span class="top">
                <span class="title">{chapter.title}</span>
                <span class="count">
                  {things(chapter.observations.length)}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M5 12h14m-5.5-6 6 6-6 6"
                      stroke="currentColor"
                      stroke-width="2.2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </span>
              </span>
              <span class="strongest">{lineText(chapter.lead)}</span>
              {#if words}
                <span class="measure">
                  <span class="rv-share" style:--share={chapter.attention} aria-hidden="true"
                  ></span>
                  <span>{words}</span>
                </span>
              {/if}
            </button>
          </li>
        {/each}
      </ol>
    {:else}
      <div class="groups">
        {#each groups as group, g (group.name)}
          <div class="group rv-a-rise" style:--d="{450 + g * 90}ms">
            <h2 class="rv-eyebrow">{group.name}</h2>
            <ul>
              {#each group.items as o (o.id)}
                {@const sources = distinctSources(o.evidence)}
                {@const hero = readHeroes(o.highlights)[0]}
                <li class="card">
                  <p class="claim">{o.claim}</p>
                  <RevealQuestion observation={o} />
                  <RevealWrong observation={o} />
                  <div class="foot">
                    <span class="chain" class:joined={sources.length > 1}>
                      {#each sources as source (source)}
                        <span class="mark"><SourceGlyph {source} size={14} /></span>
                      {/each}
                    </span>
                    <span class="names">
                      {sources.map((s) => SOURCE_LABEL[s]).join(' + ')}{sources.length > 1
                        ? ' agree'
                        : ''}
                    </span>
                    {#if hero}
                      <span class="num rv-bands">
                        {hero.figure}{hero.unit ? ` ${hero.unit}` : ''}
                      </span>
                    {/if}
                  </div>
                </li>
              {/each}
            </ul>
          </div>
        {/each}
      </div>
    {/if}

    {#if people?.people.length}
      {@const told = people.people.filter((p) => p.relationship).length}
      <button type="button" class="people rv-a-rise" style:--d="900ms" onclick={onpeople}>
        <span class="faces" aria-hidden="true">
          {#each people.people.slice(0, 5) as person (person.id)}
            <span class="face"><Face src={people.face(person)} name={person.name} /></span>
          {/each}
        </span>
        <span class="about">
          <span class="rv-eyebrow">Your people</span>
          <span class="line">{peopleLine(people.people.length)}</span>
        </span>
        <span class="count">
          {told === 0
            ? 'Say who they are'
            : told === people.people.length
              ? 'See them'
              : `${told} of ${people.people.length} told`}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M5 12h14m-5.5-6 6 6-6 6"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </span>
      </button>
    {/if}

    {#if buckets && (buckets.naming || buckets.items.length)}
      <button type="button" class="buckets rv-a-rise" style:--d="1000ms" onclick={onbuckets}>
        <span class="top">
          <span class="rv-eyebrow">Your buckets</span>
          {#if buckets.items.length}
            <span class="count">
              Keep the right ones
              <Icon name="arrow-right" size={14} stroke={2.2} />
            </span>
          {/if}
        </span>
        {#if buckets.items.length}
          <span class="line">
            {buckets.items.length === 1
              ? 'One part of your life, as Uuli sees it'
              : `${buckets.items.length} parts of your life, as Uuli sees them`}
          </span>
          <span class="rows">
            {#each bucketGroups as group (group[0].name)}
              <span class="family">
                {#each group as b (b.name)}
                  <span class="bucket" class:inside={b.inside}>
                    <BucketGlyph kind={b.kind} size={b.inside ? 24 : 32} />
                    <span class="words">
                      <span class="name">{b.name}</span>
                      {#if b.holds.length}<span class="holds">{b.holds.join(' · ')}</span>{/if}
                    </span>
                  </span>
                {/each}
              </span>
            {/each}
          </span>
        {:else}
          <span class="line naming">
            Your AI is naming the parts of your life
            <span class="dots" aria-hidden="true">
              {#each [0, 1, 2] as i (i)}
                <span class="think-dot" style:animation-delay="{i * 160}ms"></span>
              {/each}
            </span>
          </span>
        {/if}
      </button>
    {/if}

    <div class="asks">
      {#if reveal.questions[0]}
        <div class="ask rv-a-rise" style:--d="1000ms">
          <div class="said">
            <h2 class="rv-eyebrow">One question</h2>
            <p>{reveal.questions[0]}</p>
          </div>
          <RevealAnswer
            {answered}
            {onanswer}
            choices={reveal.script?.find((b) => b.kind === 'question')?.choices}
          />
        </div>
      {/if}
      {#if reveal.help}
        <div class="ask rv-a-rise" style:--d="1100ms">
          <div class="said">
            <h2 class="rv-eyebrow">One small thing</h2>
            <p>{reveal.help.text}</p>
            {#if reveal.help.evidence[0]}
              <span class="from">
                <SourceGlyph source={reveal.help.evidence[0].source} size={14} />
                {reveal.help.evidence[0].detail}
              </span>
            {/if}
          </div>
          <button type="button" class="quiet small" onclick={onhelp}>
            {helped ? 'Show me again' : 'Show me'}
          </button>
        </div>
      {/if}
    </div>
  </section>
</div>

<style>
  .summary {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
    gap: clamp(2rem, 4.5vw, 4.5rem);
    padding: 3.25rem clamp(2rem, 4vw, 4rem) 0;
  }

  .who {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    padding-block-end: 3rem;
  }
  /* The small mark sits at this column's top corner; the label reads beside it. */
  .tag {
    position: absolute;
    inset-block-start: calc(var(--mark-top) + var(--mark-size) / 2 - 0.5rem);
    inset-inline-start: calc(var(--mark-start) + var(--mark-size) + 1rem);
    margin: 0;
  }
  h1 {
    margin: 0;
    font-size: clamp(2rem, 1.6vw + 2.2vh, 3.1rem);
    line-height: 1.08;
    font-weight: 800;
    letter-spacing: -0.035em;
    text-wrap: balance;
  }
  /* What the user told Uuli in place of a sentence that no longer stands. */
  .told {
    font-style: italic;
  }
  .toldtag {
    display: block;
    font-size: var(--text-level-6);
    font-style: normal;
    font-weight: 500;
    letter-spacing: 0;
    color: var(--color-content-muted);
  }
  .more {
    margin: 1.1rem 0 0;
    font-size: clamp(1.1rem, 0.5vw + 1.2vh, 1.4rem);
    line-height: 1.4;
    font-weight: 500;
    color: var(--color-content-secondary);
    text-wrap: pretty;
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem 0;
    margin: 1.5rem 0 0;
    padding: 0;
    list-style: none;
    font-size: var(--text-level-5);
    color: var(--color-content-muted);
    font-variant-numeric: tabular-nums;
  }
  .facts li + li::before {
    content: '';
    display: inline-block;
    inline-size: 3px;
    block-size: 3px;
    margin-inline: 0.7rem;
    border-radius: 999px;
    background: currentColor;
    vertical-align: middle;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    margin-block-start: 2.25rem;
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    font: inherit;
    font-weight: 700;
    cursor: pointer;
    border-radius: 999px;
    transition:
      background-color var(--motion-fast) ease-out,
      border-color var(--motion-fast) ease-out,
      color var(--motion-fast) ease-out;
  }
  .primary,
  .quiet {
    block-size: 3.25rem;
    padding-inline: 1.6rem;
    font-size: var(--text-level-4);
  }
  .primary {
    border: 1px solid var(--color-action-primary);
    background: var(--color-action-primary);
    color: var(--color-action-primary-label);
    /* The one place the bands touch a control: the way forward carries the mark's light. */
    box-shadow: 0 0 2.5rem -0.6rem color-mix(in oklab, var(--color-band-2) 75%, transparent);
  }
  .primary:hover {
    background: var(--color-action-primary-hover);
  }
  .quiet {
    border: 1px solid var(--color-border-control);
    background: color-mix(in oklab, var(--color-surface-card) 60%, transparent);
    color: var(--color-action-secondary-label);
  }
  .quiet:hover {
    border-color: var(--color-border-strong);
  }
  .quiet.small {
    block-size: 2.5rem;
    padding-inline: 1.15rem;
    font-size: var(--text-level-5);
  }
  .replay {
    margin-block-start: 1.5rem;
    padding: 0.4rem 0.2rem;
    border: 0;
    background: none;
    color: var(--color-action-quiet-label);
    font-size: var(--text-level-5);
    font-weight: 600;
  }
  .replay:hover {
    color: var(--color-content-primary);
  }
  .limits {
    margin: 1rem 0 0;
    max-inline-size: 32rem;
    font-size: var(--text-level-5);
    line-height: 1.45;
    color: var(--color-content-muted);
  }

  .what {
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
    min-block-size: 0;
    /* The window never scrolls, so a long reveal scrolls here, inside its own column. */
    overflow-y: auto;
    padding-block: 0.25rem 1.25rem;
    padding-inline-end: 0.5rem;
    scrollbar-width: thin;
    scrollbar-color: var(--color-border-subtle) transparent;
    justify-content: safe center;
  }
  /* Back from a chapter: the page is already known, so it is simply there again. */
  .returning :global([class*='rv-a-']) {
    animation-delay: 0ms;
    animation-duration: 260ms;
  }

  .lead {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }
  .lead h2 {
    margin: 0;
  }
  .lead p {
    margin: 0;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    color: var(--color-content-muted);
  }
  .chapters {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.75rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .chapters li {
    display: flex;
  }
  .chapter {
    --rv-press: 0.985;
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: stretch;
    gap: 0;
    padding: 0.9rem 1.05rem 0.95rem;
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
    color: var(--color-content-primary);
    font-weight: 500;
    text-align: start;
    transition:
      border-color var(--motion-base) ease-out,
      background-color var(--motion-base) ease-out,
      box-shadow var(--motion-base) ease-out;
  }
  /* Under the pointer a card takes a little of the light a proven receipt carries. */
  .chapter:hover {
    border-color: color-mix(in oklab, var(--color-band-2) 46%, var(--color-border-subtle));
    background: var(--color-surface-card);
    box-shadow: 0 0 1.75rem -0.6rem color-mix(in oklab, var(--color-band-3) 55%, transparent);
  }
  .top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
  }
  .title {
    font-size: var(--text-level-3);
    line-height: 1.2;
    font-weight: 800;
    letter-spacing: -0.02em;
  }
  .count {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 0.35rem;
    font-size: var(--text-level-6);
    font-weight: 600;
    color: var(--color-content-muted);
    transition: color var(--motion-base) ease-out;
  }
  .chapter:hover .count {
    color: var(--color-content-primary);
  }
  .strongest {
    /* Two lines are held, so every card in a row is the same height. */
    display: -webkit-box;
    min-block-size: 2.7em;
    margin-block-start: 0.35rem;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    font-size: var(--text-level-5);
    line-height: 1.35;
    color: var(--color-content-secondary);
  }
  .measure {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin-block-start: 0.7rem;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    color: var(--color-content-muted);
  }

  /* Your buckets: the parts of their life, each with its mark, two across where there is room. */
  .buckets {
    --rv-press: 0.985;
    display: flex;
    flex: none;
    flex-direction: column;
    align-items: stretch;
    gap: 0.3rem;
    padding: 0.85rem 1.05rem 0.95rem;
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
    color: var(--color-content-primary);
    text-align: start;
    transition:
      border-color var(--motion-base) ease-out,
      background-color var(--motion-base) ease-out,
      box-shadow var(--motion-base) ease-out;
  }
  .buckets:hover {
    border-color: color-mix(in oklab, var(--color-band-2) 46%, var(--color-border-subtle));
    background: var(--color-surface-card);
    box-shadow: 0 0 1.75rem -0.6rem color-mix(in oklab, var(--color-band-3) 55%, transparent);
  }
  .buckets:hover .count {
    color: var(--color-content-primary);
  }
  .rows {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
    gap: 0.6rem 1.25rem;
    margin-block-start: 0.55rem;
  }
  .family {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    min-inline-size: 0;
  }
  .bucket {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    min-inline-size: 0;
  }
  /* One that sits inside the bucket before it: set in, with a smaller mark. */
  .bucket.inside {
    padding-inline-start: 1rem;
  }
  .words {
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
  }
  .bucket .name {
    font-size: var(--text-level-5);
    line-height: 1.3;
    font-weight: 700;
    letter-spacing: -0.008em;
  }
  .bucket .holds {
    overflow: hidden;
    color: var(--color-content-muted);
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .naming {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
  }
  .dots {
    display: inline-flex;
    gap: 0.25rem;
  }
  .dots span {
    inline-size: 0.35rem;
    block-size: 0.35rem;
    border-radius: 999px;
    background: var(--color-content-secondary);
  }

  /* Your people: one wide card, their faces first. */
  .people {
    --rv-press: 0.985;
    flex: none;
    gap: 1rem;
    padding: 0.7rem 1.05rem 0.7rem 0.8rem;
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
    color: var(--color-content-primary);
    font-weight: 500;
    text-align: start;
    transition:
      border-color var(--motion-base) ease-out,
      background-color var(--motion-base) ease-out,
      box-shadow var(--motion-base) ease-out;
  }
  .people:hover {
    border-color: color-mix(in oklab, var(--color-band-2) 46%, var(--color-border-subtle));
    background: var(--color-surface-card);
    box-shadow: 0 0 1.75rem -0.6rem color-mix(in oklab, var(--color-band-3) 55%, transparent);
  }
  .people:hover .count {
    color: var(--color-content-primary);
  }
  .faces {
    display: inline-flex;
    flex: none;
    padding-inline-start: 0.6rem;
  }
  .face {
    inline-size: 2.5rem;
    block-size: 2.5rem;
    margin-inline-start: -0.6rem;
    border-radius: 999px;
    box-shadow: 0 0 0 2px var(--color-surface-card);
  }
  .about {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.1rem;
    min-inline-size: 0;
  }
  .line {
    font-size: var(--text-level-4);
    line-height: 1.3;
    font-weight: 700;
    letter-spacing: -0.012em;
  }

  .groups {
    columns: 2;
    column-gap: 1.25rem;
  }
  .group {
    break-inside: avoid;
    padding-block-end: 0.7rem;
  }
  .group h2 {
    margin: 0 0 0.5rem;
  }
  .group ul {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .card {
    padding: 0.7rem 0.95rem 0.7rem;
    border-radius: var(--radius-12);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
  }
  .claim {
    margin: 0;
    font-size: var(--text-level-4);
    line-height: 1.3;
    font-weight: 700;
    letter-spacing: -0.012em;
  }
  .foot {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    margin-block-start: 0.5rem;
  }
  .chain {
    display: inline-flex;
    flex: none;
    gap: 0.5rem;
  }
  .mark {
    position: relative;
    display: grid;
    place-items: center;
    inline-size: 1.5rem;
    block-size: 1.5rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-subtle);
    background: var(--color-surface-sunken);
    color: var(--color-content-secondary);
  }
  /* The agreement, in miniature: a short line of light joining one source to the next. */
  .joined .mark {
    border-color: color-mix(in oklab, var(--color-band-2) 50%, transparent);
    color: var(--color-band-1);
  }
  .joined .mark + .mark::before {
    content: '';
    position: absolute;
    inset-inline-end: 100%;
    inset-block-start: 50%;
    inline-size: 0.5rem;
    block-size: 1px;
    background: var(--color-band-2);
  }
  .names {
    flex: 1;
    min-inline-size: 0;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    color: var(--color-content-muted);
  }
  .num {
    flex: none;
    font-size: var(--text-level-4);
    font-weight: 800;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
  }

  .asks {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  /* What Uuli asked on one side, the way to answer on the other. When the answers are long (the
     focus's own choices), they move under the question rather than squeeze it to a word a line. */
  .ask {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 1.25rem;
    padding: 0.7rem 0.95rem;
    border-radius: var(--radius-12);
    border: 1px dashed var(--color-border-control);
  }
  .said {
    display: flex;
    flex: 1 1 16rem;
    flex-direction: column;
    gap: 0.3rem;
    min-inline-size: 0;
  }
  .ask h2 {
    margin: 0;
  }
  .ask p {
    margin: 0;
    font-size: var(--text-level-5);
    line-height: 1.45;
    font-weight: 500;
    text-wrap: pretty;
  }
  .ask > :global(*:last-child) {
    flex: 0 1 auto;
    max-inline-size: 100%;
  }
  .ask :global(.answer) {
    justify-content: flex-start;
    gap: 0.4rem;
  }
  .ask :global(.answer .choice),
  .ask :global(.answer .typed) {
    block-size: 2.5rem;
    font-size: var(--text-level-5);
  }
  .ask :global(.answer .choice) {
    padding-inline: 1rem;
  }
  .ask :global(.typed input) {
    inline-size: 6.5rem;
  }
  .from {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: var(--text-level-6);
    color: var(--color-content-muted);
  }
</style>
