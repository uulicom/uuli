<script lang="ts">
  import type { HandoffReceipt } from '@uuli/contract';
  import Icon from '../ui/Icon.svelte';
  import { checkLabel } from './workflow-checks.ts';

  let { checks, agent }: { checks: HandoffReceipt['checks']; agent?: string } = $props();
  const failed = $derived(checks.filter((c) => !c.passed).length);
  const reported = $derived(checks.filter((c) => c.source === 'reported').length);
</script>

{#if checks.length}
  <details class="group/checks text-caption text-content-secondary">
    <summary
      class={[
        'flex w-fit max-w-full cursor-pointer list-none items-center gap-1 rounded-6 py-0.5 hover:text-accent-label',
        { 'text-status-danger-label': failed > 0 }
      ]}
    >
      <Icon name="chevron-right" size={13} class="shrink-0 group-open/checks:rotate-90" />
      <span>
        {checks.length}
        {checks.length === 1 ? 'check' : 'checks'}{failed
          ? ' · ' + failed + ' failed'
          : ' passed'}{reported ? ' · ' + reported + ' reported by ' + (agent || 'agent') : ''}
      </span>
    </summary>
    <ul class="my-1 space-y-1 ps-4">
      {#each checks as check}
        <li
          class={['copyable wrap-anywhere', { 'text-status-danger-label': !check.passed }]}
          data-find-text
        >
          {checkLabel(check, agent)}
        </li>
      {/each}
    </ul>
  </details>
{/if}

<style>
  summary::-webkit-details-marker {
    display: none;
  }
</style>
