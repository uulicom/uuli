<script lang="ts">
  import type { PreviewActivity } from './resources.ts';
  import { readLog } from './server-output.ts';
  let { task }: { task: PreviewActivity } = $props();
  let expanded = $state(false);
  const { chat, session, token } = $derived(task);
  const tail = $derived(expanded ? readLog({ chat, session, token }, 'tail') : undefined);
</script>

<details bind:open={expanded} class="mt-1 ps-5">
  <summary
    class="w-fit cursor-pointer rounded-6 py-0.5 font-medium text-accent-label hover:underline"
  >
    {expanded ? 'Hide' : 'Show'} startup log
  </summary>
  {#if expanded}
    {#await tail}
      <p>Loading startup log…</p>
    {:then result}
      <pre
        class="copyable mt-1 max-h-[min(24dvh,14rem)] overflow-auto rounded-6 border border-border-subtle bg-surface-inset p-3 font-mono whitespace-pre-wrap break-all text-content-primary">{result?.text ||
          'No startup output was captured.'}</pre>
    {:catch}
      <p>Couldn’t load this startup log. Reopen to try again.</p>
    {/await}
  {/if}
</details>
