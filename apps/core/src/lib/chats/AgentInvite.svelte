<script lang="ts">
  import { tick } from 'svelte';
  import { get } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { agentsLink, roleLabel, starterIds, type TeamLibrary } from './team.ts';
  import AgentFace from './AgentFace.svelte';
  import AgentEditor from './AgentEditor.svelte';
  import AgentPlan from './AgentPlan.svelte';
  import type { AgentDefinition } from '@uuli/contract';
  let {
    parent,
    folder,
    context,
    text,
    answer,
    box,
    clear,
    conversation,
    consult
  }: {
    parent: string;
    folder: string;
    context?: string | null;
    text: string;
    answer: string;
    box?: HTMLTextAreaElement;
    clear: () => void;
    conversation?: TeamLibrary;
    consult?: (id: string, brief: string) => void;
  } = $props();
  let button = $state(false);
  let dismissed = $state<string>();
  let creating = $state(false);
  let picked = $state<AgentDefinition[]>([]);
  let library = $state.raw<TeamLibrary>();
  let active = $state(0);
  let revision = $state(0);
  let problem = $state(false);
  let root = $state<HTMLElement>();
  const mention = $derived(/(?:^|\s)@([\p{L}\p{N}_-]*)$/u.exec(text));
  const open = $derived(
    !creating && !picked.length && (button || (!!mention && text !== dismissed))
  );
  const directId = $derived(context?.startsWith('agent:') ? context.slice(6) : undefined);
  const needed = $derived(!!conversation || open || creating || !!picked.length);
  const list = $derived((library?.agents ?? []).filter((a) => a.id !== directId));
  const matches = $derived(
    [
      ...starterIds.flatMap((id) => list.filter((a) => a.id === id)),
      ...list.filter((a) => !starterIds.includes(a.id))
    ].filter((a) =>
      (a.name + ' ' + roleLabel(a)).toLowerCase().includes(mention?.[1]?.toLowerCase() ?? '')
    )
  );
  const suggested = $derived(
    directId && library?.project && /\b(have|ask|hand off to|bring in|then)\b/i.test(text)
      ? list
          .filter((a) => text.toLowerCase().includes(a.name.toLowerCase()))
          .sort(
            (a, b) =>
              text.toLowerCase().indexOf(a.name.toLowerCase()) -
              text.toLowerCase().indexOf(b.name.toLowerCase())
          )
          .slice(0, 20)
      : []
  );
  let newId = $state('');
  $effect(() => {
    if (!needed && !newId) return;
    if (conversation && !newId && !revision) {
      library = conversation;
      return;
    }
    void revision;
    let stale = false;
    const created = newId;
    problem = false;
    get<TeamLibrary>('/api/agents?library&folder=' + encodeURIComponent(folder))
      .then((data) => {
        if (stale) return;
        library = data;

        const agent = created && data.agents.find((a) => a.id === created);
        if (agent) {
          choose(agent);
          newId = '';
        }
      })
      .catch(() => {
        if (!stale) problem = true;
      });
    return () => {
      stale = true;
    };
  });
  $effect(() => {
    void text;
    active = 0;
  });
  function close() {
    button = false;
    dismissed = text;
    picked = [];
    void tick().then(() => box?.focus());
  }
  export function show() {
    button = true;
    box?.focus();
  }
  function choose(agent: AgentDefinition) {
    if (!consult) {
      picked = [agent];
      return;
    }
    const draft = text.slice(0, mention?.index ?? text.length).trim();
    close();
    consult(agent.id, draft);
  }
  export function keydown(e: KeyboardEvent) {
    if (!open || e.isComposing) return false;
    if (e.key === 'Escape') {
      close();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % (matches.length || 1);
      root?.querySelectorAll('[data-agent]')[active]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && !e.shiftKey && matches[active]) choose(matches[active]);
    else return false;
    e.preventDefault();
    return true;
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (open && e.target instanceof Node && !root?.contains(e.target) && e.target !== box) {
      button = false;
      dismissed = text;
    }
  }}
  onkeydown={(e) => {
    if (open && e.key === 'Escape') close();
  }}
/>
<div class="relative" bind:this={root}>
  <button
    type="button"
    class="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-small font-medium text-content-secondary hover:bg-accent-surface hover:text-accent-label aria-expanded:bg-accent-surface aria-expanded:text-accent-label"
    aria-expanded={open}
    onclick={() => {
      if (open) close();
      else {
        button = true;
        box?.focus();
      }
    }}
  >
    <Icon name="at" size={15} />Bring in an agent
  </button>
  {#if open}
    <div
      class="absolute start-0 bottom-full z-30 mb-3 w-[min(25rem,72vw)] rounded-16 border border-border-subtle bg-surface-card p-2.5 text-small shadow-2"
      role="group"
      aria-label="Choose an agent"
    >
      <div class="mb-1.5 flex items-center justify-between gap-2 px-2 py-1.5">
        <strong>Bring in an agent</strong>
        {#if library?.profiles.length}<button
            type="button"
            class="flex items-center gap-1 text-accent-label"
            onclick={() => (creating = true)}
          >
            <Icon name="plus" size={15} />New agent
          </button>{/if}
      </div>
      <div class="max-h-[min(36vh,20rem)] overflow-auto">
        {#if problem}<button type="button" class="p-3" onclick={() => revision++}>
            Couldn’t load agents. Retry
          </button>
        {:else if library}
          {#each matches as agent, i}
            <button
              type="button"
              data-agent
              class="flex w-full items-center gap-3 rounded-10 px-3 py-2.5 text-start hover:bg-surface-inset {active ===
              i
                ? 'bg-accent-surface'
                : ''}"
              onclick={() => choose(agent)}
            >
              <AgentFace {agent} size={38} />
              <span class="min-w-0 flex-1 text-content-secondary">
                <span class="block truncate">
                  <strong class="text-content-primary">{agent.name}</strong> · {roleLabel(agent)}
                </span><span class="mt-1 block truncate text-caption">{agent.instructions}</span>
              </span>
              {#if active === i}<span class="text-accent-label">↵</span>{/if}
            </button>
          {:else}<p class="p-3 text-content-secondary">No matching agents.</p>{/each}
        {:else}<p class="p-3">Loading agents…</p>{/if}
      </div>
      <a
        href={agentsLink(folder, 'workflows')}
        class="mt-2 flex items-center gap-2 border-t border-border-subtle px-2 pt-3 pb-1 text-content-secondary hover:text-accent-label"
      >
        <Icon name="flow" />Use a workflow instead<span class="ms-auto">
          <Icon name="chevron-right" />
        </span>
      </a>
    </div>
  {/if}
</div>
{#if !open && suggested.length}<button
    type="button"
    class="text-small font-medium text-accent-label"
    onclick={() => (picked = suggested)}
  >
    Review handoff to {suggested.map((a) => a.name).join(' → ')}
  </button>{/if}
{#if library && creating}
  <AgentEditor
    {folder}
    copy={false}
    profiles={library.profiles}
    close={() => (creating = false)}
    saved={(id) => {
      newId = id;
      creating = false;
      revision++;
    }}
  />
{:else if library && picked.length}
  <AgentPlan
    {library}
    {parent}
    {folder}
    selected={picked}
    brief={[answer, text.slice(0, mention?.index ?? text.length).trim()]
      .filter(Boolean)
      .join('\n\n')}
    {close}
    done={() => {
      close();
      clear();
    }}
  />
{/if}
