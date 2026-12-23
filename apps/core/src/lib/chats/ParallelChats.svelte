<script lang="ts">
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import { goto } from '$app/navigation';
  import { tick, untrack } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import WorkflowDialog from './WorkflowDialog.svelte';
  import { agentInstructions } from './agent-personality.ts';
  import { loadChats } from './store.svelte.ts';
  import { reviewedMode } from './workflow-ui.ts';
  import { supportsAuto, modes, faster } from './models.ts';
  import { type TeamLibrary, roleLabel } from './team.ts';

  let { folder, library, close }: { folder: string; library: TeamLibrary; close: () => void } =
    $props();
  type Pull = {
    title: string;
    selection: { proof: string; sha: string; number: number; kind: 'pulls' };
  };
  type Branch = { ref: string; sha: string };
  const options = [
    { value: 'new_worktree', label: 'New worktree' },
    { value: 'shared_worktree', label: 'Same worktree' },
    { value: 'attach_pr_or_branch', label: 'Existing PR / branch' }
  ];
  const agents = $derived(
    library.agents.filter((a) =>
      library.profiles.some((p) => p.id === a.target.profileId && p.cli === a.target.cli)
    )
  );
  const agentOptions = $derived(
    agents.map((a) => ({ value: a.id, label: a.name + ' · ' + roleLabel(a) }))
  );
  let serial = 0;
  function assignment(id?: string) {
    const agent =
      agents.find((a) => a.id === id) ?? agents.find((a) => a.role === 'build') ?? agents[0];
    return {
      agentId: agent?.id ?? '',
      mode: reviewedMode(
        [agent?.target.mode],
        !!library.canElevate && supportsAuto(agent?.target.cli)
      )
    };
  }
  function newTask(id?: string) {
    return { id: ++serial, ...assignment(id), goal: '', workspace: 'new_worktree', ref: '' };
  }
  let tasks = $state(untrack(() => [newTask(), newTask()]));
  let branches = $state<Branch[]>();
  let pulls = $state<Pull[]>();
  let busy = $state(false);
  let loading = $state(false);
  let problem = $state('');
  let fields = $state<HTMLTextAreaElement[]>([]);
  const refs = $derived([
    { value: '', label: 'Choose a branch or PR' },
    ...(pulls ?? []).map((p) => ({
      value: p.selection.proof,
      label: p.title.split('\n')[0] + ' · ' + p.selection.sha.slice(0, 8)
    })),
    ...(branches ?? []).map((b) => ({
      value: b.ref + '@' + b.sha,
      label: b.ref + ' · ' + b.sha.slice(0, 8)
    }))
  ]);
  const shared = $derived(tasks.filter((t) => t.workspace === 'shared_worktree').length);
  const limited = $derived(
    tasks
      .map(
        (t) =>
          library.profiles.find(
            (p) => p.id === agents.find((a) => a.id === t.agentId)?.target.profileId
          )?.textLimit
      )
      .find(Boolean)
  );
  const blocked = $derived(
    !agents.length ||
      !!limited ||
      shared === 1 ||
      tasks.some((t) => !t.goal.trim() || (t.workspace === 'attach_pr_or_branch' && !t.ref))
  );
  async function add() {
    const row = newTask(tasks.at(-1)?.agentId);
    tasks.push(row);
    await tick();
    fields[row.id]?.focus();
  }
  async function readBranches() {
    if (branches) return;
    try {
      branches = (
        await get<{ branches: Branch[] }>(
          '/api/agents?library&branches&folder=' + encodeURIComponent(folder)
        )
      ).branches;
    } catch {
      problem = 'Couldn’t read branches. Check the project folder.';
    }
  }
  async function readPulls() {
    loading = true;
    problem = '';
    try {
      pulls = (
        await send<{ tickets: Pull[] }>('/api/agents', 'POST', {
          action: 'tickets',
          folder,
          project: library.project,
          kind: 'pulls'
        })
      ).tickets;
    } catch {
      problem = 'Couldn’t load pull requests. Check your GitHub connection.';
    } finally {
      loading = false;
    }
  }
  async function launch() {
    if (busy || blocked) return;
    busy = true;
    problem = '';
    try {
      const { parent } = await send<{ parent: string }>('/api/agents', 'POST', {
        action: 'parallel',
        folder,
        project: library.project,
        revision: library.teamRevision,
        tasks: tasks.map(({ agentId, mode, workspace, goal, ref }) => {
          const pull = pulls?.find((p) => p.selection.proof === ref);
          return { agentId, mode, workspace, goal, pull, branch: ref && !pull ? ref : undefined };
        })
      });
      void refreshRuns();
      close();
      void loadChats().catch(() => {});
      await goto('/chats/' + parent);
    } catch {
      problem = 'Check Activity before retrying. The project, team or access may have changed.';
    } finally {
      busy = false;
    }
  }
