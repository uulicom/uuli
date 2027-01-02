<script lang="ts">
  import { structuredPatch } from 'diff';
  import Icon from '#lib/ui/Icon.svelte';
  import type { Details } from './workflow-activity.ts';

  let { file }: { file: NonNullable<Details['integration']>['files'][number] } = $props();
  let open = $state(false);
  const hunks = $derived(
    open && file.before !== null
      ? structuredPatch(file.name, file.name, file.before, file.text, undefined, undefined, {
          context: 3,
          timeout: 40,
          maxEditLength: 1024
        })?.hunks
      : undefined
  );
</script>

<details bind:open class="group text-small min-w-0">
  <summary
    class="list-none flex items-center gap-2 px-3 py-2.5 cursor-pointer hover:bg-surface-card-hover rounded-10"
  >
    <Icon
      name="chevron-right"
      size={14}
      class="shrink-0 group-open:rotate-90 text-content-secondary"
    />
    <span class="flex-1 font-mono wrap-anywhere">{file.name}</span>
    <span
      class="text-caption shrink-0 {file.before === null
        ? 'text-status-success-label'
        : 'text-content-secondary'}"
    >
      {file.before === null ? 'New file' : 'Edited'}
    </span>
  </summary>
  {#if open}
    {#if file.why}<p class="px-3 pb-2 text-status-caution-label">{file.why}</p>{/if}
    {#if hunks?.length && hunks.reduce((n, h) => n + h.lines.length, 0) <= 2500}
      <pre
        class="max-h-72 max-w-full overflow-auto copyable bg-surface-sunken text-caption p-3">{#each hunks as hunk}<span
            class="text-content-secondary"
            >{'@@ -' + hunk.oldStart + ' +' + hunk.newStart + ' @@\n'}</span
          >{#each hunk.lines as line}<span
              class={{
                'text-status-success-label': line.startsWith('+'),
                'text-status-danger-label': line.startsWith('-')
              }}>{line + '\n'}</span
            >{/each}{/each}</pre>
    {:else}
      {#if file.before !== null}
        <p class="px-3 py-1 text-content-secondary">Before</p>
        <pre
          class="max-h-56 max-w-full overflow-auto copyable bg-surface-sunken text-caption p-3">{file.before}</pre>
        <p class="px-3 py-1 text-content-secondary">After</p>
      {/if}
      <pre
        class="max-h-56 max-w-full overflow-auto copyable bg-surface-sunken text-caption p-3">{file.text}</pre>
    {/if}
  {/if}
</details>

<style>
  summary::-webkit-details-marker {
    display: none;
  }
</style>
