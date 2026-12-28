<script lang="ts">
  import { DropdownMenu } from 'bits-ui';
  import { goto } from '$app/navigation';
  import { onDestroy, untrack } from 'svelte';
  import type { WorkflowDefinition } from '@uuli/contract';
  import { AI_NAME } from './progress.ts';
  import { Refused, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { agentsLink, missingAgents, type TeamLibrary } from './team.ts';
  import { folders } from './folders.svelte.ts';
  import AgentFace from './AgentFace.svelte';
  import WorkflowPaths from './WorkflowPaths.svelte';
  import WorkflowEditor from './WorkflowEditor.svelte';
  import BatchLauncher from './BatchLauncher.svelte';
  import WorkflowDialog from './WorkflowDialog.svelte';

  let {
    library,
    folder,
    initial,
    close,
    started,
    refresh
  }: {
    library: TeamLibrary;
    folder: string;
    initial?: string;
    close: () => void;
    started: () => void;
    refresh: () => Promise<void>;
  } = $props();
  type Draft = Pick<WorkflowDefinition, 'name' | 'stages'>;
  let creating = $state(false);
  let editing = $state(false);
  let template = $state<WorkflowDefinition>();
  let draft = $state<Draft>();
  let updating = $state(false);
  const runnable = $derived(platform.worktreeHandoffs);
  let launching = $state(untrack(() => (runnable ? initial : undefined)));
  let prompt = $state('');
  let profile = $state(untrack(() => library.profiles[0]?.id ?? ''));
  let problem = $state('');
  let pending = $state<AbortController>();
  function cancel() {
    pending?.abort();
    pending = undefined;
    creating = false;
    problem = '';
  }
  onDestroy(() => pending?.abort());
  function edit(flow?: WorkflowDefinition, update = false, suggestion?: Draft) {
    cancel();
    launching = undefined;
    template = flow;
    updating = update;
    draft = suggestion;
    editing = true;
  }
  function leave() {
    editing = false;
    launching = undefined;
    if (initial !== undefined) close();
  }
  async function generate() {
    if (!prompt.trim() || !profile || pending) return;
    const controller = new AbortController();
    pending = controller;
    problem = '';
    try {
      const result = await send<Draft>(
        '/api/agents/draft',
        'POST',
        { prompt, folder, profile, agentIds: library.agents.map((a) => a.id) },
        undefined,
        controller.signal
      );
      if (!controller.signal.aborted) edit(undefined, false, result);
    } catch (error) {
      if (!controller.signal.aborted)
        problem =
          error instanceof Refused && error.status === 403
            ? 'Check Private Mode and full text access for this AI profile, or choose the steps yourself.'
            : error instanceof Refused && error.status === 422
              ? 'The draft didn’t match your team. Try describing the steps differently or choose them yourself.'
              : 'Couldn’t draft a workflow. Check your AI profile or choose the steps yourself.';
    } finally {
      if (pending === controller) pending = undefined;
    }
  }
  const summary: Record<string, string> = {
    'product-ship':
      'Still deciding what to build? Start with a product interview and approve the requirements before coding.',
    'feature-team':
      'Mira proposes a list for your approval. Byte builds each feature separately. Leo combines the files and Scout reviews the result.',
    'parallel-fix':
      'Write one brief, design a test and fix the bug in parallel, then review both results.',
    bugfix: 'Reproduce an issue, fix it and check for regressions.',
    ship: 'Already have requirements? Start with a look at the codebase and approve the technical plan before coding.',
    'pr-review': 'Get two independent reviews and compare the findings.'
  };
</script>

{#if editing}
  <WorkflowEditor
    folder={updating ? (template?.folderId ?? '') : folder}
    agents={updating && !template?.folderId
      ? library.agents.filter((a) => !a.folderId)
      : library.agents}
    {template}
    {updating}
    {draft}
    close={leave}
    done={async () => {
      prompt = '';
      await refresh();
      leave();
    }}
  />
{:else}
  <section class="mx-auto grid max-w-[59rem] gap-6 px-5 py-10 sm:px-8 sm:pt-11">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 class="font-display text-display font-semibold">Workflows</h1>
        <p class="mt-1 text-content-secondary">
          {#if runnable}
            Save steps for your agents to run in sequence or in parallel.
          {:else}
            You can create and edit workflow steps. Running a workflow requires an isolated project
            checkout, which is unavailable on {platform.words.system}.
          {/if}
        </p>
      </div>
      <Button onclick={() => (creating = true)} disabled={!library.agents.length}>
        <Icon name="plus" size={16} /> New workflow
      </Button>
    </div>
    {#if library.workflows.length || library.agents.length}
      <div
        class="divide-y divide-border-subtle rounded-16 border border-border-subtle bg-surface-card"
      >
        {#each library.workflows as flow (flow.id)}
          {@const missing = flow.stages.some((s) => missingAgents(s, library.agents).length)}
          <article class="flex flex-wrap items-center gap-4 p-5">
            <div class="min-w-0 flex-[1_1_20rem] wrap-anywhere">
              <h2 class="font-display text-heading font-semibold" title={'/' + flow.slug}>
                {flow.name}
              </h2>
              <p class="mt-1 text-content-secondary">
                {flow.description ||
                  (flow.id.startsWith('builtin-') && summary[flow.slug]) ||
                  (flow.stages[0]?.dependsOn
                    ? 'Each step waits for its selected inputs.'
                    : flow.stages.map((s) => s.name).join(' → '))}
              </p>
              {#if flow.stages[0]?.dependsOn}
                <WorkflowPaths stages={flow.stages} agents={library.agents} />
              {:else}
                <div class="mt-3 flex flex-wrap items-center gap-2 text-small font-medium">
                  {#each flow.stages as step, i}
                    {@const ids =
                      step.targetOverride && !missingAgents(step, library.agents).length
                        ? [undefined]
                        : (step.agentIds ?? [step.agentId])}
                    {#each ids as id, j}
                      {@const agent = library.agents.find((a) => a.id === id)}
                      <span class="inline-flex min-w-0 items-center gap-1.5" title={step.name}>
                        {#if j}+{:else if i}<Icon
                            name="arrow-right"
                            size={15}
                            class="shrink-0 text-content-muted"
                          />{/if}
                        {#if id && !agent}<span
                            class="rounded-full bg-status-caution-surface text-status-caution-label px-2 py-1 text-caption"
                          >
                            {step.name} · Needs an agent
                          </span>
                        {:else if step.targetOverride}{step.targetOverride.cli}
                        {:else if agent}<AgentFace {agent} size={25} /><span class="truncate">
                            {agent.name}
                          </span>
                        {:else}Unavailable agent{/if}
                      </span>
                    {/each}
                  {/each}
                </div>{/if}
            </div>
            <div class="flex items-center gap-2">
              {#if missing}
                <Button
                  variant="secondary"
                  disabled={!library.agents.length}
                  onclick={() => edit(flow, true)}
                >
                  Assign agent
                </Button>
              {:else if !runnable}
                <Button
                  variant="secondary"
                  onclick={() => edit(flow, (flow.folderId ?? '') === folder)}
                >
                  {(flow.folderId ?? '') === folder ? 'Edit steps' : 'Customize a copy'}
                </Button>
              {:else}
                <Button variant="secondary" onclick={() => (launching = flow.id)}>
                  Use workflow <Icon name="arrow-right" size={15} />
                </Button>
              {/if}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger
                  aria-label={'Options for ' + flow.name}
                  class="rounded-8 p-1.5 text-content-secondary hover:bg-surface-inset"
                >
                  <Icon name="dots" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={4}
                    class="rounded-12 z-50 border border-border-control bg-surface-card p-1 text-small shadow-xl"
                  >
                    {#if (flow.folderId ?? '') === folder}
                      <DropdownMenu.Item
                        class="rounded-8 px-3 py-2 data-highlighted:bg-surface-inset"
                        onSelect={() => edit(flow, true)}
                      >
                        Edit workflow
                      </DropdownMenu.Item>
                    {/if}
                    <DropdownMenu.Item
                      class="rounded-8 px-3 py-2 data-highlighted:bg-surface-inset"
                      onSelect={() => edit(flow)}
                    >
                      Duplicate workflow
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          </article>
        {:else}
          <p class="p-6 text-content-secondary">Create a workflow to get started.</p>
        {/each}
      </div>
      {#if runnable}<p class="flex items-center gap-2 text-small text-content-secondary">
          <Icon name="info" size={16} />You can also save a run as a workflow from Activity.
        </p>{/if}
    {:else}<p>Connect an AI profile to start working with a team.</p>{/if}
  </section>
  {#if creating}
    <WorkflowDialog title="New workflow" close={cancel}>
      <div class="grid gap-4 p-6">
        <label class="grid gap-2">
          <span class="font-display text-heading font-semibold">What should your team do?</span>
          <span class="text-content-secondary">
            Describe a task you do often. You can change every step before saving.
          </span>
          <textarea
            class="field mt-1 min-h-28 resize-y p-3"
            rows="4"
            maxlength="3000"
            placeholder="Write a brief and wait for my approval. Then build the feature and review the changes."
            bind:value={prompt}
            disabled={!!pending}></textarea>
        </label>
        <div class="flex flex-wrap items-center gap-2 text-small">
          <Icon name="sparkle" size={16} class="text-accent-label" /> Draft with
          <Dropdown
            label="Draft with"
            bind:value={profile}
            options={library.profiles.map((p) => ({
              value: p.id,
              label: AI_NAME[p.cli] + ' · ' + p.label
            }))}
            disabled={!!pending}
          />
          <span class="ms-auto text-content-secondary">No agents will start yet.</span>
        </div>
        <p class="text-caption text-content-muted">
          Your AI receives this description and your agents’ names and roles.
        </p>
        {#if problem}<p role="alert">{problem}</p>{/if}
        <div class="flex items-center gap-3 text-small text-content-muted">
          <span class="flex-1 border-t border-border-subtle"></span>or<span
            class="flex-1 border-t border-border-subtle"
          ></span>
        </div>
        <button
          class="flex items-center gap-3 rounded-12 border border-border-subtle p-4 text-start hover:bg-surface-inset"
          onclick={() => edit()}
        >
          <Icon name="flow" size={20} class="text-accent-label" />
          <span class="grow">
            <strong>Choose the steps yourself</strong><span
              class="block text-small text-content-secondary"
            >
              Start with an empty workflow.
            </span>
          </span><Icon name="chevron-right" />
        </button>
      </div>
      <div class="flex items-center justify-end gap-3 border-t border-border-subtle px-6 py-4">
        <Button variant="quiet" onclick={cancel}>Cancel</Button>
        <Button busy={!!pending} disabled={!profile || !prompt.trim()} onclick={generate}>
          Draft workflow <Icon name="arrow-right" size={16} />
        </Button>
      </div>
    </WorkflowDialog>
  {:else if runnable && launching !== undefined}
    {#if library.project && folder}
      <BatchLauncher
        {folder}
        {library}
        initial={launching}
        close={leave}
        {started}
        edit={(flow) => edit(flow, (flow.folderId ?? '') === folder)}
      />
    {:else}
      <WorkflowDialog title="Choose a project" close={leave}>
        <div class="grid gap-4 p-6">
          <p>
            Choose a folder with a project. Your agents will work in isolated copies of its
            repository.
          </p>
          {#if folder || !folders.list.length}<p class="text-small text-content-secondary">
              Set a project in Folder settings to use this workflow here.
            </p>{/if}
          {#if folders.list.length}<Dropdown
              label="Project folder"
              value={folder}
              options={folders.list.map((f) => ({ value: f.id, label: f.name }))}
              onchange={(id) => goto(agentsLink(id, 'workflows', launching))}
            />{/if}
          <Button class="justify-self-end" variant="quiet" onclick={leave}>Cancel</Button>
        </div>
      </WorkflowDialog>
    {/if}
  {/if}
{/if}
