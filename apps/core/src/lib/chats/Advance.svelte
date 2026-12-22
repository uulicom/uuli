<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import type { Ticket } from './workflow-activity.ts';

  let {
    ticket,
    refresh,
    menu = false,
    disabled = false
  }: { ticket: Ticket; menu?: boolean; refresh?: () => void; disabled?: boolean } = $props();
  let busy = $state(false);
  async function advance() {
    if (busy || disabled) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'decide',
        decision: 'advance',
        id: ticket.id,
        version: ticket.version,
        content: ''
      });
      refresh?.();
    } catch {
      toast('Couldn’t advance. Check the latest step.');
    } finally {
      busy = false;
      void refreshRuns();
    }
  }
</script>

{#if !ticket.private && ticket.runstate === 'needs_user' && ticket.nextAgent}
  <Button
    size="sm"
    variant={menu ? 'quiet' : 'secondary'}
    class={menu ? 'w-full justify-start!' : ''}
    {busy}
    {disabled}
    onclick={advance}
  >
    Advance to {ticket.nextAgent}
  </Button>
{/if}
