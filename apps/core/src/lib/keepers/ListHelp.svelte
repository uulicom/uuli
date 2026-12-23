<script lang="ts">
  import { watch } from '#lib/shell/watch.svelte.ts';
  import { ready, readyFor, canReady, getReady, answered } from '#lib/ready/ready.svelte.ts';
  import { owesReply, replyFits } from '#lib/ready/lines.ts';
  import TaskAccess from './TaskAccess.svelte';
  import ReadyFor from '#lib/ready/ReadyFor.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { offer } from './list-board.ts';
  import type { KeeperView } from './types.ts';
  let { k }: { k: KeeperView } = $props();
  const draft = $derived(readyFor(k.id));
  const reply = $derived(canReady(k) && replyFits(k));
  const plan = $derived(!canReady(k));
  const name = $derived(k.who?.split(/\s+/)[0]);
</script>

{#if watch.view?.chatSetup || watch.view?.taskLimit}
  <TaskAccess />
{:else if offer(k) && (!draft || (draft.status === 'ready' && draft.shape === 'reply' && answered(k))) && !ready.working[k.id]}
  <div
    class="text-small flex flex-col items-start gap-2.5 rounded-14 border p-4"
    style="background:color-mix(in srgb,var(--color-status-busy) 7%,transparent);border-color:color-mix(in srgb,var(--color-status-busy) 26%,transparent)"
  >
    <h3 class="flex items-center gap-2 font-semibold">
      <Icon name="sparkle" class="text-status-busy" size={17} />Uuli can help
    </h3>
    <p class="text-content-secondary">
      {plan
        ? 'I can break this into steps you can work through.'
        : reply
          ? 'I can draft a reply' + (name ? ' to ' + name : '') + ' for you to review.'
          : 'I can work out the next steps and prepare a draft for you.'}
    </p>
    <div class="flex flex-wrap gap-1">
      {#if reply}<Button size="sm" variant="secondary" onclick={() => getReady(k.id, true)}>
          Draft a reply
        </Button>{/if}
      {#if !reply || !owesReply(k)}<Button
          size="sm"
          variant={reply ? 'quiet' : 'secondary'}
          onclick={() => getReady(k.id, false, plan ? { plan: true } : undefined)}
        >
          {plan ? 'Make a plan' : 'Get it ready'}
        </Button>{/if}
      {#if plan}<Button
          size="sm"
          variant="quiet"
          onclick={() => getReady(k.id, false, { plan: true, checklist: true })}
        >
          Make a checklist
        </Button>{/if}
    </div>
  </div>
{/if}
<ReadyFor {k} inList />
