<script lang="ts">
  import { atCursor, recipients, routing, reviewSuggestion } from './mentions.ts';
  import { AI_NAME } from './progress.ts';
  import { tick, untrack } from 'svelte';
  import { Portal } from 'bits-ui';
  import { platform } from '#lib/platform.svelte.ts';
  import { get } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { agentsLink, limitedGuest, roleLabel, starterIds, type TeamLibrary } from './team.ts';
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
    reviewable = false,
    box,
    clear,
    conversation,
    change
  }: {
    parent: string;
    folder: string;
    context?: string | null;
    text: string;
    answer: string;
    reviewable?: boolean;
    box?: HTMLTextAreaElement;
    clear: () => void;
    conversation?: TeamLibrary;
    change: (value: string) => void;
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
  let panel = $state<HTMLElement>();
  let inserted = $state<{ before: string; after: string; at: number }>();
  const workSessions = $derived(platform.worktreeHandoffs);
  let cursor = $state({ start: 0, end: 0 });
  function position() {
    if (!box) return;
    if (cursor.start !== box.selectionStart || cursor.end !== box.selectionEnd)
      dismissed = undefined;
    cursor = { start: box.selectionStart, end: box.selectionEnd };
  }
  $effect(() => {
    const el = box;
    if (!el) return;
    const events = ['input', 'keyup', 'click', 'select', 'selectionchange'];
    for (const event of events) el.addEventListener(event, position);
    untrack(position);
    return () => {
      for (const event of events) el.removeEventListener(event, position);
    };
  });
  let planText = $state('');
  const mention = $derived(atCursor(text, cursor.start, cursor.end));
  const open = $derived(
    !creating && !picked.length && (button || (!!mention && text !== dismissed))
  );
  const directId = $derived(context?.startsWith('agent:') ? context.slice(6) : undefined);
  // The composer scrolls independently. Place the picker outside its clip
  // and keep it above the trigger as the draft grows or the window resizes.
  $effect(() => {
    const trigger = root;
    const menu = panel;
    if (!open || !trigger || !menu) return;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const start =
        getComputedStyle(trigger).direction === 'rtl' ? innerWidth - rect.right : rect.left;
      const top = Math.max(160, rect.top - 10);
      menu.style.insetInlineStart =
        Math.max(12, Math.min(start, innerWidth - menu.offsetWidth - 12)) + 'px';
      menu.style.insetBlockEnd = innerHeight - top + 'px';
      menu.style.maxBlockSize = top - 12 + 'px';
    };
    const observer = new ResizeObserver(place);
    observer.observe(trigger.closest('form') ?? trigger);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    place();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  });
  const needed = $derived(
    (reviewable && !library) ||
      !!conversation ||
      /(?:^|\s)@/u.test(text) ||
      open ||
      creating ||
      !!picked.length
  );
  const list = $derived((library?.agents ?? []).filter((a) => a.id !== directId));
  const review = $derived(
    reviewable && !text && !open && !problem && !picked.length
      ? reviewSuggestion(library, directId)
      : undefined
  );
  const tokens = $derived(recipients(text, list));
  const tagged = $derived(Array.from(new Map(tokens.map((t) => [t.agent.id, t.agent])).values()));
  const host = $derived(library?.agents.find((a) => a.id === directId)?.name ?? 'Uuli');
  const leading = $derived(routing(text, tokens));
  const routeKey = $derived(JSON.stringify([tagged.map((a) => a.id), leading.map((a) => a.id)]));
  let override = $state<{ key: string; guests: boolean }>();
  const asking = $derived(override?.key === routeKey ? (override.guests ? tagged : []) : leading);
  let expanded = $state(false);
  const people = $derived(asking.length ? asking : tagged);
  export function addresses() {
    return { agents: asking, library, loading: !library && /(?:^|\s)@/u.test(text) };
  }
  function remove(id: string) {
    let edited = text;
    for (const t of tokens.slice().reverse())
      if (t.agent.id === id)
        edited = edited.slice(0, t.start) + edited.slice(t.end).replace(/^ /, '');
    change(edited);
    box?.focus();
  }
  const matches = $derived(
    [
      ...starterIds.flatMap((id) => list.filter((a) => a.id === id)),
      ...list.filter((a) => !starterIds.includes(a.id))
    ].filter((a) => (a.name + ' ' + roleLabel(a)).toLowerCase().includes(mention?.query ?? ''))
  );
  const suggested = $derived(
    workSessions &&
      directId &&
      library?.project &&
      /\b(have|ask|hand off to|bring in|then)\b/i.test(text)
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
  function close(focus = true) {
    button = false;
    const marker = inserted;
    inserted = undefined;
    // Escape or clicking away should not leave a draft created by the button.
    if (marker && text === marker.after) {
      change(marker.before);
      dismissed = marker.before;
      if (focus) void tick().then(() => box?.setSelectionRange(marker.at, marker.at));
    } else dismissed = text;
    picked = [];
    if (focus) void tick().then(() => box?.focus());
  }
  function insert(value: string, start: number, end: number) {
    change(text.slice(0, start) + value + text.slice(end));
    const at = start + value.length;
    cursor = { start: at, end: at };
    void tick().then(() => {
      box?.focus();
      box?.setSelectionRange(at, at);
    });
  }
  export function show() {
    if (!box) return;
    const at = box.selectionStart;
    if (!mention) {
      const marker = (at && !/\s/.test(text[at - 1]) ? ' ' : '') + '@';
      inserted = {
        before: text,
        after: text.slice(0, at) + marker + text.slice(box.selectionEnd),
        at
      };
      insert(marker, at, box.selectionEnd);
    }
    button = false;
    dismissed = undefined;
  }
  function choose(agent: AgentDefinition) {
    inserted = undefined;
    const name =
      recipients('@' + agent.name, list)[0]?.agent.id === agent.id ? agent.name : agent.slug;
    const end = mention?.end ?? cursor.end;
    insert(
      '@' + name + (/^\s/.test(text.slice(end)) ? '' : ' '),
      mention?.start ?? cursor.start,
      end
    );
    button = false;
  }
  export async function handoff(message?: string) {
    planText = message ?? [answer, text.replace(/(?:^|\s)@$/, '')].filter(Boolean).join('\n\n');
    if (!library)
      try {
        library = await get<TeamLibrary>(
          '/api/agents?library&folder=' + encodeURIComponent(folder)
        );
      } catch {
        problem = true;
        button = true;
        return;
      }
    const first = list.find((a) => a.role === 'build') ?? list[0];
    if (!first) return;
    button = false;
    dismissed = text;
    picked = tagged.length ? tagged : [first];
  }
  export function keydown(e: KeyboardEvent) {
    if (!open || e.isComposing) return false;
    if (e.key === 'Escape') {
      close();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % (matches.length || 1);
      panel?.querySelectorAll('[data-agent]')[active]?.scrollIntoView({ block: 'nearest' });
    } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && matches[active])
      choose(matches[active]);
    else return false;
    e.preventDefault();
    return true;
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (
      open &&
      e.target instanceof Node &&
      !root?.contains(e.target) &&
      !panel?.contains(e.target) &&
      e.target !== box
    ) {
      close(false);
    }
  }}
  onkeydown={(e) => {
    if (open && e.key === 'Escape' && !e.defaultPrevented) close();
  }}