</script>

<WorkflowDialog title="Start parallel chats" {close} locked={busy}>
  <fieldset disabled={busy} class="grid min-w-0 gap-4 px-6 py-4 text-small">
    <div class="text-content-secondary">
      <p>Assign one task per chat. Up to {library.maxWorkers} can run at once.</p>
      <p class="mt-1 truncate text-caption" title={library.project}>{library.project}</p>
    </div>
    {#if !agents.length}
      <p role="status">Connect an AI profile for these agents first.</p>
    {:else}
      {#each tasks as task, i (task.id)}
        {@const agent = agents.find((a) => a.id === task.agentId)}
        {#if agent}
          {@const target = agent.target}
          {@const profile = library.profiles.find((p) => p.id === target.profileId)}
          <div class="grid min-w-0 gap-2 rounded-12 border border-border-control p-3">
            <div class="flex min-w-0 items-center gap-2">
              <AgentFace {agent} size={32} />
              <Dropdown
                label={'Agent for task ' + (i + 1)}
                options={agentOptions}
                class="flex-1"
                value={task.agentId}
                onchange={(id) => Object.assign(task, assignment(id))}
              />
              {#if supportsAuto(target.cli)}
                <Dropdown
                  label={'Mode for task ' + (i + 1)}
                  options={modes.filter((m) => library.canElevate || !faster(m.value))}
                  bind:value={task.mode}
                />
              {/if}
              {#if tasks.length > 1}
                <button
                  type="button"
                  aria-label={'Remove task ' + (i + 1)}
                  class="rounded-8 p-1 text-content-secondary hover:bg-surface-inset"
                  onclick={() => tasks.splice(i, 1)}
                >
                  <Icon name="x" size={16} />
                </button>
              {/if}
            </div>
            <textarea
              bind:this={fields[task.id]}
              class="field w-full resize-y px-3 py-2"
              rows="2"
              maxlength="3000"
              aria-label={'Task ' + (i + 1)}
              placeholder={'What should ' + agent.name + ' work on?'}
              bind:value={task.goal}></textarea>
            <div class="flex flex-wrap items-center gap-2">
              <Dropdown
                size="sm"
                label={'Workspace for task ' + (i + 1)}
                {options}
                value={task.workspace}
                onchange={(v) => {
                  task.workspace = v;
                  task.ref = '';
                  if (v === 'attach_pr_or_branch') void readBranches();
                }}
              />
              <details class="min-w-0 grow basis-40 text-content-secondary">
                <summary class="cursor-pointer truncate">
                  {[profile?.label, target.model, target.effort].filter(Boolean).join(' · ')}
                </summary>
                <p class="mt-2 whitespace-pre-wrap wrap-anywhere">
                  {agentInstructions(agent, library.notes?.[agent.id])}
                </p>
              </details>
            </div>
            {#if task.workspace === 'attach_pr_or_branch'}
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <Dropdown
                  label={'Branch or PR for task ' + (i + 1)}
                  class="flex-1"
                  options={refs}
                  bind:value={task.ref}
                />
                {#if !pulls}
                  <Button size="sm" variant="secondary" busy={loading} onclick={readPulls}>
                    Load PRs
                  </Button>
                {:else if !pulls.length}
                  <span>No eligible PRs</span>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      {/each}
      <div>
        <Button variant="secondary" size="sm" disabled={tasks.length >= 16} onclick={add}>
          <Icon name="plus" size={14} /> Add task
        </Button>
      </div>
      {#if shared}
        <p role="status">
          {shared === 1
            ? 'Choose Same worktree on another task to share an isolated checkout.'
            : 'Tasks set to Same worktree share one isolated checkout. Their edits may overlap.'}
        </p>
      {/if}
      {#if tasks.some((t) => faster(t.mode))}
        <p role="status">
          Developer Mode applies to the tasks you selected. Auto lets agents run commands and change
          files without asking.
        </p>
      {/if}
    {/if}
    {#if limited}<p role="status" class="text-small text-content-secondary">
        Parallel work needs full text for every assigned profile.
        <a
          class="text-accent-label whitespace-nowrap underline underline-offset-2"
          href={'/settings#' + limited}
        >
          Review access
        </a>
      </p>{/if}
    {#if problem}<p role="alert" class="text-status-danger-label">{problem}</p>{/if}
  </fieldset>
  <div
    class="sticky bottom-0 flex justify-end gap-2 border-t border-border-subtle bg-surface-card px-6 py-4"
  >
    <Button variant="quiet" disabled={busy} onclick={close}>Cancel</Button>
    <Button {busy} disabled={blocked} onclick={launch}>
      Launch {tasks.length}
      {tasks.length === 1 ? 'chat' : 'chats'}
    </Button>
  </div>
</WorkflowDialog>
