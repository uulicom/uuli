<script lang="ts">
  import { DropdownMenu } from 'bits-ui';
  import { goto } from '$app/navigation';
  import { onDestroy, untrack } from 'svelte';
  import type { WorkflowDefinition } from '@uuli/contract';
  import { AI_NAME } from './progress.ts';
  import { unfinished, unfinishedWorkflows } from '#lib/unfinished.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Confirm from '#lib/ui/Confirm.svelte';
  import { readDraft, type Steps, type WorkflowDraft } from './workflow-drafts.ts';
  import { folderTree } from './folder-tree.ts';
  import WorkflowProject from './WorkflowProject.svelte';
  import { get, Refused, send } from '#lib/api.ts';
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
  const choices = $derived(
    folderTree(folders.list).map(({ f, path }) => ({ value: f.id, label: path }))
  );
  const destination = (id: string) =>
    id ? choices.find((c) => c.value === id)?.label || 'Unavailable folder' : 'All folders';
  const drafts = $derived(
    unfinishedWorkflows().flatMap(({ slot, body }) => {
      const draft = readDraft(body);
      return draft && (!folder || !draft.folder || draft.folder === folder)
        ? [{ slot, draft }]
        : [];
    })
  );
  const personal = $derived(library.workflows.filter((w) => !w.id.startsWith('builtin-')));
  const starters = $derived(library.workflows.filter((w) => w.id.startsWith('builtin-')));
  let discarding = $state<string>();
  let slot = $state('');
  let draft = $state<WorkflowDraft>({ folder: '', prompt: '' });
  let creating = $state(false);
  let editing = $state(false);
  let template = $state<WorkflowDefinition>();
  const runnable = $derived(platform.worktreeHandoffs);
  let launching = $state(untrack(() => (runnable ? initial : undefined)));
  const flowToRun = $derived(library.workflows.find((w) => w.id === launching));
  let problem = $state('');
  let pending = $state<AbortController>();
  let other = $state<TeamLibrary>();
  let loadFailed = $state(false);
  let retry = $state(0);
  const team = $derived(draft.folder === folder ? library : other);

  const editingFolder = $derived(creating || editing ? draft.folder : folder);
  $effect(() => {
    retry;
    other = undefined;
    loadFailed = false;
    if (editingFolder === folder) return;
    const controller = new AbortController();
    const { signal } = controller;
    void get<TeamLibrary>('/api/agents?library&folder=' + encodeURIComponent(editingFolder), signal)
      .then((data) => {
        if (!signal.aborted) other = data;
      })
      .catch(() => {
        if (!signal.aborted) loadFailed = true;
      });
    return () => controller.abort();
  });
  $effect(() => {
    if (!creating) return;
    const body = draft.prompt ? JSON.stringify(draft) : '';
    const storage = unfinished(slot);
    untrack(() => {
      if (storage.text !== body) storage.text = body;
    });
  });

  function stopDrafting() {
    pending?.abort();
    pending = undefined;
  }
  function cancel() {
    stopDrafting();
    creating = false;
    problem = '';
  }
  let mounted = true;
  onDestroy(() => {
    mounted = false;
    pending?.abort();
  });
  function open(
    saved?: { slot: string; draft: WorkflowDraft },
    flow?: WorkflowDefinition,
    update = false
  ) {
    cancel();
    launching = undefined;
    template = flow;
    slot = saved?.slot ?? 'workflow:' + crypto.randomUUID();
    draft = saved
      ? $state.snapshot(saved.draft)
      : {
          folder: update ? (flow?.folderId ?? '') : folder,
          prompt: '',
          profile: library.profiles[0]?.id,
          workflowId: update ? flow?.id : undefined
        };
    editing = !!(flow || draft.steps);
    creating = !editing;
  }
  function edit(flow: WorkflowDefinition, update = false) {
    open(update ? drafts.find((d) => d.draft.workflowId === flow.id) : undefined, flow, update);
  }
  function choose(steps?: Steps) {
    cancel();
    draft.steps = steps;
    editing = true;
  }
  function leave() {
    editing = false;
    launching = undefined;
    if (initial !== undefined) close();
  }
  const profile = $derived(library.profiles.find((p) => p.id === draft.profile)?.id ?? '');
  async function generate() {
    if (!draft.prompt.trim() || !profile || !team || pending) return;
    const controller = new AbortController();
    pending = controller;
    problem = '';
    try {
      const result = await send<Steps>(
        '/api/agents/draft',
        'POST',
        {
          prompt: draft.prompt,
          folder: draft.folder,
          profile,
          agentIds: team.agents.map((a) => a.id)
        },
        undefined,
        controller.signal
      );
      if (!controller.signal.aborted) choose(result);
    } catch (error) {
      if (!controller.signal.aborted)
        problem =
          error instanceof Refused && error.status === 403
            ? 'Check Private Mode and full text access for this AI profile, or choose the steps yourself.'
            : error instanceof Refused && error.status === 422
              ? 'Your AI didn’t suggest usable steps. Try naming the outcome of each step or choose the steps yourself.'
              : 'Couldn’t draft a workflow. Check your AI profile or choose the steps yourself.';
    } finally {
      if (pending === controller) pending = undefined;
    }
  }
  const count = (n: number) => (n === 1 ? '1 step' : n + ' steps');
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
  {const existing = $derived(team?.workflows.find((w) => w.id === draft.workflowId))}
  {#if team}
    <WorkflowEditor
      folder={draft.folder}
      destination={destination(draft.folder)}
      agents={team.agents}
      template={existing ?? template}
      updating={!!existing}
      {draft}
      {slot}
      close={leave}
      done={async () => {
        toast('Workflow saved in ' + destination(draft.folder) + '.');
        if (!mounted) return;
        // The save succeeded. Leave the editor even if loading the destination fails.
        editing = false;
        if (folder !== draft.folder) {
          try {
            await goto(agentsLink(draft.folder, 'workflows'));
            return;
          } catch {
            if (!mounted) return;
          }
        }
        leave();
        await refresh();
      }}
    />
  {:else}
    <div class="grid justify-items-center gap-4 p-6">
      {@render loading()}
      <Button variant="quiet" onclick={leave}>Back to workflows</Button>
    </div>
  {/if}
{:else}
  <section class="mx-auto grid max-w-[59rem] gap-6 px-5 py-10 sm:px-8 sm:pt-11">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div class="min-w-0 flex-[1_1_20rem]">
        <h1 class="font-display text-display font-semibold">Workflows</h1>
        <p class="mt-1 text-content-secondary">
          {#if runnable}
            Choose Run workflow to add a task and review access.
          {:else}
            You can create and edit workflow steps. Running a workflow requires an isolated project
            checkout, which is unavailable on {platform.words.system}.
          {/if}
        </p>
      </div>
      <Button onclick={() => open()} disabled={!library.agents.length}>
        <Icon name="plus" size={16} /> New workflow
      </Button>
    </div>

    {#if drafts.length}
      <section aria-label="Drafts" class="grid gap-3">
        <h2 class="text-heading font-semibold">Drafts</h2>
        <div
          class="divide-y divide-border-subtle rounded-16 border border-border-subtle bg-surface-card"
        >
          {#each drafts as item (item.slot)}
            {const steps = $derived(item.draft.steps)}
            <article class="flex flex-wrap items-center gap-3 p-4">
              <div class="min-w-0 flex-[1_1_16rem]">
                <h3 class="line-clamp-2 font-semibold wrap-anywhere">
                  {steps?.name.trim() ||
                    item.draft.prompt ||
                    steps?.stages[0]?.name ||
                    'Untitled workflow'}
                </h3>
                <p class="mt-1 truncate text-small text-content-secondary">
                  {destination(item.draft.folder)} · {steps
                    ? count(steps.stages.length)
                    : 'Description'}
                </p>
              </div>
              <div class="flex flex-wrap items-center gap-1">
                <Button variant="secondary" onclick={() => open(item)}>Resume draft</Button>
                <Button variant="quiet" onclick={() => (discarding = item.slot)}>Discard</Button>
              </div>
            </article>
          {/each}
        </div>
      </section>
    {/if}
    {#if discarding}
      <Confirm
        title="Discard this draft?"
        confirm="Discard draft"
        oncancel={() => (discarding = undefined)}
        onconfirm={() => {
          if (discarding) unfinished(discarding).clear();
          discarding = undefined;
        }}
      >
        This removes the unfinished changes from this Mac. Saved workflows stay as they are.
      </Confirm>
    {/if}
    {#each [{ name: 'Your workflows', flows: personal, links: library.folderWorkflows }, { name: 'Templates', flows: starters, links: undefined }] as group}
      {#if group.flows.length || group.links?.length}
        <section class="grid gap-3">
          <h2 class="text-heading font-semibold">{group.name}</h2>
          <div
            class="divide-y divide-border-subtle rounded-16 border border-border-subtle bg-surface-card"
          >
            {#each group.links ?? [] as link (link.id)}
              <article class="flex flex-wrap items-center gap-4 p-5">
                <div class="min-w-0 flex-[1_1_20rem]">
                  <h3 class="font-display text-heading font-semibold wrap-anywhere">{link.name}</h3>
                  <a
                    class="mt-1 inline-flex max-w-full items-center gap-2 text-small text-content-link hover:underline"
                    href={agentsLink(link.folderId, 'workflows')}
                  >
                    <Icon name="folder" size={15} /><span class="truncate">
                      {destination(link.folderId)}
                    </span>
                    · {count(link.steps)}
                  </a>
                </div>
                <Button
                  variant="secondary"
                  onclick={() =>
                    goto(agentsLink(link.folderId, 'workflows', runnable ? link.id : undefined))}
                >
                  {runnable ? 'Run workflow' : 'Open folder'}
                  <Icon name="arrow-right" size={15} />
                </Button>
              </article>
            {/each}
            {#each group.flows as flow (flow.id)}
              {const missing = $derived(
                flow.stages.some((s) => missingAgents(s, library.agents).length)
              )}
              <article class="flex flex-wrap items-center gap-4 p-5">
                <div class="min-w-0 flex-[1_1_20rem] wrap-anywhere">
                  <h3 class="font-display text-heading font-semibold" title={'/' + flow.slug}>
                    {flow.name}
                  </h3>
                  {#if !flow.id.startsWith('builtin-')}
                    <p class="mt-1 flex items-center gap-2 text-small text-content-secondary">
                      <Icon name="folder" size={15} />{destination(flow.folderId ?? '')} · {count(
                        flow.stages.length
                      )}
                    </p>
                  {/if}
                  <p class="mt-1 text-content-secondary wrap-anywhere">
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
                        {const ids = $derived(
                          step.targetOverride && !missingAgents(step, library.agents).length
                            ? [undefined]
                            : (step.agentIds ?? [step.agentId])
                        )}
                        {#each ids as id, j}
                          {const agent = $derived(library.agents.find((a) => a.id === id))}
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
                      Run workflow <Icon name="arrow-right" size={15} />
                    </Button>
                  {/if}
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger
                      aria-label={'Options for ' + flow.name}
                      title={'Options for ' + flow.name}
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
            {/each}
          </div>
        </section>
      {/if}
    {/each}
    {#if !library.agents.length}<p>Connect an AI profile to start working with a team.</p>
    {:else if runnable}<p class="flex items-center gap-2 text-small text-content-secondary">
        <Icon name="info" size={16} />You can also save a run as a workflow from Activity.
      </p>{/if}
  </section>
  {#if creating}
    <WorkflowDialog title="New workflow" close={cancel}>
      <div class="grid gap-4 p-6">
        <div class="flex flex-wrap items-center gap-3 text-small">
          <span class="font-semibold">Save in</span>
          <Dropdown
            label="Save in"
            bind:value={draft.folder}
            disabled={!!pending}
            options={[{ value: '', label: 'All folders' }, ...choices]}
          />
        </div>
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
            bind:value={draft.prompt}
            disabled={!!pending}></textarea>
        </label>
        <div class="flex flex-wrap items-center gap-2 text-small">
          <Icon name="sparkle" size={16} class="text-accent-label" /> Draft with
          <Dropdown
            label="Draft with"
            value={profile}
            onchange={(id) => (draft.profile = id)}
            options={library.profiles.map((p) => ({
              value: p.id,
              label: AI_NAME[p.cli] + ' · ' + p.label
            }))}
            disabled={!!pending}
          />
          <span class="ms-auto text-content-secondary">Drafts save on this Mac.</span>
        </div>
        <p class="text-caption text-content-muted">
          Your AI receives this description and your agents’ names and roles.
        </p>
        {#if !team}{@render loading()}
        {:else if !team.agents.length}<p role="alert">Choose a folder with an available agent.</p>
        {:else if !profile}<p role="alert">
            Choose an AI profile or write the steps yourself.
          </p>{/if}
        {#if pending}
          <p role="status" class="text-small text-accent-label">
            Your AI is planning steps and assigning agents. You can stop and choose steps yourself.
          </p>
        {/if}
        {#if problem}<p role="alert">{problem}</p>{/if}
        <div class="flex items-center gap-3 text-small text-content-muted">
          <span class="flex-1 border-t border-border-subtle"></span>or<span
            class="flex-1 border-t border-border-subtle"
          ></span>
        </div>
        <button
          class="flex items-center gap-3 rounded-12 border border-border-subtle p-4 text-start hover:bg-surface-inset"
          disabled={!team?.agents.length}
          onclick={() => choose()}
        >
          <Icon name="flow" size={20} class="text-accent-label" />
          <span class="grow">
            <strong>Choose the steps yourself</strong><span
              class="block text-small text-content-secondary"
            >
              {draft.prompt
                ? 'Keep your description for reference while you write the steps.'
                : 'Start with an empty workflow.'}
            </span>
          </span><Icon name="chevron-right" />
        </button>
      </div>
      {#snippet footer()}<div
          class="flex flex-wrap items-center justify-end gap-3 border-t border-border-subtle px-6 py-4"
        >
          <Button variant="quiet" onclick={pending ? stopDrafting : cancel}>
            {pending ? 'Stop drafting' : draft.prompt ? 'Close' : 'Cancel'}
          </Button>
          <Button
            busy={!!pending}
            disabled={!profile || !draft.prompt.trim() || !team?.agents.length}
            onclick={generate}
          >
            {pending ? 'Drafting steps…' : 'Draft workflow'}
            <Icon name="arrow-right" size={16} />
          </Button>
        </div>{/snippet}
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
      <WorkflowProject
        {folder}
        workflow={launching}
        name={flowToRun?.name}
        scoped={!!flowToRun?.folderId}
        close={leave}
      />
    {/if}
  {/if}
{/if}

{#snippet loading()}
  {#if loadFailed}
    <p role="alert">Couldn’t load the agents in this folder.</p>
    <Button variant="secondary" onclick={() => retry++}>Try again</Button>
  {:else}
    <p role="status">Loading agents…</p>
  {/if}
{/snippet}
