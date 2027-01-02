<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import { pulls, resources } from './pulls.svelte.ts';
  import { pullTone, pullIcon } from './pull-summary.ts';
  import { pullLabels } from './pull-status.ts';
  import { logService } from './resources.ts';
  import ServerLogSession from './ServerLogSession.svelte';
  let {
    chat,
    owners,
    local,
    outputs = [],
    children
  }: {
    chat: string;
    owners?: Map<string, string>;
    local: boolean;
    outputs?: { id: string; label: string; activate: () => void }[];
    children?: Snippet;
  } = $props();
  const previews = getPreviewTabs()!;
  const bottom = $derived(previews.layout.bottom);
  const logs = $derived(previews.tabs.filter((t) => t.log && local));
  const servers = $derived(bottom.open && bottom.tab === 'servers');
  const pull = $derived(local ? pulls.rows[chat] : undefined);
  function allowed(id: string) {
    const row = logService(resources, id);
    return !row || row.chat === chat || owners?.has(row.chat);
  }
</script>

{#if bottom.open && bottom.tab === 'checks'}
  <section
    aria-label="Checks and output"
    class="absolute inset-0 overflow-y-auto p-3 text-small text-content-secondary"
  >
    {#if pull}
      <button
        class="pressable flex w-full items-center gap-2 px-2 min-h-9 text-start rounded-8 hover:bg-surface-card-hover"
        onclick={() => previews.showRight('changes')}
        title="Review pull request in Changes"
      >
        <Icon name={pullIcon(pull.state)} class={pullTone(pull.state)} size={16} />
        <span class="truncate">{pull.repo} #{pull.number}</span>
        <span class="ms-auto">{pullLabels[pull.state]}</span>
        <Icon name="chevron-right" size={15} />
      </button>
    {/if}
    {#each outputs as output (output.id)}
      <button
        class="pressable flex w-full items-center gap-2 px-2 min-h-9 text-start rounded-8 hover:bg-surface-card-hover"
        onclick={output.activate}
      >
        <Icon name="terminal" size={16} /><span class="truncate">{output.label}</span>
        <span class="ms-auto">Output</span><Icon name="chevron-right" size={15} />
      </button>
    {:else}
      {#if !pull}<p class="p-2">Action output and pull request checks appear here.</p>{/if}
    {/each}
  </section>
{/if}
<section
  aria-label="Servers and logs"
  class={['absolute inset-0 flex min-h-0 min-w-0 flex-col text-small', { hidden: !servers }]}
>
  {#if logs.length}
    <div
      class="flex shrink-0 gap-1 items-center overflow-x-auto border-b border-border-subtle p-1 text-caption"
    >
      <button
        type="button"
        class="pressable flex items-center gap-1 px-2 h-7 shrink-0 rounded-8 hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
        aria-pressed={!previews.log}
        onclick={() => (previews.log = '')}
      >
        <Icon name="list" size={16} /> All servers
      </button>
      {#each logs as tab (tab.id)}
        <div
          class={[
            'flex shrink-0 rounded-8 items-center',
            { 'bg-accent-surface': tab.id === previews.log }
          ]}
        >
          <button
            class="px-2 h-7 max-w-52 truncate aria-pressed:text-accent-label"
            title={tab.name}
            aria-pressed={tab.id === previews.log}
            onclick={() => (previews.log = tab.id)}
          >
            {tab.name}
          </button>
          <button
            class="pressable grid size-7 place-items-center rounded-8 text-content-secondary hover:bg-surface-card-hover"
            aria-label={'Close ' + tab.name}
            title={'Close ' + tab.name}
            onclick={() => previews.close(tab.id)}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      {/each}
    </div>
  {/if}
  <div class={['min-h-0 flex-1 overflow-y-auto p-2', { hidden: !!previews.log && local }]}>
    {@render children?.()}
    {#if !local}<p class="p-2 text-content-secondary">
        Local servers aren’t available for this project.
      </p>{/if}
  </div>
  {#each logs as tab (tab.id)}
    {#if allowed(tab.id)}
      {const active = $derived(servers && previews.log === tab.id)}
      <div class={['flex min-h-0 flex-1 flex-col', { hidden: !active }]}>
        <ServerLogSession id={tab.id} {active} />
      </div>
    {/if}
  {/each}
</section>
