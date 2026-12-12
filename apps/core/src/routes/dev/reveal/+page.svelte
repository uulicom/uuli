<script lang="ts">
  import { fixtureAnswer } from '#lib/buckets/fixture.ts';
  import { fixtureFace, fixturePeople } from '#lib/people/fixture.ts';
  import type { RevealPeople } from '#lib/people/types.ts';
  import { peopleLine } from '#lib/people/words.ts';
  import { revealBuckets } from '#lib/reveal/buckets.ts';
  import { readChapters, stageScript } from '#lib/reveal/chapters.ts';
  import { FIXTURE_REVEAL, FIXTURE_REVEAL_CLASSIC } from '#lib/reveal/fixture.ts';
  import RevealPlayer from '#lib/reveal/RevealPlayer.svelte';
  import { silentVoice } from '#lib/reveal/voice.ts';

  /**
   * The reveal, played from the made-up person in the fixture, for designing
   * and checking it without anyone's real data.
   *
   *   /dev/reveal               the gate, then the whole reveal
   *   /dev/reveal?beat=3        straight to the third beat, silently
   *   /dev/reveal?beat=summary  straight to the summary (the chapter overview)
   *   /dev/reveal?explore=2     inside the second chapter (`2.3`: at its third observation)
   *   /dev/reveal?fixture=classic  an older reveal, with no chapters
   *   /dev/reveal?people=fixture   with a made-up person's people (`people=24`: a crowd)
   *   /dev/reveal?people=fixture&beat=people  straight to the people scene
   *   /dev/reveal?buckets=fixture&beat=summary  the summary with a made-up person's buckets
   *                             (`buckets=naming`: while their AI names them)
   *   /dev/reveal?voice=none    as it is with no voice at all (one way in)
   *   /dev/reveal?chrome=0      without this page's own strip, for screenshots
   *
   * The voice here is a stub that makes no sound: it runs the same path a real
   * voice will (clips made ahead, played and paused).
   */
  const query = new URLSearchParams(window.location.search);
  const classic = query.get('fixture') === 'classic';
  const reveal = classic ? FIXTURE_REVEAL_CLASSIC : FIXTURE_REVEAL;
  const chapters = readChapters(reveal);
  // The people scene, on invented people with drawn faces. Never anyone's real family.
  const peopleParam = query.get('people');
  const people: RevealPeople | undefined = peopleParam
    ? { people: fixturePeople(Number(peopleParam) || undefined, true).people, face: fixtureFace }
    : undefined;
  // Your buckets on the summary, from the invented buckets. Never anyone's real life.
  const bucketsParam = query.get('buckets');
  const buckets = bucketsParam
    ? revealBuckets(fixtureAnswer(bucketsParam === 'naming' ? 'naming' : null))
    : undefined;
  const script = stageScript(reveal, people ? peopleLine(people.people.length) : undefined);
  const keep = (classic ? 'fixture=classic&' : '') + (peopleParam ? `people=${peopleParam}&` : '');
  const beatParam = query.get('beat');
  const [exploreChapter, exploreObservation] = (query.get('explore') ?? '').split('.').map(Number);
  const start =
    exploreChapter >= 1
      ? { chapter: exploreChapter - 1, observation: (exploreObservation || 1) - 1 }
      : beatParam === 'summary' || beatParam === 'people'
        ? beatParam
        : beatParam && Number(beatParam) >= 1
          ? Number(beatParam) - 1
          : undefined;
  const voice = query.get('voice') === 'none' ? undefined : silentVoice();
  const chrome = query.get('chrome') !== '0';

  // A new key is a new player: the simplest honest replay, gate and all.
  let run = $state(0);
  let last = $state('');
  const note = (text: string) => (last = text);
</script>

{#key run}
  <RevealPlayer
    {reveal}
    {voice}
    {start}
    {people}
    onpeople={() => note('onpeople')}
    {buckets}
    onbuckets={() => note('onbuckets')}
    onexplore={() => note('onexplore')}
    onconnect={() => note('onconnect')}
    onanswer={(text) => note(`onanswer("${text}")`)}
    onhelp={() => note('onhelp')}
  />
{/key}

{#if chrome}
  <nav class="dev" aria-label="Development">
    <button type="button" onclick={() => (run += 1)}>Replay</button>
    {#each script as beat, i (beat.id)}
      <a
        href="?{keep}beat={i + 1}"
        title={beat.kind}
        class:card={beat.kind === 'chapter'}
        data-sveltekit-reload
      >
        {i + 1}
      </a>
    {/each}
    <a href="?{keep}beat=summary" data-sveltekit-reload>Summary</a>
    {#each chapters as chapter, i (chapter.id)}
      <a href="?{keep}explore={i + 1}" title={chapter.title} data-sveltekit-reload>c{i + 1}</a>
    {/each}
    <a href={classic ? '?' : '?fixture=classic'} data-sveltekit-reload>
      {classic ? 'Chapters' : 'Classic'}
    </a>
    <a href={peopleParam ? '?' : '?people=fixture'} data-sveltekit-reload>
      {peopleParam ? 'No people' : 'People'}
    </a>
    <span>{voice ? 'voice: silent stub' : 'voice: none'}</span>
    {#if last}<output>{last}</output>{/if}
  </nav>
{/if}

<style>
  .dev {
    position: fixed;
    inset-block-end: 0.4rem;
    inset-inline-start: 0.6rem;
    z-index: 60;
    display: flex;
    align-items: center;
    gap: 0.3rem;
    font-size: var(--text-level-7);
    color: var(--color-content-muted);
    opacity: 0.7;
  }
  .dev:hover,
  .dev:focus-within {
    opacity: 1;
  }
  .dev button,
  .dev a {
    padding: 0.15rem 0.4rem;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-4);
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: none;
    cursor: pointer;
  }
  .dev button:hover,
  .dev a:hover {
    color: var(--color-content-primary);
  }
  /* A chapter's title card, so the script's shape reads at a glance. */
  .dev a.card {
    border-color: var(--color-border-control);
    color: var(--color-content-secondary);
  }
  .dev output {
    color: var(--color-status-success-label);
  }
</style>
