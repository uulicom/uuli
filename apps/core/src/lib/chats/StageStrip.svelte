<script lang="ts">
  import type { Snippet } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import Drawer from '../ui/Drawer.svelte';
  import Icon from '../ui/Icon.svelte';
  import { runActivityLink, type SidebarRun } from './sidebar-runs.ts';
  import WorkerPlan from './WorkerPlan.svelte';

  let {
    run,
    id,
    thread,
    multi = false
  }: { multi?: boolean; run?: SidebarRun; id: string; thread?: Snippet<[Snippet]> } = $props();
  let expanded = $state(false);
  let railWidth = $state(0);
  $effect(() => {
    if (railWidth) expanded = false;
  });
  afterNavigate(() => (expanded = false));
</script>

{#snippet parent()}
  {#if run}
    <a
      class="inline-flex items-center gap-1.5 text-content-secondary hover:text-content-link hover:underline shrink-0"
      href={'/chats/' + encodeURIComponent(run.parent)}
    >
      <Icon name="chat" size={14} />Parent chat
    </a>
  {/if}
{/snippet}

{#snippet navigation()}
  {#if run}
    <nav aria-label="Worker navigation" class="flex min-w-0 items-center gap-1 text-small">
      <a
        aria-label="Back to team chat"
        title="Back to team chat"
        href={runActivityLink(run)}
        class="pressable inline-flex h-8 items-center gap-1.5 px-2.5 rounded-8 bg-accent-surface text-accent-label font-semibold hover:underline"
      >
        <Icon name="arrow-right" class="rotate-180" size={15} /><span class="breadcrumb">
          Team chat
        </span>
      </a>
      <span class="breadcrumb">{@render parent()}</span>
      <button
        type="button"
        aria-label="Plan"
        title="Plan"
        aria-haspopup="dialog"
        aria-expanded={expanded}
        onclick={() => (expanded = true)}
        class="plan-button pressable inline-flex items-center gap-1.5 h-8 px-2.5 rounded-8 font-medium bg-surface-card text-content-primary hover:bg-surface-card-hover border border-border-subtle"
      >
        <Icon name="flow" size={15} /><span class="breadcrumb">Plan</span>
      </button>
    </nav>
  {/if}
{/snippet}

<div class={['h-full flex min-h-0', { workspace: !!run && !multi }]}>
  <div class="flex min-w-0 flex-1 flex-col">
    {#if thread}{@render thread(navigation)}{:else}{@render navigation()}{/if}
  </div>
  {#if run}
    <aside
      aria-label="Workflow plan"
      bind:clientWidth={railWidth}
      class="shrink-0 flex-col bg-surface-window border-s border-border-subtle px-4 pt-10"
    >
      {#if railWidth}<WorkerPlan {run} {id} />{/if}
    </aside>
    {#if expanded}
      <Drawer title="Plan" size="md" onclose={() => (expanded = false)}>
        <WorkerPlan {run} {id} drawer close={() => (expanded = false)} />
        {#snippet footer()}{@render parent()}{/snippet}
      </Drawer>
    {/if}
  {/if}
</div>

<style>
  @container chat-header (max-width: 58rem) {
    .breadcrumb {
      display: none;
    }
  }
  .workspace {
    container: worker / inline-size;
  }
  aside {
    display: none;
    inline-size: clamp(20rem, 27cqi, 23rem);
  }
  @container worker (min-width: 50rem) {
    aside {
      display: flex;
    }
    .plan-button {
      display: none;
    }
  }
</style>
