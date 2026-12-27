<script lang="ts">
  import { phoneTerminals, terminalPermission } from './terminal-starts.svelte.ts';
  import PhoneTerminalRequests from './PhoneTerminalRequests.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  let busy = $state(false);
  let issue = $state(false);
  async function revoke(e: MouseEvent, id: string) {
    if (!e.isTrusted || busy) return;
    busy = true;
    issue = false;
    try {
      await terminalPermission(id);
    } catch {
      issue = true;
    } finally {
      busy = false;
    }
  }
</script>

<PhoneTerminalRequests />
{#if phoneTerminals.enabled.length}
  <section class="grid gap-3 border-t border-border-subtle pt-4 text-body">
    <h3 class="flex items-center gap-2 font-semibold">
      <Icon name="terminal" size={16} />Terminal access
    </h3>
    <p class="text-small text-content-secondary">
      These phones can start terminals with your account permissions. Revoking access keeps the
      phone paired.
    </p>
    {#each phoneTerminals.enabled as phone (phone.id)}
      <div class="flex items-center justify-between gap-2">
        <bdi class="min-w-0 break-words">{phone.label}</bdi>
        <Button variant="danger" size="sm" disabled={busy} onclick={(e) => revoke(e, phone.id)}>
          Revoke access
        </Button>
      </div>
    {/each}
    {#if issue}<p role="alert" class="text-small text-status-danger-label">
        Couldn’t confirm the change. Try again.
      </p>{/if}
  </section>
{/if}
