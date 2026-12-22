<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import Advance from './Advance.svelte';
  import type { Ticket } from './workflow-activity.ts';

  let {
    ticket,
    busy,
    stop,
    reviewing
  }: { ticket: Ticket; busy: boolean; stop: (t: Ticket) => void; reviewing: boolean } = $props();
  let open = $state(false);
</script>

<ToolbarMenu
  label={'Run actions for ' + ticket.title}
  bind:open
  class="size-7 shrink-0 rounded-8 text-content-secondary"
>
  {#snippet trigger()}<Icon name="dots" size={18} />{/snippet}
  {#if !reviewing}<Advance menu {ticket} disabled={busy} refresh={() => (open = false)} />{/if}
  <Button
    size="sm"
    variant="danger"
    class="w-full justify-start!"
    disabled={busy}
    onclick={() => {
      open = false;
      stop(ticket);
    }}
  >
    Stop run
  </Button>
</ToolbarMenu>
