<script lang="ts">
  import { watch } from '#lib/shell/watch.svelte.ts';
  import LinkLine from '#lib/ui/LinkLine.svelte';
  import { NO_AI_LINE, PRIVATE_AI_LINE } from '#lib/no-ai.ts';
  const setup = $derived(watch.view?.chatSetup);
</script>

{#if setup === 'private-mode'}<LinkLine line={PRIVATE_AI_LINE} />
{:else if setup === 'connect'}<a
    class="text-accent-label underline underline-offset-2"
    href="/settings#primary"
  >
    Choose an AI in Settings
  </a> to use this feature.
{:else}<LinkLine line={NO_AI_LINE} />{/if}
