<script lang="ts">
  import { onMount } from 'svelte';
  import { chats } from '#lib/chats/store.svelte.ts';
  import { activityName } from '#lib/chats/progress.ts';
  import type { RestartItem } from '#lib/server/restart-review.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { updates, choose, stopWork } from './updates.svelte.ts';

  let { work, waiting }: { work: RestartItem[]; waiting: boolean } = $props();
  let dialog: HTMLDialogElement;
  const uid = $props.id();
  const targets = $derived(work.filter((w) => w.stoppable).map((w) => w.key));
  const terminal = (w: RestartItem) => ['terminal', 'phone', 'remote'].includes(w.kind);
  const agent = (w: RestartItem) => w.kind === 'agent' || w.kind === 'run';
  function close() {
    if (!updates.saving) updates.review = undefined;
  }
  onMount(() => dialog.showModal());
  function detail(w: RestartItem) {
    switch (w.kind) {
      case 'terminal':
        return 'Terminal running';
      case 'remote':
        return 'SSH terminal connected';
      case 'phone':
        return 'Terminal opened from your phone';
      case 'agent':
        return w.provider ? activityName(w.provider) + ' is working' : 'Agent working';
      case 'run':
        return 'Agent run';
      case 'preview':
        return 'Preview running';
      case 'approval':
        return 'Waiting for approval';
      case 'save':
        return 'Finishing a save';
      case 'send':
        return 'Sending a message';
      case 'finishing':
        return 'Finishing background work';
    }
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="{uid}-title"
  aria-describedby="{uid}-summary"
  class="bg-surface-card text-content-primary border-border-subtle rounded-16 shadow-xl m-auto w-[min(31rem,94vw)] border p-5 backdrop:bg-surface-window/75"
  oncancel={(e) => {
    e.preventDefault();
    close();
  }}
>
  <div class="flex items-center justify-between gap-2">
    <h2 id="{uid}-title" class="font-display text-heading font-semibold">Restart to update Uuli</h2>
    <Button
      size="sm"
      variant="quiet"
      class="w-7 px-0"
      aria-label="Close"
      disabled={updates.saving}
      onclick={close}
    >
      <Icon name="x" size={16} />
    </Button>
  </div>
  <p id="{uid}-summary" class="text-body text-content-secondary mt-1">
    {#if work.length}
      {waiting
        ? 'Uuli will restart when this work finishes.'
        : !targets.length
          ? 'Uuli needs a moment to finish this work.'
          : work.some(terminal)
            ? 'Open a chat to save your work, or stop it here. Open terminals will keep Uuli waiting.'
            : 'You can wait for this work to finish or stop it here.'}
    {:else}
      {waiting ? 'Restarting soon…' : 'Everything’s finished. You can restart now.'}
    {/if}
  </p>
  {#if work.length}
    <ul
      class="divide-border-subtle border-border-subtle rounded-12 mt-4 max-h-[44vh] divide-y overflow-auto border"
    >
      {#each work as w (w.key)}
        {const chat = $derived(chats.list.find((c) => c.id === w.chat))}
        {const title = $derived(chat?.sidebarTitle || chat?.title || 'Open chat')}
        <li class="flex items-center gap-3 py-2 ps-3 pe-2">
          <span class="text-accent-label">
            <Icon
              name={terminal(w)
                ? 'terminal'
                : w.kind === 'preview'
                  ? 'server'
                  : agent(w)
                    ? 'sparkle'
                    : 'refresh'}
              size={18}
            />
          </span>
          <div class="text-small min-w-0 flex-1">
            {#if w.chat}
              <a
                class="text-accent-label block truncate font-semibold hover:underline"
                href={'/chats/' + encodeURIComponent(w.chat)}
                {title}
                onclick={close}
              >
                {title}
              </a>
            {/if}
            <div class="text-content-secondary truncate">
              {detail(w)}{#if w.label && (terminal(w) || (chat && !chat.private))}
                · {w.label}{/if}{#if w.queued}
                · {w.queued} queued{/if}
            </div>
          </div>
          {#if w.stoppable}
            <Button
              variant="danger"
              size="sm"
              disabled={updates.saving}
              aria-label={'Stop ' + detail(w) + ' · ' + title}
              onclick={() => stopWork([w.key])}
            >
              Stop
            </Button>
          {:else}
            <span class="text-small text-content-muted pe-2">Finishing…</span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if targets.length}
    <p class="text-small text-content-secondary mt-3">
      {#if work.some(agent)}Edits may be incomplete.{/if}
      {#if work.some((w) => w.queued)}Queued messages will stay in chat without running.{/if}
      {#if work.some(terminal)}Unsaved terminal work may be lost.{/if}
      {#if work.some((w) => w.kind === 'remote')}Remote processes may keep running.{/if}
    </p>
  {/if}
  {#if updates.problem}<p role="alert" class="text-small text-status-danger-label mt-2">
      {updates.problem}
    </p>{/if}
  <div class="mt-5 flex flex-wrap items-center justify-end gap-2">
    {#if targets.length}
      <Button variant="danger" disabled={updates.saving} onclick={() => stopWork(targets, true)}>
        Stop all and restart
      </Button>
    {/if}
    {#if waiting}
      <Button variant="secondary" disabled={updates.saving} onclick={() => choose('later')}>
        Cancel restart
      </Button>
    {:else}
      <Button disabled={updates.saving} onclick={() => choose(work.length ? 'wait' : 'now')}>
        {work.length ? 'Wait and restart' : 'Restart now'}
      </Button>
    {/if}
  </div>
</dialog>
