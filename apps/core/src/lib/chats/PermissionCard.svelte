<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import ActionCard from './ActionCard.svelte';
  import {
    missingPermissions,
    needs,
    permissionLabels,
    type Permission,
    type PermissionState
  } from './permissions.ts';
  import { scope, savePermission } from './permission-switches.ts';

  let { requested }: { requested: Permission[] } = $props();
  let current = $state<PermissionState>({});
  let visible = $state<Permission[]>([]);
  let busy = $state(false);
  let error = $state('');
  let confirmed = $state('');
  let dismissed = $state(false);
  let revision = $state(0);
  const scopeId = $props.id();
  const read = () => get<PermissionState>('/api/settings/permissions');

  async function refresh() {
    if (busy || dismissed) return;
    busy = true;
    try {
      current = await read();
      visible = missingPermissions(requested, current);
      error = confirmed = '';
    } catch {
      error = 'Couldn’t check your permissions.';
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void refresh();
  });

  function locked(id: Permission) {
    return !current[id] && needs[id]?.some((parent) => !current[parent]);
  }

  async function change(id: Permission, on: boolean) {
    if (busy || locked(id) || current[id] !== !on) return;
    busy = true;
    confirmed = error = '';
    try {
      await savePermission(id, on);
      current = await read();
      if (current[id] !== on) throw Error();
      confirmed = !on
        ? 'Turned off.'
        : missingPermissions(requested, current).length
          ? 'Saved. Review the remaining switches to continue.'
          : 'Saved. Send a follow-up to continue.';
    } catch {
      error = 'Couldn’t confirm the change. Check again before continuing.';
      revision++;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window onfocus={() => void refresh()} />

{#if !dismissed && (visible.length || error)}
  <ActionCard
    icon="key"
    label="Chat permissions"
    title="Choose what Uuli can do"
    meta="These settings apply across chats. Turning one on won’t repeat your request."
  >
    {#each visible as id (id + revision)}
      <div class="flex items-center gap-4">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">{permissionLabels[id]}</div>
          <p id={scopeId + id} class="text-small text-content-secondary">{scope[id]}</p>
        </div>
        <Toggle
          label={permissionLabels[id]}
          describedBy={scopeId + id}
          checked={current[id] === true}
          disabled={busy || !!error || !!locked(id)}
          onchange={(on) => void change(id, on)}
        />
      </div>
    {/each}
    {#if error}
      <p class="text-small text-status-danger-label" role="alert">{error}</p>
    {:else if confirmed}
      <p class="text-small text-content-secondary" role="status">{confirmed}</p>
    {/if}
    <div class="action-footer">
      {#if error}<Button size="sm" disabled={busy} onclick={() => void refresh()}>
          Check again
        </Button>{/if}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => (dismissed = true)}>
        {confirmed ? 'Done' : 'Not now'}
      </Button>
    </div>
  </ActionCard>
{/if}
