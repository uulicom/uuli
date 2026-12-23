<script lang="ts">
  import { onMount } from 'svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { get, send } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import ActionCard from './ActionCard.svelte';
  import {
    canContinuePermission,
    offeredPermissions,
    permissionLabels,
    permissionChoices,
    type Permission,
    type PermissionState
  } from './permissions.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { scope } from './permission-switches.ts';
  import { readAgain } from './store.svelte.ts';

  let {
    idle,
    requested,
    chat,
    line,
    answered
  }: { idle: boolean; requested: Permission[]; chat: string; line: string; answered: string[] } =
    $props();
  let current = $state<PermissionState>({});
  let pending = $state<Permission | 'refresh'>();
  const busy = $derived(pending !== undefined);
  let error = $state('');
  const visible = $derived(offeredPermissions(requested, current, answered));

  async function refresh(id?: Permission, allow = false, proceed = false) {
    if (busy) return;
    pending = id ?? 'refresh';
    const target = chat;
    try {
      if (id) {
        const result = await send<{ recorded: boolean }>('/api/settings/permissions', 'POST', {
          chat: target,
          line,
          id,
          allow,
          continue: proceed
        });
        if (id === 'aiReadsText' && allow) window.dispatchEvent(new Event('uuli-chat-models'));
        if (!result.recorded)
          toast('Choice saved. Uuli couldn’t add the confirmation to this chat.');
      }
      if ((id || error) && !(await readAgain(target))) throw Error();
      current = await get<PermissionState>('/api/settings/permissions');
      error = '';
    } catch {
      error = 'Couldn’t confirm this choice. Check again before continuing.';
    } finally {
      pending = undefined;
    }
  }
  onMount(() => {
    void refresh();
  });
</script>

<svelte:window onfocus={() => void refresh()} />

{#if error}
  <div class="flex flex-wrap gap-2 items-center">
    <p class="text-small text-status-danger-label" role="alert">{error}</p>
    <Button size="sm" {busy} onclick={() => void refresh()}>Check again</Button>
  </div>
{:else}
  {#each visible as id (id)}
    <ActionCard
      busy={pending === 'refresh' || pending === id}
      icon={id === 'learnChats' ? 'memory' : 'key'}
      label="Chat permission"
      title={id === 'writingStudy'
        ? 'Let your AI learn your writing style?'
        : permissionLabels[id] + '?'}
      meta={id === 'documents' && platform.os === 'linux'
        ? 'Read text in your selected folders, including PDFs with selectable text.'
        : scope[id]}
    >
      <p class="text-small text-content-muted">
        {#if id === 'writingStudy'}
          Optional for future drafts. You can still save files without it.
        {:else if id === 'learnChats'}
          To keep an earlier message, choose <strong>Remember This</strong> beneath it.
        {:else if id === 'aiSaves'}
          Check “Allow changes” under Settings → AI providers → Profile access. Then ask your AI app
          to save the thought again.
        {:else}
          Applies across chats.
        {/if}
      </p>
      <div class="action-footer">
        {#if idle && canContinuePermission(id)}
          <Button size="sm" disabled={busy} onclick={() => void refresh(id, true, true)}>
            Allow &amp; continue
          </Button>
          <Button variant="quiet" size="sm" disabled={busy} onclick={() => void refresh(id, true)}>
            Allow only
          </Button>
        {:else}
          <Button size="sm" disabled={busy} onclick={() => void refresh(id, true)}>
            {#if id === 'learnChats'}<Icon name="rocket" size={16} />{/if}
            {permissionChoices[id][0]}
          </Button>
        {/if}
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void refresh(id, false)}>
          Not now
        </Button>
      </div>
    </ActionCard>
  {/each}
{/if}
