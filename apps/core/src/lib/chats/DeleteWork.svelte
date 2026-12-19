<script module lang="ts">
  import { chats } from './store.svelte.ts';
  import { permits } from '../permits/permits.svelte.ts';
  import { pulls, resources } from './pulls.svelte.ts';
  import { workToStop } from './delete-work.ts';

  export function deletionWork(ids: string[]) {
    return workToStop(ids, chats, permits.asks, resources.servers, pulls.rows);
  }
</script>

<script lang="ts">
  import Icon from '../ui/Icon.svelte';
  let { work }: { work: NonNullable<ReturnType<typeof deletionWork>> } = $props();
</script>

<div
  class="bg-status-caution-surface text-small flex items-start gap-2 rounded-12 p-3"
  role="status"
>
  <span class="text-status-caution-label mt-0.5 shrink-0"><Icon name="alert" size={16} /></span>
  <div class="text-content-primary">
    <p class="text-status-caution-label font-semibold">{work.title}</p>
    <p class="mt-1">
      {#if work.answering}Uuli will stop responding, cancel pending approvals and discard queued
        messages.{/if}
      {#if work.previews}{work.previews === 1
          ? 'The development server will stop.'
          : work.previews + ' development servers will stop.'}{/if}
      {#if work.monitoring}PR monitoring will stop.{/if}
      File changes won’t be undone.
    </p>
  </div>
</div>
