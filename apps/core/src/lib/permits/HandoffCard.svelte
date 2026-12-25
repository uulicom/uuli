<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import ProjectPicker from '#lib/chats/ProjectPicker.svelte';
  import ProjectConfig from '#lib/chats/ProjectConfig.svelte';
  import ProjectIcon from '#lib/chats/ProjectIcon.svelte';
  import {
    library as projects,
    projectAction,
    ProjectModeConflict
  } from '#lib/chats/projects.svelte.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import { handoffName, projectPath, projectSlug } from '#lib/chats/projects.ts';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { Refused } from '#lib/api.ts';
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import ChainReview from './ChainReview.svelte';
  import type { Reviewed } from '../server/workflows/chain-schema.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { chainStages } from '../chats/handoff-plan.ts';
  import { reviewedMode, reworkNotes } from '../chats/workflow-ui.ts';
  import { modes, type ChatMode } from '../chats/models.ts';
  import { untrack } from 'svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { answer } from './permits.svelte.ts';
  import { HANDOFF_REQUEST, type ChatBatch, type PermitAsk } from './types.ts';

  let { ask, batch }: { ask: PermitAsk; batch: ChatBatch } = $props();
  let selected = $state(untrack(() => batch.tasks.map((_, i) => i)));
  let briefs = $state(untrack(() => batch.tasks.map((t) => t.brief)));
  let specialists = $state(untrack(() => batch.tasks.map((t) => t.agentId ?? '')));
  let overrides = $state(untrack(() => batch.tasks.map(() => '')));
  const profiles = $derived(batch.specialists?.filter((a) => a.profile) ?? []);
  let gates = $state<('pause' | 'auto')[]>(untrack(() => batch.tasks.map((t) => t.gate ?? 'auto')));
  const ordered = $derived(batch.tasks.some((t) => t.chain));
  let developer = $state(
    untrack(() => (ordered ? batch.developer === 'isolated' : !!batch.developer))
  );
  let chains = $state<Reviewed[][]>(
    untrack(() =>
      batch.tasks.map(
        (t) =>
          t.chain?.map((s, j) => {
            const role =
              s.role ?? batch.specialists?.find((a) => a.id === s.agentId)?.role ?? 'custom';
            return {
              agentId: s.agentId,
              role,
              goal: s.goal,
              gate: s.gate ?? 'auto',
              workspace: s.workspace ?? (j ? 'shared_worktree' : 'new_worktree'),
              mode: s.mode ?? preferred(s.agentId, role)
            };
          }) ?? []
      )
    )
  );
  function summary(steps: Reviewed[]) {
    const name = (id: string) =>
      batch.specialists?.find((a) => a.id === id)?.label.split(' · ')[0] ?? 'Agent';
    const names = steps.map((s) => name(s.agentId));
    const labels = steps.map(
      (s, i) =>
        names[i] +
        ' · ' +
        (batch.specialists?.find((a) => a.id === s.agentId)?.preferred
          ? modes.find((m) => m.value === s.mode)?.label
          : 'Provider defaults')
    );
    const pauses = steps.flatMap((s, i) => (s.gate === 'pause' ? [names[i]] : []));
    return (
      labels.join(' → ') +
      ' · ' +
      (pauses.length ? 'Pause after ' + pauses.join(', ') : 'Auto-advance') +
      reworkNotes(chainStages(steps, name))
        .map((note) => ' · ' + note)
        .join('')
    );
  }
  function preferred(id: string, role?: string): ChatMode {
    const m = batch.specialists?.find((a) => a.id === id)?.preferred;
    return reviewedMode(
      [m ?? (role && !['build', 'verify'].includes(role) ? 'plan' : 'ask')],
      developer
    );
  }
  let stageModes = $state(
    untrack(() => specialists.map((id, i) => batch.tasks[i].mode ?? preferred(id)))
  );
  const requested = $derived(batch.proposedPermissions);
  const suggested = $derived([
    ...new Set(requested?.commandPrefixes?.map((s) => s.trim().replace(/ +/g, ' ')) ?? [])
  ]);
  let worktrees = $state(
    untrack(
      () =>
        !developer &&
        !!(
          (batch.base || batch.needsProject) &&
          (requested?.autoSave || requested?.commands || suggested.length)
        )
    )
  );
  const isolated = $derived(developer ? batch.developer === 'isolated' : ordered || worktrees);
  let commands = $state(
    untrack(() => !!(requested?.commands ?? requested?.commandPrefixes?.length))
  );
  let autoSave = $state(untrack(() => !!requested?.autoSave));
  let prefixes = $state(untrack(() => [...suggested]));
  let allChecks = $state(untrack(() => !suggested.length));
  let busy = $state(false);
  let problem = $state('');
  const durable = $derived(ask.id.startsWith('handoff-'));
  const count = $derived(
    selected.length + (ordered ? ' run' : ' chat') + (selected.length === 1 ? '' : 's')
  );
  async function reply(allow: boolean) {
    if (busy) return;
    busy = true;
    problem = '';
    try {
      await answer(
        ask,
        allow,
        false,
        undefined,
        undefined,
        allow
          ? {
              selected,
              ...(ordered ? { chains } : {}),
              briefs,
              gates,
              specialists,
              overrides,
              modes: stageModes,
              developer,
              worktrees: ordered ? !developer : worktrees,
              commands: platform.projectCommands && isolated && commands,
              ...(platform.projectCommands &&
                isolated &&
                commands &&
                !allChecks && { commandPrefixes: prefixes }),
              autoSave: isolated && autoSave
            }
          : undefined
      );
      if (allow) void refreshRuns();
    } catch (error) {
      if (durable && error instanceof Refused && error.status === 409) {
        problem =
          'Check the folder and connected profiles, then try again. You can also dismiss this proposal.';
      } else
        toast('This request is no longer waiting. Check the sidebar for any chats that started.');
    } finally {
      busy = false;
    }
  }
  let choosing = $state(false);
  let proposedName = $state(
    untrack(() => {
      const parent = chats.list.find((c) => c.id === ask.chat);
      return handoffName(batch.projectName, parent?.private ? undefined : parent?.title);
    })
  );
  let selectedProject = $state('');
  let needsAskMode = $state(false);
  const chosen = $derived(projects.projects.find((p) => p.id === selectedProject));
  async function prepare(existing?: string) {
    if (busy) return;
    busy = true;
    if (existing) {
      selectProject(existing);
      choosing = false;
    }
    try {
      if (!selectedProject)
        selectProject(await projectAction({ action: 'create', name: proposedName }));
      await projectAction({
        action: 'prepare',
        chat: ask.chat,
        proposal: ask.id,
        code: ask.code,
        id: selectedProject,
        ...(needsAskMode && { switchToAsk: true })
      });
      problem = '';
    } catch (e) {
      needsAskMode = e instanceof ProjectModeConflict;
      problem = e instanceof Error ? e.message : 'Could not prepare the handoff.';
    } finally {
      busy = false;
    }
  }
  function selectProject(id: string) {
    selectedProject = id;
    needsAskMode = false;
    problem = '';
  }
