<script lang="ts">
  import { tick } from 'svelte';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import { logService } from './resources.ts';
  import { resources } from './pulls.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';

  let {
    changes = false,
    count = 0,
    mac = false
  }: { changes?: boolean; count?: number; mac?: boolean } = $props();
  const previews = getPreviewTabs()!;
  let strip = $state<HTMLElement>();

  function selected() {
    return strip?.querySelector<HTMLButtonElement>('[aria-current="page"]');
  }

  $effect(() => {
    previews.active;
    const button = selected();
    if (button && previews.active) {
      button.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      button.focus({ preventScroll: true });
    }
  });

  async function close(id: string) {
    previews.close(id);
    await tick();
    if (strip) selected()?.focus();
    else {
      const buttons = document.getElementById(id)?.querySelectorAll('button');
      if (buttons?.length) buttons[buttons.length - 1].focus();
    }
  }

  async function move(event: KeyboardEvent, id: string) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key === 'Delete' && id && id !== 'changes') {
      event.preventDefault();
      await close(id);
      return;
    }
    const ids = ['', ...(changes ? ['changes'] : []), ...previews.tabs.map((t) => t.id)];
    const i = ids.indexOf(id);
    const step = strip && getComputedStyle(strip).direction === 'rtl' ? -1 : 1;
    let next: number;
    switch (event.key) {
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = ids.length - 1;
        break;
      case 'ArrowRight':
        next = i + step;
        break;
      case 'ArrowLeft':
        next = i - step;
        break;
      default:
        return;
    }
    event.preventDefault();
    previews.active = ids[(next + ids.length) % ids.length];
    await tick();
    selected()?.focus();
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (
      changes &&
      !e.defaultPrevented &&
      !e.isComposing &&
      !e.repeat &&
      !e.altKey &&
      e.shiftKey &&
      (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
      e.key.toLowerCase() === 'd' &&
      !document.querySelector('dialog[open],[aria-modal=true]')
    ) {
      e.preventDefault();
      previews.active = previews.reviewing ? '' : 'changes';
      void tick().then(() => selected()?.focus({ preventScroll: true }));
    }
  }}
/>
{#if changes || previews.tabs.length}
  <nav
    bind:this={strip}
    aria-label="Chat and previews"
    class="flex min-w-0 shrink-0 items-stretch gap-2 border-b border-border-subtle bg-surface-card ps-3 text-small"
  >
    <button
      type="button"
      class="tab my-1.5 min-h-8 gap-2 px-3"
      aria-current={!previews.active ? 'page' : undefined}
      onkeydown={(event) => move(event, '')}
      onclick={() => (previews.active = '')}
    >
      <Icon name="chat" size={17} />
      Chat
    </button>
    {#if changes}
      <button
        type="button"
        class="tab my-1.5 min-h-8 gap-2 px-3"
        title={'Review changes (' + (mac ? '⌘⇧D' : 'Ctrl+Shift+D') + ')'}
        aria-current={previews.reviewing ? 'page' : undefined}
        onkeydown={(event) => move(event, 'changes')}
        onclick={() => (previews.active = 'changes')}
      >
        <Icon name="layers" size={17} />Changes
        {#if count}<span class="text-caption rounded-6 bg-surface-inset px-1.5 tabular-nums">
            {count}
          </span>{/if}
      </button>
    {/if}
    {#if previews.tabs.length}<span class="my-3 border-s border-border-subtle"></span>{/if}
    <div class="flex min-w-0 gap-1 overflow-x-auto py-1.5 pe-3">
      {#each previews.tabs as tab (tab.id)}
        <div class="tab pe-1" class:current={previews.active === tab.id}>
          <button
            type="button"
            class="flex min-w-0 items-center gap-2 rounded-6 py-1.5 ps-2.5 pe-2"
            title={tab.name}
            aria-current={previews.active === tab.id ? 'page' : undefined}
            onkeydown={(event) => move(event, tab.id)}
            onclick={() => (previews.active = tab.id)}
          >
            {#if tab.log}
              {@const service = logService(resources, tab.id)}
              <span class="relative">
                <Icon name="server" size={16} />
                {#if service && !service.exit}
                  <span
                    class="absolute -end-0.5 -inset-be-0.5 size-2 rounded-full border border-surface-card bg-status-success"
                    aria-label="Live"
                    role="img"
                  ></span>
                {/if}
              </span>
            {:else}
              <Icon name={tab.web ? 'globe' : tab.image ? 'image' : 'file'} size={16} />
            {/if}
            <span class="max-w-48 truncate">{tab.name}</span>
          </button>
          <button
            type="button"
            class="grid size-6 shrink-0 place-items-center rounded-6 hover:bg-surface-inset hover:text-content-primary"
            aria-label={'Close ' + tab.name}
            title={'Close ' + tab.name}
            onclick={() => close(tab.id)}
          >
            <Icon name="x" size={15} />
          </button>
        </div>
      {/each}
    </div>
  </nav>
{/if}

<style>
  .tab {
    display: flex;
    flex: none;
    align-items: center;
    border-radius: var(--radius-8);
    font-weight: 500;
    color: var(--color-content-secondary);
  }
  .tab:hover {
    background: var(--color-surface-card-hover);
    color: var(--color-content-primary);
  }
  .tab.current,
  .tab[aria-current] {
    background: var(--color-surface-page);
    color: var(--color-accent-label);
    box-shadow: inset 0 0 0 1px var(--color-accent-line);
  }
  button:focus-visible {
    outline-offset: -2px;
  }
</style>
