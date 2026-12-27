<script lang="ts">
  import type { Snippet } from 'svelte';
  import { land } from '#lib/ui/motion.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import ProjectIcon from '#lib/chats/ProjectIcon.svelte';
  import ProjectPicker from '#lib/chats/ProjectPicker.svelte';
  import ProjectDiscovery from '#lib/chats/ProjectDiscovery.svelte';
  import {
    library,
    refreshProjects,
    importProjects,
    projectHref
  } from '#lib/chats/projects.svelte.ts';
  import { suggestedProjects, type Project } from '#lib/chats/projects.ts';
  import ResumeWork from './ResumeWork.svelte';
  import { watch } from '#lib/shell/watch.svelte.ts';
  import { packingStarter, starters } from './starts.ts';

  let {
    busy,
    choice,
    attached,
    text,
    empty,
    suggest,
    selected = $bindable(),
    returning = $bindable(),
    open = $bindable(),
    ideas,
    focus
  }: {
    returning?: boolean;
    open?: 'make' | 'team' | 'work';
    ideas: Snippet;
    busy: boolean;
    choice: import('../chats/models.ts').ChatChoice | null;
    attached: boolean;
    text: string;
    empty: boolean;
    suggest: (prompt: string) => void;
    selected: Project | undefined;
    focus: () => void;
  } = $props();

  let picking = $state(false);
  let discovering = $state(false);
  const canResume = $derived(!selected && !attached && watch.view?.chatSetup !== 'private-mode');
  const matches = $derived(suggestedProjects(library.projects, text));
  const list = $derived((matches.length ? matches : library.projects).slice(0, 3));
  const pack = {
    name: 'Make a packing list',
    hint: 'Try a checklist you can edit and save.',
    icon: 'list' as const,
    run: () => suggest(packingStarter.text)
  };
  const poll = {
    name: 'Build a family poll',
    hint: 'Have your agents write, build and review it together.',
    icon: 'flow' as const,
    run: () =>
      suggest(
        'Propose a team handoff for an interactive family poll. Have one agent write a fun question, another build the poll, and a third review it. Let me try it locally.'
      )
  };
  const bring = {
    name: 'Bring in existing work',
    hint: 'Open a folder or bring in a recent AI conversation.',
    icon: 'folder' as const,
    run: () => toggle('work')
  };

  function select(p?: Project) {
    selected = p;
    picking = false;
    open = undefined;
    focus();
  }
  function toggle(k: typeof open) {
    open = open === k ? undefined : k;
    if (open === 'work') void refreshProjects();
  }
  $effect(() => {
    if (!empty && open && open !== 'work') open = undefined;
  });
</script>