</script>

{#if batch.needsProject}
  <ActionCard
    {busy}
    icon="box"
    label="Team handoff"
    title={selectedProject ? 'Link this project to the chat?' : 'Create a project for this chat?'}
    meta="Give the team a place to work. Your chat stays here."
  >
    <div class="grid gap-3 text-small">
      <details open={batch.tasks.length === 1}>
        <summary class="cursor-pointer font-medium text-accent-label">
          Review {batch.tasks.length} proposed {batch.tasks.length === 1 ? 'run' : 'runs'}
        </summary>
        <div class="mt-2 grid max-h-52 gap-2 overflow-auto">
          {#each batch.tasks as task}
            <div class="flex flex-wrap items-center gap-2">
              {#each task.chain ?? [] as step, i}
                {@const agent = batch.specialists?.find((a) => a.id === step.agentId)}
                {#if i}<span aria-hidden="true">→</span>{/if}
                <span class="rounded-8 bg-accent-surface px-2 py-1 font-medium text-accent-label">
                  {agent?.label.split(' · ')[0] ?? step.role}
                </span>
              {/each}
            </div>
            <details>
              <summary class="cursor-pointer text-accent-label">{task.title}</summary>
              <p class="mt-2 whitespace-pre-wrap wrap-anywhere">{task.brief}</p>
            </details>
          {/each}
        </div>
      </details>
      <div class="flex items-center gap-3">
        {#if selectedProject}
          <ProjectIcon
            name={chosen?.name || proposedName}
            icon={chosen?.icon || chosen?.repoIcon}
            size={38}
          />
          <div class="grid min-w-0 flex-1 gap-1">
            <strong class="wrap-anywhere">{chosen?.name || proposedName}</strong>
            <p class="font-mono text-content-secondary wrap-anywhere">
              {chosen?.path ?? projectPath(proposedName)}
            </p>
          </div>
        {:else}
          <ProjectIcon name={proposedName || 'Project'} size={38} />
          <div class="grid min-w-0 flex-1 gap-1">
            <input
              class="field h-8 px-2"
              bind:value={proposedName}
              aria-label="Project name"
              maxlength="80"
              disabled={busy}
            />
            <p class="font-mono text-content-secondary wrap-anywhere">
              {projectPath(proposedName)}
            </p>
          </div>
        {/if}
      </div>
      {#if !selectedProject}
        <p class="text-content-secondary">
          Uuli will create a local Git repository with an empty first commit. You’ll review the
          steps before launching.
        </p>
      {/if}
      {#if problem}<p class="rounded-8 bg-surface-inset px-3 py-2 font-medium" role="alert">
          {problem}
        </p>{/if}
      <div class="flex flex-wrap items-center justify-end gap-1">
        <Button
          size="sm"
          variant="quiet"
          disabled={busy}
          class="me-auto"
          onclick={() => (choosing = true)}
        >
          {selectedProject ? 'Change project' : 'Use existing project'}
        </Button>
        <Button size="sm" variant="quiet" disabled={busy} onclick={() => reply(false)}>
          Dismiss
        </Button>
        <Button
          size="sm"
          class={needsAskMode ? 'w-full mt-1' : ''}
          {busy}
          disabled={!selectedProject && !projectSlug(proposedName)}
          onclick={() => prepare()}
        >
          {needsAskMode
            ? 'Switch to Ask me and continue'
            : selectedProject
              ? 'Try again'
              : 'Create project'}
        </Button>
      </div>
    </div>
  </ActionCard>
  {#if choosing}<ProjectPicker codeOnly choose={prepare} close={() => (choosing = false)} />{/if}
{:else}
  {#if batch.project && projects.projects.some((p) => p.path === batch.project)}<ProjectConfig
      path={batch.project}
      name={projects.projects.find((p) => p.path === batch.project)?.name ?? 'Project'}
    />{/if}
  <ActionCard
    {busy}
    icon="layers"
    label="Hand off"
    title="Choose what to start"
    meta={durable
      ? 'Waiting for you. Review each brief, then launch or dismiss.'
      : 'Review each brief and who will receive it.'}
  >
    <fieldset disabled={busy} class="flex flex-col gap-3 text-small min-w-0">
      {#if batch.tasks.length > 1}
        <div class="flex items-center justify-between">
          <span class="text-content-secondary">{count} selected</span>
          <Button
            size="sm"
            variant="quiet"
            onclick={() =>
              (selected =
                selected.length === batch.tasks.length ? [] : batch.tasks.map((_, i) => i))}
          >
            {selected.length === batch.tasks.length ? 'Clear all' : 'Select all'}
          </Button>
        </div>
      {/if}
      <div
        class="grid max-h-[min(48vh,30rem)] overflow-y-auto rounded-8 border border-border-control bg-surface-card divide-y divide-border-control"
      >
        {#each batch.tasks as task, i (i)}
          {@const chosen = batch.specialists?.find((a) => a.id === specialists[i])}
          {@const target = profiles.find((a) => a.id === overrides[i]) ?? chosen}
          {@const workspace = task.sharedBranch
            ? 'Shared worktree'
            : worktrees || (developer && batch.developer === 'isolated')
              ? 'New worktree'
              : developer
                ? 'Project folder'
                : 'Chat only'}
          <div class="flex items-start gap-3 px-3 py-3">
            <input
              type="checkbox"
              class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
              aria-label={'Start ' + task.title}
              value={i}
              bind:group={selected}
            />
            <details class="min-w-0 flex-1">
              <summary class="cursor-pointer font-semibold wrap-anywhere">
                {task.title}
                {#if task.sharedBranch}<span class="block text-small">
                    Continue on {task.sharedBranch}, including local changes
                  </span>{/if}
                {#if task.preview}<span class="block text-small">
                    {(developer && batch.developer === 'isolated') || worktrees
                      ? 'Start a managed preview'
                      : 'Preview needs an isolated worktree'}
                  </span>{/if}
                {#if task.chain && chains[i].some( (step) => batch.specialists?.some((a) => a.id === step.agentId && (a.spec || a.icon)) )}
                  <span class="mt-2 grid gap-2">
                    {#each chains[i] as step, index}
                      {@const who = batch.specialists?.find((a) => a.id === step.agentId)}
                      <span class="flex gap-2 items-center">
                        <span class="text-content-secondary text-caption tabular-nums">
                          {index + 1}
                        </span>
                        {#if who?.spec}
                          <WorkerIdentity
                            spec={{ ...who.spec, mode: step.mode }}
                            workspace={step.workspace === 'shared_worktree'
                              ? 'Shared worktree'
                              : 'New worktree'}
                          />
                        {:else}
                          {#if who?.icon}
                            <AgentFace
                              agent={{ id: who.id, icon: who.icon, name: who.label }}
                              size={30}
                            />
                          {/if}
                          <span class="text-small">
                            {who?.label ?? step.role} · {modes.find((m) => m.value === step.mode)
                              ?.label} · {step.workspace === 'shared_worktree'
                              ? 'Shared worktree'
                              : 'New worktree'}
                          </span>
                        {/if}
                        {#if step.gate === 'pause'}<span
                            class="text-caption text-content-secondary"
                          >
                            Pause
                          </span>{/if}
                      </span>
                    {/each}
                  </span>
                {:else if target?.spec}
                  <span class="mt-1.5 flex items-center gap-2">
                    {#if chosen?.icon}
                      <AgentFace
                        agent={{ id: chosen.id, icon: chosen.icon, name: chosen.label }}
                        size={30}
                      />
                      <strong>{chosen.label.split(' · ')[0]}</strong>
                    {/if}
                    <WorkerIdentity
                      textOnly={!!chosen?.icon}
                      spec={{ ...target.spec, mode: stageModes[i] }}
                      {workspace}
                    />
                    {#if gates[i] === 'pause'}<span class="text-caption text-content-secondary">
                        Pause
                      </span>{/if}
                  </span>
                {:else}
                  <span
                    class="mt-1 flex gap-2 items-center text-small text-content-secondary font-normal"
                  >
                    {#if !task.chain && chosen?.icon}
                      <AgentFace
                        agent={{ id: chosen.id, icon: chosen.icon, name: chosen.label }}
                        size={30}
                      />
                    {/if}
                    {#if task.chain}{summary(chains[i])}{:else}
                      {chosen && target && overrides[i]
                        ? chosen.label.split(' · ')[0] + ' · ' + target.label
                        : (chosen?.label ?? batch.provider)} · {target && !target.preferred
                        ? 'Provider defaults'
                        : modes.find((m) => m.value === stageModes[i])?.label} · {workspace}{gates[
                        i
                      ] === 'pause'
                        ? ' · Pause for me'
                        : ''}{/if}
                  </span>
                {/if}
              </summary>
              <textarea
                class="mt-2 w-full rounded-8 bg-surface-inset p-2"
                rows="5"
                aria-label={'Brief for ' + task.title}
                bind:value={briefs[i]}></textarea>
              {#if task.chain}
                <ChainReview {batch} {developer} title={task.title} bind:steps={chains[i]} />
              {:else}
                <Dropdown
                  label={'Gate for ' + task.title}
                  bind:value={gates[i]}
                  options={[
                    { value: 'pause', label: 'Pause for me' },
                    { value: 'auto', label: 'Auto-advance' }
                  ]}
                />
                <p class="text-small text-content-secondary">
                  {gates[i] === 'pause'
                    ? 'Stops here and shows you the results before starting the next step. Best after planning or before publishing changes.'
                    : 'Moves straight to the next step as soon as this one finishes cleanly. Best when you want your agents moving fast without waiting on clicks.'}
                </p>
                {#if batch.specialists?.length}
                  <Dropdown
                    label={'Agent for ' + task.title}
                    value={specialists[i]}
                    onchange={(id) => {
                      specialists[i] = id;
                      overrides[i] = '';
                      stageModes[i] = preferred(id);
                    }}
                    options={[
                      { value: '', label: batch.provider },
                      ...batch.specialists.map((a) => ({ value: a.id, label: a.label }))
                    ]}
                  />
                  {#if chosen && !chosen.profile && profiles.length}
                    <Dropdown
                      label={'Provider for ' + task.title}
                      value={overrides[i]}
                      onchange={(id) => {
                        overrides[i] = id;
                        stageModes[i] = preferred(id || specialists[i]);
                      }}
                      options={[
                        { value: '', label: 'Use agent settings' },
                        ...profiles.map((a) => ({ value: a.id, label: a.label }))
                      ]}
                    />
                  {/if}
                  {#if target?.preferred}
                    <Dropdown
                      label={'Mode for ' + task.title}
                      options={modes.filter(
                        (m) => developer || m.value === 'ask' || m.value === 'plan'
                      )}
                      bind:value={stageModes[i]}
                    />
                  {/if}
                  <p class="mt-1 whitespace-pre-wrap text-content-secondary">
                    {batch.specialists.find((a) => a.id === specialists[i])?.instructions ?? ''}
                  </p>
                {/if}
              {/if}
            </details>
          </div>
        {/each}
      </div>
      {#if ordered}
        <p class="text-content-secondary">
          Each run starts in its own worktree. Agents receive the brief and the previous step’s
          result.
        </p>
      {:else}
        <details class="text-content-secondary">
          <summary class="cursor-pointer">First message for each chat</summary>
          <p class="mt-1">{HANDOFF_REQUEST}</p>
        </details>
      {/if}
      {#if batch.project}
        <p class="text-content-secondary wrap-anywhere">Project · {batch.project}</p>
      {/if}
      {#if batch.developer && (!ordered || batch.developer === 'isolated')}
        <label class="flex items-start gap-2">
          <input
            class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
            type="checkbox"
            checked={developer}
            disabled={(ordered && !batch.base) || !!batch.tasks[0].sharedBranch}
            onchange={(event) => {
              developer = event.currentTarget.checked;
              worktrees = commands = autoSave = false;
              for (const steps of chains)
                for (const step of steps) step.mode = preferred(step.agentId, step.role);
              stageModes = specialists.map((id, i) => preferred(overrides[i] || id));
            }}
          />
          <span>
            Approve the selected briefs with this folder’s Developer Mode.
            {batch.tasks[0].sharedBranch
              ? 'The agent can edit the selected worktree.'
              : batch.developer === 'isolated'
                ? 'Each chat can run commands and edit its own worktree.'
                : 'All chats can run commands and edit the same folder. Their changes may overlap.'}
            {#if developer && isolated && (requested || commands || autoSave)}
              The permissions below take precedence over Auto. Plan stays read-only.
            {:else if developer && selected.some((i) => chains[i].some((s) => s.mode === 'auto') || stageModes[i] === 'auto')}
              Auto lets your provider make changes without asking.
            {/if}
          </span>
        </label>
      {/if}
      {#if batch.base && !developer && !ordered}
        <label class="flex items-start gap-2">
          <input
            class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
            type="checkbox"
            bind:checked={worktrees}
            onchange={() => {
              commands = false;
              autoSave = false;
            }}
          />
          <span>
            New isolated worktree · {batch.base}
            <span class="block text-content-secondary">
              Gives this agent its own clean copy of the repo on a new branch. Use this for
              independent tasks or parallel work so agents never step on each other's files.
            </span>
          </span>
        </label>
      {/if}
      {#if isolated || requested}
        <section class="grid gap-3 border border-border-control rounded-12 p-3">
          <div>
            <h3 class="font-semibold">Permissions for these workers</h3>
            {#if requested}
              <p class="mt-1 text-content-secondary wrap-anywhere">
                <span class="font-medium">
                  Requested by {batch.requestedBy ?? batch.provider}
                </span>{#if requested.reason}
                  · {requested.reason}{/if}
              </p>
            {/if}
          </div>
          {#if !isolated}
            <p class="text-content-secondary">These permissions require an isolated worktree.</p>
          {/if}
          <div class="flex items-center justify-between gap-3">
            <span>Auto-save edits inside isolated worktrees</span>
            <Toggle
              label="Auto-save edits inside isolated worktrees"
              disabled={!isolated}
              checked={isolated && autoSave}
              onchange={(value) => (autoSave = value)}
            />
          </div>
          {#if platform.projectCommands}
            <div class="flex items-center justify-between gap-3">
              <span>
                {platform.os === 'darwin'
                  ? 'Run sandboxed checks inside isolated worktrees'
                  : 'Run offline checks in temporary copies of isolated worktrees'}
              </span>
              <Toggle
                label="Run sandboxed checks inside isolated worktrees"
                disabled={!isolated}
                checked={isolated && commands}
                onchange={(value) => {
                  if (value && !prefixes.length) prefixes = [...suggested];
                  commands = value;
                }}
              />
            </div>
            {#if suggested.length && isolated && commands}
              <div class="grid gap-2">
                {#if !allChecks}
                  <div class="flex flex-wrap gap-1.5">
                    {#each prefixes as prefix (prefix)}
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={'Remove ' + prefix}
                        class="max-w-full min-w-0"
                        onclick={() => {
                          prefixes = prefixes.filter((s) => s !== prefix);
                          if (!prefixes.length) commands = false;
                        }}
                      >
                        <code class="truncate" title={prefix}>{prefix}</code>
                        <span aria-hidden="true">×</span>
                      </Button>
                    {/each}
                  </div>
                {/if}
                <div class="flex items-center justify-between gap-3 text-content-secondary">
                  <span>Allow all supported sandboxed checks</span>
                  <Toggle label="Allow all supported sandboxed checks" bind:checked={allChecks} />
                </div>
              </div>
            {/if}
            <p class="text-content-secondary">
              Scoped to these isolated worktrees only. Commits, pushes, deletes, secrets, and
              external tools still ask you.
            </p>
          {:else}
            <p class="text-content-secondary">
              Edits stay in the isolated worktree. Workers can’t run shell commands or tests here.
            </p>
          {/if}
        </section>
      {/if}
      {#if problem}<p role="alert" class="text-status-danger-label">{problem}</p>{/if}
      <div class="action-footer">
        <Button
          size="sm"
          disabled={busy ||
            !selected.length ||
            briefs.some((b) => !b.trim() || b.length > 16000) ||
            chains.some((steps) => steps.some((s) => !s.goal.trim()))}
          onclick={() => void reply(true)}
        >
          Launch {count}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onclick={() => void reply(false)}>
          {durable ? 'Dismiss' : 'Not now'}
        </Button>
      </div>
    </fieldset>
  </ActionCard>
{/if}
