<script lang="ts">
  import { messageSpelling } from '#lib/settings/spelling.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import { AI_NAME } from './progress.ts';
  import { supportsAuto } from './models.ts';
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
  import {
    reviewedScope,
    reviewIssue,
    sameProfile,
    initialAccess,
    teamProfiles,
    teamMode
  } from '../permits/run-access.ts';
  import RunAccess from '../permits/RunAccess.svelte';
  import { type TeamLibrary, roleLabel } from './team.ts';

  let { folder, library, close }: { folder: string; library: TeamLibrary; close: () => void } =
    $props();
  type Pull = {
    title: string;
    selection: { proof: string; sha: string; number: number; kind: 'pulls' };
  };
  type Branch = { ref: string; sha: string };
  const profiles = $derived(teamProfiles(library.profiles));
  let ref = $state('');
  const agents = $derived(
    library.agents.filter((a) =>
      profiles.some((p) => p.profileId === a.target.profileId && p.cli === a.target.cli)
    )
  );
  const agentOptions = $derived(
    agents.map((a) => ({ value: a.id, label: a.name + ' · ' + roleLabel(a) }))
  );
  let serial = 0;
  function assignment(id?: string) {
    const agent =
      agents.find((a) => a.id === id) ?? agents.find((a) => a.role === 'build') ?? agents[0];
    return { agentId: agent?.id ?? '' };
  }
  function newTask(id?: string) {
    return { id: ++serial, ...assignment(id), goal: '' };
  }
  let tasks = $state(untrack(() => [newTask(), newTask()]));
  let branches = $state<Branch[]>();
  let pulls = $state<Pull[]>();
  let busy = $state(false);
  let loading = $state(false);
  let problem = $state('');
  let fields = $state<HTMLTextAreaElement[]>([]);
  const refs = $derived([
    { value: '', label: 'Current checkout' },
    ...(pulls ?? []).map((p) => ({
      value: p.selection.proof,
      label: p.title.split('\n')[0] + ' · ' + p.selection.sha.slice(0, 8)
    })),
    ...(branches ?? []).map((b) => ({
      value: b.ref + '@' + b.sha,
      label: b.ref + ' · ' + b.sha.slice(0, 8)
    }))
  ]);
  let access = $state(
    untrack(() =>
      initialAccess(
        library,
        tasks.map((t) => agents.find((a) => a.id === t.agentId)?.target.mode)
      )
    )
  );
  const required = $derived(
    profiles.filter((p) =>
      tasks.some((t) => {
        const target = agents.find((a) => a.id === t.agentId)?.target;
        return !!target && sameProfile(p, { cli: target.cli, profileId: target.profileId ?? '' });
      })
    )
  );
  const pull = $derived(pulls?.find((p) => p.selection.proof === ref));
  const branch = $derived(ref && !pull ? ref : undefined);
  const envelope = $derived(
    reviewedScope(
      {
        ...access,
        project: access.project
          ? { ...access.project, baseBranch: branch || pull?.selection.sha || 'HEAD' }
          : undefined
      },
      required,
      platform.projectDesktop
    )
  );
  const autoAvailable = $derived(
    !!library.canElevate &&
      tasks.every((t) => supportsAuto(agents.find((a) => a.id === t.agentId)?.target.cli))
  );
  const accessIssue = $derived(
    (library.project && platform.teamProjectIssue) ||
      (!autoAvailable && access.posture === 'auto_worktree'
        ? 'Choose Ask or Plan for these providers.'
        : reviewIssue(envelope, tasks.length))
  );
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
      !!accessIssue ||
      tasks.some((t) => !t.goal.trim() || !agents.some((a) => a.id === t.agentId))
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
        envelope,
        branch,
        pull,
        tasks: tasks.map(({ agentId, goal }) => ({ agentId, goal, mode: teamMode(envelope) }))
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
  <fieldset disabled={busy} class="grid min-w-0 gap-3 px-6 py-4 text-small">
    <div class="text-content-secondary">
      <p>Give each teammate a task. Uuli coordinates the work from a new parent chat.</p>
    </div>
    {#if !agents.length}
      <p role="status">Connect an AI profile for these agents first.</p>
    {:else}
      {#each tasks as task, i (task.id)}
        {const agent = $derived(agents.find((a) => a.id === task.agentId))}
        {#if agent}
          {const target = $derived(agent.target)}
          {const profile = $derived(library.profiles.find((p) => p.id === target.profileId))}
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
              {...messageSpelling()}
              bind:this={fields[task.id]}
              class="field w-full resize-y px-3 py-2"
              rows="2"
              maxlength="3000"
              aria-label={'Task ' + (i + 1)}
              placeholder={'What should ' + agent.name + ' work on?'}
              bind:value={task.goal}></textarea>
            <div class="flex flex-wrap items-center gap-2">
              <details class="min-w-0 grow basis-40 text-content-secondary">
                <summary class="cursor-pointer truncate">
                  {[AI_NAME[target.cli], profile?.label, target.model, target.effort]
                    .filter(Boolean)
                    .join(' · ')}
                </summary>
                <p class="mt-2 whitespace-pre-wrap wrap-anywhere">
                  {agentInstructions(agent, library.notes?.[agent.id])}
                </p>
              </details>
            </div>
          </div>
        {/if}
      {/each}
      <div>
        <Button variant="secondary" size="sm" disabled={tasks.length >= 16} onclick={add}>
          <Icon name="plus" size={14} /> Add task
        </Button>
      </div>
      {#if library.project}
        <details
          class="text-small"
          ontoggle={(e) => {
            if (e.currentTarget.open) void readBranches();
          }}
        >
          <summary class="cursor-pointer font-medium text-accent-label">
            Choose a different branch or PR
          </summary>
          <div class="flex min-w-0 flex-wrap items-center gap-2 mt-2">
            <Dropdown
              label="Starting branch or PR"
              class="flex-1"
              options={refs}
              bind:value={ref}
            />
            {#if !pulls}
              <Button size="sm" variant="secondary" busy={loading} onclick={readPulls}>
                Load PRs
              </Button>
            {:else if !pulls.length}<span>No eligible PRs</span>{/if}
          </div>
        </details>
      {/if}
      <RunAccess
        bind:value={access}
        {required}
        providers={profiles}
        auto={autoAvailable || access.posture === 'auto_worktree'}
        baseBranch={envelope.project?.baseBranch}
      />
      {#if accessIssue}<p role="alert" class="text-status-danger-label">{accessIssue}</p>{/if}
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
  {#snippet footer()}
    <div
      class="flex shrink-0 justify-end gap-2 border-t border-border-subtle bg-surface-card px-6 py-4"
    >
      <Button variant="quiet" disabled={busy} onclick={close}>Cancel</Button>
      <Button {busy} disabled={blocked} onclick={launch}>Approve & start</Button>
    </div>
  {/snippet}
</WorkflowDialog>