/>
{#if review}
  {@const suggestion = review}
  <button
    type="button"
    class="pressable text-small inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 font-medium text-accent-label hover:bg-accent-surface"
    title="Prepare a review request you can edit"
    onclick={() => {
      if (!text && reviewable) insert(suggestion.message, 0, 0);
    }}
  >
    <AgentFace agent={suggestion.agent} size={20} /><span class="truncate">
      Ask {suggestion.agent.name} to review
    </span>
  </button>
{/if}
<div class="relative" bind:this={root}>
  <button
    type="button"
    class="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-small font-medium text-content-secondary hover:bg-accent-surface hover:text-accent-label aria-expanded:bg-accent-surface aria-expanded:text-accent-label"
    aria-expanded={open}
    onclick={() => {
      if (open) close();
      else show();
    }}
  >
    <Icon name="at" size={15} />Invite agent
  </button>
  {#if open}
    <Portal>
      <div
        bind:this={panel}
        class="fixed z-40 flex flex-col w-[min(25rem,72vw)] rounded-16 border border-border-subtle bg-surface-card p-2.5 text-small shadow-2"
        role="group"
        aria-label="Choose an agent"
      >
        <div class="mb-1.5 flex items-center justify-between gap-2 px-2 py-1.5">
          <strong>Invite agent</strong>
          {#if library?.profiles.length}<button
              type="button"
              class="flex items-center gap-1 text-accent-label"
              onclick={() => (creating = true)}
            >
              <Icon name="plus" size={15} />New agent
            </button>{/if}
        </div>
        <div class="min-h-0 max-h-[min(36vh,20rem)] overflow-auto">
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
                  </span><span class="block truncate text-caption">
                    {AI_NAME[agent.target.cli]} · {agent.target.model || 'Default model'} · {agent
                      .target.mode === 'auto' && !platform.can('live-commands')
                      ? 'Ask me'
                      : agent.target.mode}
                  </span><span class="mt-1 block truncate text-caption">{agent.instructions}</span>
                </span>
                {#if active === i}<span class="text-accent-label">↵</span>{/if}
              </button>
            {:else}<p class="p-3 text-content-secondary">No matching agents.</p>{/each}
          {:else}<p class="p-3">Loading agents…</p>{/if}
        </div>
        {#if workSessions && library?.project && list.length}<button
            type="button"
            class="mt-2 w-full border-t border-border-subtle px-2 pt-3 text-start text-accent-label"
            onclick={() => void handoff()}
          >
            Hand off to separate worktrees…
          </button>{/if}
        <a
          href={agentsLink(folder, 'workflows')}
          class="mt-2 flex items-center gap-2 border-t border-border-subtle px-2 pt-3 pb-1 text-content-secondary hover:text-accent-label"
        >
          <Icon name="flow" />{workSessions ? 'Use a workflow instead' : 'View workflows'}<span
            class="ms-auto"
          >
            <Icon name="chevron-right" />
          </span>
        </a>
      </div>
    </Portal>
  {/if}
</div>
{#if tagged.length}
  <div
    class="agent-route order-first basis-full min-w-0 text-small"
    role="group"
    aria-label="Message routing"
  >
    <div class="rounded-12 bg-accent-surface text-accent-label">
      <div class="route-line flex items-center justify-between gap-1 px-2 py-1">
        <button
          type="button"
          aria-expanded={expanded}
          onclick={() => (expanded = !expanded)}
          class="inline-flex gap-2 items-center min-w-0 rounded-8 py-1 px-1 font-medium hover:bg-surface-card"
        >
          <span class="faces flex shrink-0 -space-x-1.5">
            {#each people.slice(0, 4) as a (a.id)}
              <span class="grid rounded-full ring-2 ring-accent-surface">
                <AgentFace agent={a} size={21} />
              </span>
            {/each}
          </span>
          <span class="truncate">
            {#if asking.length}Asking {people.length === 1
                ? '@' + people[0].name
                : people.length + ' agents'} in chat
            {:else}To {host} · {people.length === 1
                ? '@' + people[0].name
                : people.length + ' references'}{/if}
          </span>
          <Icon
            name="chevron-down"
            class={expanded ? 'rotate-180 shrink-0' : 'shrink-0'}
            size={14}
          />
        </button>
        <button
          type="button"
          class="rounded-8 px-2 py-1 font-medium hover:bg-surface-card max-w-[46%] wrap-anywhere"
          onclick={() => {
            override = { key: routeKey, guests: !asking.length };
            expanded = false;
            box?.focus();
          }}
        >
          {asking.length ? 'Send to ' + host : 'Ask in chat'}
        </button>
      </div>
      {#if expanded}
        <div
          class="border-t border-border-subtle flex flex-wrap gap-1.5 p-2 overflow-y-auto max-h-32"
        >
          {#each people as a (a.id)}
            <button
              type="button"
              aria-label={'Remove ' + a.name}
              title={a.name + ' · ' + AI_NAME[a.target.cli]}
              class="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-surface-card px-2 py-1 font-medium hover:bg-surface-card-hover"
              onclick={() => remove(a.id)}
            >
              <AgentFace agent={a} size={20} /><span class="truncate">@{a.name}</span><Icon
                name="x"
                size={13}
                class="shrink-0"
              />
            </button>
          {/each}
        </div>
      {/if}
    </div>
    {#if asking.length && !limitedGuest(library, asking)}
      <p class="mt-1 text-caption text-content-muted">
        {Array.from(new Set(asking.map((a) => AI_NAME[a.target.cli]))).join(' · ')} · Guests can search
        this chat for up to three excerpts. With file access on, they can check run results and read project
        files.
      </p>
    {/if}
  </div>
{/if}
{#if !open && !tagged.length && suggested.length}<button
    type="button"
    class="text-small font-medium text-accent-label"
    onclick={() => {
      planText = [answer, text].filter(Boolean).join('\n\n');
      picked = suggested;
    }}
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
    brief={planText}
    {close}
    done={() => {
      close();
      clear();
    }}
  />
{/if}

<style>
  .agent-route {
    container-type: inline-size;
  }
  @container (max-width: 23rem) {
    .faces {
      display: none;
    }
    .route-line {
      font-size: var(--text-caption);
      padding-inline: 0.25rem;
    }
  }
  @container (max-width: 16rem) {
    .route-line {
      flex-direction: column;
      align-items: stretch;
    }
    .route-line button {
      max-width: 100%;
    }
  }
</style>