{#snippet firstSteps(experienced: boolean)}
  <section class="mt-4" aria-label="Ways to start">
    <div class="flex items-center justify-between px-1.5">
      <h2 class="font-display text-body font-semibold">A few ways to start</h2>
      <button
        type="button"
        class="pressable text-small text-accent-label inline-flex items-center gap-2 rounded-8 px-2 py-1 hover:bg-surface-inset"
        onclick={() => toggle('make')}
      >
        More ideas <Icon name="arrow-right" size={15} />
      </button>
    </div>
    <div class="mt-1.5 divide-y divide-border-subtle">
      {#each experienced ? [bring, pack, poll] : [pack, poll, bring] as option}
        <button
          type="button"
          class="pressable group flex w-full items-center gap-3.5 px-1.5 py-3 text-start hover:bg-surface-inset"
          disabled={busy}
          onclick={option.run}
        >
          <span
            class="grid size-9 shrink-0 place-items-center rounded-10 motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5 {option ===
            poll
              ? 'bg-status-success-surface text-status-success-label'
              : option === bring
                ? 'bg-surface-inset text-content-secondary'
                : 'bg-accent-surface text-accent-label'}"
          >
            <Icon name={option.icon} size={19} />
          </span>
          <span class="min-w-0 flex-1">
            <span class="text-body font-medium">{option.name}</span>
            <span class="text-small text-content-secondary block">
              {option === bring && !canResume ? 'Choose a folder or a project.' : option.hint}
            </span>
          </span>
          <Icon name="chevron-right" size={16} class="text-content-muted" />
        </button>
      {/each}
    </div>
  </section>
{/snippet}

<div class="flex flex-col gap-2">
  {#if selected || !empty}
    <div class="flex flex-wrap gap-x-2 gap-y-2">
      {#if selected}
        <div class="flex min-w-0 items-center rounded-10 bg-accent-surface text-accent-label">
          <button
            class="pressable text-small flex min-w-0 items-center gap-2 rounded-8 py-1.5 ps-2 pe-1.5 font-semibold"
            type="button"
            disabled={busy}
            onclick={() => toggle('work')}
            aria-expanded={open === 'work'}
            title={selected.path}
          >
            <ProjectIcon name={selected.name} icon={selected.icon || selected.repoIcon} size={20} />
            <span class="truncate">{selected.name}</span>
            <Icon name="chevron-down" size={14} />
          </button>
          <button
            type="button"
            class="pressable rounded-8 p-2"
            aria-label="Remove project from this message"
            disabled={busy}
            onclick={() => select()}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
        <span class="text-caption text-content-muted self-center wrap-anywhere">
          {selected.path}
        </span>
      {:else}
        <button
          type="button"
          aria-expanded={open === 'work'}
          disabled={busy}
          onclick={() => toggle('work')}
          class="pressable text-small flex items-center gap-1.5 rounded-full border border-border-subtle px-3 py-1.5 font-medium text-content-secondary hover:bg-surface-inset"
        >
          <Icon name="box" size={16} />Use a project
        </button>
      {/if}
    </div>
  {/if}
  {#if canResume && !open}
    <ResumeWork
      expanded={false}
      {choice}
      {busy}
      bind:returning
      prompt={text}
      starters={firstSteps}
      expand={() => toggle('work')}
    />
  {:else if !open && !selected && empty}
    {@render firstSteps(false)}
  {/if}
  {#if open}
    {#key open}
      <section in:land={{ duration: 170 }} class="card flex min-w-0 flex-col gap-2 p-3">
        <div class="flex items-center justify-between gap-3 ps-1.5">
          <h2 class="text-body font-semibold">
            {open === 'work'
              ? empty
                ? 'Pick up where you left off'
                : 'Choose a project for this chat'
              : open === 'team'
                ? 'What could your team build?'
                : 'What would you like to try?'}
          </h2>
          <button
            type="button"
            class="pressable rounded-8 p-1.5 text-content-secondary hover:bg-surface-inset"
            aria-label="Close suggestions"
            onclick={() => {
              open = undefined;
              focus();
            }}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
        {#if open === 'work'}
          {#if empty && canResume}
            <ResumeWork expanded={true} {choice} {busy} expand={() => toggle('work')} />
          {/if}
          {#if library.problem}
            <p class="text-small text-content-secondary px-1.5" role="status">
              {library.problem}
              <button
                type="button"
                class="text-accent-label"
                onclick={() => void refreshProjects()}
              >
                Try again
              </button>
            </p>
          {:else if !library.ready}
            <p role="status" class="text-small text-content-muted px-1.5">
              Looking for recent work…
            </p>
          {:else}
            {#if list.length}
              <p class="text-caption text-content-muted px-1.5">
                {matches.length ? 'Possible matches' : 'New chat in a project'}
              </p>
              {#each list as p}
                <div class="flex min-w-0 items-center gap-1">
                  <button
                    disabled={busy}
                    type="button"
                    class="pressable hover:bg-surface-inset flex min-w-0 flex-1 items-center gap-2.5 rounded-10 px-2 py-1.5 text-start"
                    onclick={() => select(p)}
                  >
                    <ProjectIcon name={p.name} icon={p.icon || p.repoIcon} size={29} />
                    <span class="min-w-0 flex-1">
                      <span class="text-body block truncate font-medium">{p.name}</span><span
                        class="text-caption text-content-muted block truncate"
                        title={p.path}
                      >
                        {p.path}
                      </span>
                    </span>
                    <Icon name="plus" class="text-accent-label" size={16} />
                  </button>
                  <a
                    href={projectHref(p.id)}
                    class="pressable text-small text-accent-label rounded-8 px-2 py-2 hover:bg-surface-inset"
                  >
                    View chats
                  </a>
                </div>
              {/each}
            {:else}
              <p class="text-small text-content-secondary px-1.5">
                Find projects from your AI sessions or open a folder. Your files stay where they
                are.
              </p>
            {/if}
          {/if}
          <div class="text-small text-accent-label flex flex-wrap gap-1 font-medium">
            <button
              type="button"
              disabled={busy}
              class="pressable flex items-center gap-1.5 rounded-8 px-2 py-2 hover:bg-surface-inset"
              onclick={() => (discovering = true)}
            >
              <Icon name="search" size={15} />Find from AI sessions
            </button>
            <button
              type="button"
              disabled={busy}
              class="pressable flex items-center gap-1.5 rounded-8 px-2 py-2 hover:bg-surface-inset"
              onclick={() => (picking = true)}
            >
              <Icon name="folder" size={15} />{library.projects.length
                ? 'All projects and folders'
                : 'Open a folder'}
            </button>
          </div>
        {:else}
          <div class="flex flex-wrap gap-2 text-small">
            {#each ['make', 'team'] as key}
              <button
                type="button"
                aria-pressed={open === key}
                class="pressable rounded-8 px-3 py-1.5 {open === key
                  ? 'bg-accent-surface text-accent-label'
                  : 'text-content-secondary hover:bg-surface-inset'}"
                onclick={() => (open = key === 'make' ? 'make' : 'team')}
              >
                {key === 'make' ? 'Make something' : 'Build with a team'}
              </button>
            {/each}
          </div>
          <div class="starts grid gap-1">
            {#each starters[open] as starter}
              <button
                type="button"
                disabled={busy}
                class="pressable group flex min-w-0 items-start gap-2.5 rounded-10 p-2 text-start hover:bg-surface-inset"
                onclick={() => {
                  open = undefined;
                  suggest(starter.text);
                }}
              >
                <span
                  class="bg-accent-surface text-accent-label grid size-8 shrink-0 place-items-center rounded-10 motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5"
                >
                  <Icon name={starter.icon} size={18} />
                </span>
                <span class="min-w-0">
                  <span class="text-body font-medium">{starter.name}</span><span
                    class="text-content-secondary text-small block"
                  >
                    {starter.hint}
                  </span>
                </span>
              </button>
            {/each}
          </div>
          <p class="text-caption text-content-muted px-1.5">
            Edit the suggestion before sending.{open === 'team'
              ? ' You’ll review the team and access before work starts.'
              : ''}
          </p>
        {/if}
        {#if open === 'make'}{@render ideas()}{/if}
      </section>
    {/key}
  {/if}
</div>
{#if picking}
  <ProjectPicker
    choose={async (id) => {
      const p = library.projects.find((p) => p.id === id);
      if (!p) throw Error('Refresh your projects and try again.');
      select(p);
    }}
    close={() => (picking = false)}
  />
{/if}
{#if discovering}
  <ProjectDiscovery
    existing={library.projects.map((p) => p.path)}
    onclose={() => (discovering = false)}
    onimport={async (paths) => {
      await importProjects(paths);
      if (paths.length === 1) {
        const project = library.projects.find((p) => p.path === paths[0]);
        if (project) select(project);
      }
    }}
  />
{/if}

<style>
  .starts {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  }
</style>
