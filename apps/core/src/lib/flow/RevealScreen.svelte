<script lang="ts">
  import type { Reveal } from '@uuli/contract';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { api } from '#lib/api.ts';
  import { addCare, loadCares } from '#lib/cares/cares.ts';
  import HelpPanel from '#lib/flow/HelpPanel.svelte';
  import { liveFace, type PeopleData, type RevealPeople } from '#lib/people/types.ts';
  import { answerCare } from '#lib/reveal/answer-care.ts';
  import RevealPlayer from '#lib/reveal/RevealPlayer.svelte';
  import { revealBuckets, type RevealBuckets } from '#lib/reveal/buckets.ts';
  import { elevenVoice } from '#lib/voice/eleven.ts';

  let {
    reveal,
    first = false
  }: {
    reveal: Reveal;
    /** The reveal a run just made, not one being looked at again. */
    first?: boolean;
  } = $props();

  // "Show me" pauses the reveal and opens the offer's panel; the reveal waits
  // where it was until the person presses play again.
  let helping = $state(false);

  // The reveal ends on a focus: what the person picks or types becomes something they care
  // about, in their own words, with Undo. Typed words are kept on any reveal, once; a pick only
  // on the first reveal (`answerCare`).
  const choices = $derived(reveal.script.find((b) => b.kind === 'question')?.choices ?? []);
  async function answered(text: string) {
    const got = await loadCares();
    const have = got?.cares.flatMap((c) => [c.statement, c.your_words ?? '']) ?? [];
    const keep = answerCare(text, { choices, first: first && choices.length > 0, have });
    if (keep) await addCare(keep, () => {});
  }

  // The people the owner named in Photos, read on this Mac. With any, the reveal gains its
  // "Your people" scene and card; with none, or no access, it plays exactly as it did.
  let people = $state<RevealPeople | undefined>(undefined);
  onMount(async () => {
    try {
      const r = await fetch('/api/people');
      if (!r.ok) return;
      const data = (await r.json()) as PeopleData;
      if (data.access === 'ok' && data.people.length)
        people = { people: data.people.filter((p) => p.relationship !== 'me'), face: liveFace };
    } catch {
      // No people is a reveal without the scene, never an error on the stage.
    }
  });

  // The parts of their life, named by their AI while the reveal plays: the summary's
  // card shows them, and looks again every few seconds while they are still being named.
  let buckets = $state<RevealBuckets | undefined>(undefined);
  onMount(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    // A run's reveal waits for this run's suggestion: one made before it is shown as naming.
    const since = Date.now() - 5 * 60_000;
    const look = async () => {
      try {
        const r = await fetch('/api/buckets');
        if (!r.ok) return;
        const j = await r.json();
        const stale = first && !(j.at && Date.parse(j.at) > since);
        buckets = revealBuckets({ ...j, naming: j.naming || stale });
        if (buckets.naming && tries++ < 80) timer = setTimeout(look, 3000);
      } catch {
        // No buckets is a summary without the card.
      }
    };
    void look();
    return () => clearTimeout(timer);
  });
</script>

<RevealPlayer
  {reveal}
  voice={elevenVoice()}
  onexplore={() => goto('/home')}
  onconnect={() => goto('/settings#connect')}
  onhelp={() => (helping = true)}
  onanswer={(text) => void answered(text)}
  {people}
  onpeople={() => goto('/people')}
  {buckets}
  onbuckets={() => goto('/buckets')}
  onplayed={first ? () => void api.revealPlayed().catch(() => {}) : undefined}
/>

{#if helping}
  <HelpPanel onclose={() => (helping = false)} />
{/if}
