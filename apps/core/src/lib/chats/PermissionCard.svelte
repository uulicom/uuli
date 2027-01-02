<script lang="ts">
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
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
    permissionGrants,
    permissionChoices,
    type Permission,
    type PermissionState
  } from './permissions.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { scope } from './permission-switches.ts';
  import { readAgain } from './store.svelte.ts';

  let {
    idle,
    canContinue,
    requested,
    chat,
    line,
    answered
  }: {
    canContinue: boolean;
    idle: boolean;
    requested: Permission[];
    chat: string;
    line: string;
    answered: string[];
  } = $props();
  let current = $state<PermissionState>({});
  let pending = $state<Permission | 'refresh'>();
  const busy = $derived(pending !== undefined);
  let error = $state('');
  const visible = $derived(offeredPermissions(requested, current, answered));

  export function count() {
    return visible.length;
  }

  function titleFor(id: Permission, grants: Permission[]) {
    if (id === 'switchToAsk')
      return grants.length > 1
        ? 'Allow file changes and switch to Ask mode?'
        : canContinue
          ? 'Continue in Ask mode?'
          : 'Switch this chat to Ask mode?';
    if (id === 'liveWrites' && grants.includes('liveReads'))
      return 'Allow file access and document creation?';
    if (id === 'liveCalendar' && grants.includes('calendar'))
      return 'Allow calendar access and changes?';
    if (id === 'writingStudy') return 'Let your AI learn your writing style?';
    return permissionLabels[id] + '?';
  }

  async function refresh(id?: Permission, allow = false, proceed = false) {
    if (busy) return;
    pending = id ?? 'refresh';
    const target = chat;
    try {
      if (id) {
        const result = await send<{ recorded: boolean; continued?: boolean }>(
          '/api/settings/permissions',
          'POST',
          {
            chat: target,
            line,
            id,
            allow,
            reviewed: permissionGrants(id, current),
            continue: proceed
          }
        );
        if ((id === 'aiReadsText' || id === 'switchToAsk') && allow)
          window.dispatchEvent(new Event('uuli-chat-models'));
        if (!result.recorded)
          toast('Choice saved. Uuli couldn’t add the confirmation to this chat.');
        else if (result.continued === false)
          toast('Choice saved. Send your request again to continue.');
      }
      if ((id || error) && !(await readAgain(target))) throw Error();
      current = await get<PermissionState>(
        '/api/settings/permissions?chat=' + encodeURIComponent(target)
      );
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
    {const grants = $derived(permissionGrants(id, current))}
    {const switching = $derived(id === 'switchToAsk')}
    {const combined = $derived(switching && grants.length > 1)}
    <ActionCard
      busy={pending === 'refresh' || pending === id}
      icon={id === 'learnChats' ? 'memory' : 'key'}
      label={switching ? 'Plan mode' : 'Chat permission'}
      title={titleFor(id, grants)}
      meta={id === 'documents' && platform.os === 'linux'
        ? 'Read text in your selected folders, including PDFs with selectable text.'
        : switching && !canContinue
          ? 'Plan mode is read-only. This switches just this chat to Ask mode. Review the remaining choices before continuing.'
          : scope[id]}
    >
      {#if combined}
        <p class="text-small">
          Also enables {grants
            .filter((key) => key !== id)
            .map((key) => permissionLabels[key])
            .join(', ')}.
        </p>
      {:else}
        {#each grants.filter((key) => key !== id) as key}
          <p class="text-small text-content-secondary">{scope[key]}</p>
        {/each}
      {/if}{#if !switching || combined}
        <p class="text-small text-content-muted">
          {#if id === 'writingStudy'}
            Optional for future drafts. You can still save files without it.
          {:else if id === 'learnChats'}
            {#if idle && canContinue}
              Continue to let your AI save what you just asked it to remember. Allow only turns on
              notes for future messages.
            {:else}
              To keep an earlier message, choose <strong>Remember This</strong> beneath it.
            {/if}
          {:else if id === 'aiSaves'}
            Check “Allow changes” under Settings → AI providers → Profile access. Then ask your AI
            app to save the thought again.
          {:else}
            {combined ? 'File permissions apply across chats.' : 'Applies across chats.'}
          {/if}
        </p>
      {/if}
      <div class="action-footer">
        {#if switching}
          <Button
            size="sm"
            class="max-w-full whitespace-normal! h-auto! min-h-8 py-2"
            disabled={busy || !idle}
            onclick={() => void refresh(id, true, canContinue)}
          >
            {combined
              ? 'Allow file changes & switch to Ask mode'
              : canContinue
                ? permissionChoices[id][0]
                : 'Switch to Ask mode'}
          </Button>
        {:else if idle && canContinue && canContinuePermission(id)}
          <Button size="sm" disabled={busy} onclick={() => void refresh(id, true, true)}>
            {scopeLabels.continue}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onclick={() => void refresh(id, true)}
          >
            Allow only
          </Button>
        {:else}
          <Button size="sm" disabled={busy} onclick={() => void refresh(id, true)}>
            {#if id === 'learnChats'}<Icon name="rocket" size={16} />{/if}
            {permissionChoices[id][0]}
          </Button>
        {/if}
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void refresh(id, false)}>
          {scopeLabels.no}
        </Button>
      </div>
    </ActionCard>
  {/each}
{/if}
