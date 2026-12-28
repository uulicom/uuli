<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import { phoneTerminals } from './terminal-starts.svelte.ts';
  import { endTerminal, type RunningTerminal } from './terminal-client.ts';
  import {
    terminalActivity,
    terminalSummary,
    refreshTerminals
  } from './terminal-activity.svelte.ts';

  let {
    chat,
    inspect,
    removed
  }: {
    chat: string;
    inspect?: (id: string) => void;
    removed: (id: string) => void;
  } = $props();
  // The native shell returns tab details only on the owning chat route.
  onMount(refreshTerminals);
  const tabs = $derived(
    terminalActivity.rows.flatMap((row) => (row.chat === chat && row.detail ? [row.detail] : []))
  );
  let open = $state(false);
  let ending = $state('');
  $effect(() => {
    if (!tabs.length) open = false;
  });

  async function end(event: MouseEvent, tab: RunningTerminal) {
    if (!event.isTrusted || ending) return;
    ending = tab.ptyId;
    try {
      if (tab.phoneStart) {
        const phone = phoneTerminals.running.find((s) => s.id === tab.phoneStart);
        if (!phone) throw Error();
        phone.stop();
      } else {
        await endTerminal(chat, tab);
        removed(tab.ptyId);
      }
    } catch {
      toast('Couldn’t end this terminal. Check the list and try again.');
    } finally {
      ending = '';
      refreshTerminals();
    }
  }
</script>

{#if tabs.length}
  <ToolbarMenu
    label={terminalSummary(tabs.length)}
    bind:open
    align="start"
    width="w-72"
    onopen={refreshTerminals}
    class="h-7 gap-1.5 rounded-8 bg-accent-surface px-2 text-accent-label"
  >
    {#snippet trigger()}
      <Icon name="terminal" size={16} />{tabs.length}
      <span class="size-1.5 rounded-full bg-status-success"></span>
    {/snippet}
    <p class="px-2 py-1.5 text-caption font-semibold text-content-muted">Running terminals</p>
    {#each tabs as tab (tab.ptyId)}
      {@const title = tab.phoneStart ? 'Phone terminal' : tab.title + ' ' + tab.number}
      <div class="flex items-center gap-1">
        <button
          type="button"
          disabled={!inspect || !!tab.phoneStart || !!ending}
          class="flex min-w-0 flex-1 items-center gap-2 rounded-8 px-2 py-2 text-start enabled:hover:bg-surface-inset"
          title={inspect && !tab.phoneStart ? 'Show ' + title : undefined}
          aria-label={inspect && !tab.phoneStart ? 'Show ' + title : title}
          onclick={() => {
            open = false;
            inspect?.(tab.ptyId);
          }}
        >
          <Icon name="terminal" size={16} class="shrink-0 text-accent-label" />
          <span class="truncate">{title}</span>
          {#if tab.remote}<span class="text-caption text-content-muted">SSH</span>{/if}
        </button>
        <button
          type="button"
          class="rounded-8 px-2 py-1.5 text-status-danger-label hover:bg-surface-inset disabled:opacity-50"
          disabled={!!ending}
          aria-label={'End ' + title}
          onclick={(e) => end(e, tab)}
        >
          {ending === tab.ptyId ? 'Ending…' : 'End'}
        </button>
      </div>
    {/each}
    <p class="mt-1 border-t border-border-subtle px-2 pt-2 pb-1 text-caption text-content-muted">
      {tabs.some((t) => t.remote)
        ? 'End closes the SSH connection. Remote jobs may keep running.'
        : 'End stops the shell and its running jobs.'}
    </p>
  </ToolbarMenu>
{/if}
