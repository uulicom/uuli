<script lang="ts">
  /**
   * A number that says so when it changes: it swells once and wears the accent for a moment.
   * Still when a screen first draws, so only a change you caused (or news) moves.
   */
  let { value, class: className = '' }: { value: number; class?: string } = $props();

  let was: number | undefined;
  let changes = $state(0);
  $effect(() => {
    if (was !== undefined && value !== was) changes++;
    was = value;
  });
</script>

{#key changes}
  <span class="tabular-nums {changes ? 'bump' : ''} {className}">{value}</span>
{/key}
