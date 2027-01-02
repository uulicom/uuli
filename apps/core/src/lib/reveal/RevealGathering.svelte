<script lang="ts">
  import Constellation from '#lib/people/Constellation.svelte';
  import type { RevealPeople } from '#lib/people/types.ts';

  /**
   * "These are your people": the one scene the stage adds itself. The mark sits
   * in the middle of the stage, and the people the owner named in Photos leave
   * it one after another and take their places around it, joined by lines of
   * light where they are photographed together.
   *
   *   cue 1  the faces leave the mark
   *   cue 2  everyone has arrived; the lines have drawn in
   *
   * Nothing here can be picked: the summary's card is the way to the page
   * where the owner says who each of them is.
   */
  let {
    people,
    cue,
    paused = false
  }: {
    people: RevealPeople;
    cue: number;
    paused?: boolean;
  } = $props();
</script>

<p class={['rv-eyebrow tag rv-wait', { 'rv-a-fade': cue >= 1 }]}>Your people</p>
<div class="gathering">
  {#if cue >= 1}
    <Constellation
      people={people.people}
      face={people.face}
      hub={120}
      interactive={false}
      {paused}
    />
  {/if}
</div>

<style>
  .tag {
    position: absolute;
    inset-block-start: 2.6rem;
    inset-inline: 0;
    margin: 0;
    text-align: center;
  }
  /* Its middle is the mark's seat in this scene: the player's `people` place is worked out from this box. */
  .gathering {
    position: absolute;
    inset-block: 7.5rem 5rem;
    inset-inline: max(1.5rem, calc(50% - 31rem));
  }
</style>
