<script lang="ts">
  import type { Reveal } from '@uuli/contract';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { api, type RevealPosition } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { revealProgress } from './setup-progress.ts';
  import { addCare, loadCares } from '#lib/cares/cares.ts';
  import HelpPanel from '#lib/flow/HelpPanel.svelte';
  import { liveFace, type PeopleData, type RevealPeople } from '#lib/people/types.ts';
  import { answerCare } from '#lib/reveal/answer-care.ts';
  import RevealPlayer from '#lib/reveal/RevealPlayer.svelte';
  import { elevenVoice } from '#lib/voice/eleven.ts';
  import { platform } from '#lib/platform.svelte.ts';

  const voice = elevenVoice();
  let {
    reveal,
    position,
    first = false
  }: {
    reveal: Reveal;
    position?: RevealPosition | null;
    /** The reveal a run just made, not one being looked at again. */
    first?: boolean;
  } = $props();

  const progress = revealProgress();
  async function saveBeat(beat: string | null) {
    if (position && !(await progress.save({ run: position.run, beat })))
      toast('Uuli couldn’t save your place in the reveal.');
  }

  // Closing the window releases held work too, but only finishing or skipping ends onboarding.
  async function finish() {
    await saveBeat(null);
    await goto('/home', { replaceState: true });
  }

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
</script>

<RevealPlayer
  {reveal}
  voice={platform.audioIssue ? undefined : voice}
  onfinish={finish}
  resumeBeat={position?.beat}
  onbeat={position ? saveBeat : undefined}
  onhelp={() => (helping = true)}
  onanswer={(text) => void answered(text)}
  {people}
  onplayed={first ? () => void api.revealPlayed().catch(() => {}) : undefined}
/>

{#if helping}
  <HelpPanel onclose={() => (helping = false)} />
{/if}
