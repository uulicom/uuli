<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import ProjectPicker from '#lib/chats/ProjectPicker.svelte';
  import ProjectConfig from '#lib/chats/ProjectConfig.svelte';
  import ProjectIcon from '#lib/chats/ProjectIcon.svelte';
  import { library as projects, refreshProjects } from '#lib/chats/projects.svelte.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import type { Creation } from '#lib/chats/creations.ts';
  import { handoffName, projectPath, projectSlug, suggestedProjects } from '#lib/chats/projects.ts';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { Refused } from '#lib/api.ts';
  import { suggestedDraft, stepCaption } from './build-review.ts';
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import StandIn from './StandIn.svelte';
  import PlanEditor from './PlanEditor.svelte';
  import TeamAccess from '#lib/chats/TeamAccess.svelte';
  import AutoModes from '#lib/chats/AutoModes.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import ChainReview from './ChainReview.svelte';
  import type { Reviewed } from '../server/workflows/chain-schema.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { pathProblem, pathOptions, stepNumber, pathLabel } from '../chats/workflow-paths.ts';
  import { chainStages } from '../chats/handoff-plan.ts';
  import { reviewedMode, reworkNotes } from '../chats/workflow-ui.ts';
  import { modes, prettyModelLabel, type ChatMode } from '../chats/models.ts';
  import { onMount, untrack } from 'svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { answer, BuildRefused } from './permits.svelte.ts';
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
              ...(s.path && { path: structuredClone($state.snapshot(s.path)) }),
              agentId: s.agentId,
              role,
              goal: s.goal,
              gate: s.gate ?? 'auto',
              workspace: s.path
                ? s.path.filesFrom
                  ? 'shared_worktree'
                  : 'new_worktree'
                : (s.workspace ?? (j ? 'shared_worktree' : 'new_worktree')),
              mode: s.mode ?? preferred(s.agentId, role)
            };
          }) ?? []
      )
    )
  );
  const paths = $derived(
    chains.map((steps) =>
      chainStages(
        steps,
        (id) => batch.specialists?.find((a) => a.id === id)?.label.split(' · ')[0] ?? 'Agent'
      )
    )
  );
  const graph = $derived(paths.some((p) => p[0]?.dependsOn));
  let editor = $state<{ index: number; step: number }>();
  const needsCombine = $derived(selected.some((i) => paths[i].some((s) => s.integrate)));
  let coordinate = $state(true);
  let combine = $state(true);
  const issue = $derived(
    paths.map((path) => pathProblem(path)).find(Boolean) ||
      (chains.some((c) => c.some((s) => s.path?.integrate && s.mode === 'plan'))
        ? 'Choose an editing mode for integration.'
        : '')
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
  const offering = $derived(!!(batch.needsProject || batch.offerProject));
  let worktrees = $state(
    untrack(
      () =>
        !developer &&
        !!(
          ordered ||
          batch.needsProject ||
          batch.requiresCopy ||
          batch.preferCopy ||
          (batch.offerProject && batch.projectName) ||
          (batch.base && (requested?.autoSave || requested?.commands || suggested.length))
        )
    )
  );
  const isolated = $derived(
    !batch.resultsOnly && (developer ? batch.developer === 'isolated' : ordered || worktrees)
  );
  let commands = $state(
    untrack(
      () =>
        !batch.resultsOnly && !batch.tasks.some((t) => t.preview) && requested?.commands !== false
    )
  );
  let autoSave = $state(untrack(() => !!requested?.autoSave));
  let prefixes = $state(untrack(() => [...suggested]));
  let allChecks = $state(true);
  let limitAuto = $state(false);
  let limitEdits = $state(false);
  import AutonomyPicker from '../chats/AutonomyPicker.svelte';
  import { defaultPolicy } from '../chats/autonomy.ts';
  let autonomy = $state(defaultPolicy());
  let starterPackage = $state(true);
  let allowPreviews = $state(true);
  const autoChain = $derived(selected.some((i) => chains[i].some((s) => s.mode === 'auto')));
  const autoWorkers = $derived(
    developer &&
      isolated &&
      (autoChain || selected.some((i) => !chains[i].length && stageModes[i] === 'auto'))
  );
  const packageOption = $derived(autoWorkers && autoChain && !limitEdits);
  const scopedAuto = $derived(
    autoWorkers &&
      !!(
        requested ||
        commands ||
        autoSave ||
        limitAuto ||
        limitEdits ||
        (packageOption && starterPackage)
      )
  );
  const autoCommands = $derived(scopedAuto && platform.projectCommands && !limitAuto);
  const autoEdits = $derived(scopedAuto && !limitEdits && !autoSave);
  let busy = $state(false);
  let problem = $state('');
  const durable = $derived(ask.id.startsWith('handoff-'));
  const count = $derived(
    selected.length + (ordered ? ' run' : ' chat') + (selected.length === 1 ? '' : 's')
  );
  async function reply(allow: boolean) {
    if (busy || (allow && linking && !selection && checkingDrafts)) return;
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
              ...(ordered
                ? {
                    chains,
                    autonomy,
                    ...(graph && { coordinate }),
                    combine: needsCombine && combine
                  }
                : {}),
              briefs,
              gates,
              specialists: specialists.map((id, i) =>
                !id && !chains[i].length && stageModes[i] === 'auto'
                  ? (batch.defaultWorker ?? id)
                  : id
              ),
              overrides,
              modes: stageModes,
              developer,
              ...(scopedAuto && { autoEdits, autoCommands }),
              ...(previewOption && { autoPreviews: allowPreviews }),
              ...(packageOption && starterPackage && { starterPackage: true }),
              worktrees: !batch.resultsOnly && (ordered ? !developer : worktrees),
              commands: platform.projectCommands && isolated && commands,
              ...(platform.projectCommands &&
                isolated &&
                commands &&
                !allChecks && { commandPrefixes: prefixes }),
              autoSave: isolated && autoSave
            }
          : undefined,
        allow && linking
          ? {
              ...(selection ? selection : { name: proposedName, ...(draft && { draft }) })
            }
          : undefined
      );
      if (allow) void refreshRuns();
    } catch (error) {
      if (error instanceof BuildRefused) {
        problem = error.message;
        void refreshProjects();
      } else if (durable && error instanceof Refused && error.status === 409) {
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
  type ReviewedProject = { id: string; base: 'main' | 'local' | 'head' };
  let selection = $state<ReviewedProject>();
  const linking = $derived(offering && isolated);
  const chosen = $derived(projects.projects.find((p) => p.id === selection?.id));
  const request = $derived(
    ask.chat && batch.sourceLine
      ? chats.lines[ask.chat]?.find((line) => line.id === batch.sourceLine && line.role === 'you')
          ?.text
      : undefined
  );
  const matches = $derived(
    linking && !selection
      ? suggestedProjects(
          projects.projects.filter((p) => p.code),
          [proposedName, request].filter(Boolean).join(' ')
        ).slice(0, 2)
      : []
  );
  let versions = $state<Creation[]>([]);
  let checkingDrafts = $state(false);
  let seed = $state<{ id: string; review: string }>();
  const review = $derived(
    JSON.stringify([
      proposedName,
      selected,
      specialists,
      overrides,
      chains.map((steps) => steps.map((step) => step.agentId))
    ])
  );
  const draft = $derived(seed && seed.review === review ? seed.id : '');
  function selectDraft(id: string) {
    seed = id ? { id, review } : undefined;
  }
  let editing = $state(false);
  onMount(() => {
    if (!offering || !ask.chat) return;
    void refreshProjects();
    const original = review;
    const propose = linking && !!batch.sourceLine;
    checkingDrafts = true;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 5000);
    void fetch('/api/chats/' + encodeURIComponent(ask.chat) + '/creations', {
      signal: abort.signal
    })
      .then(async (res) => (res.ok ? res.json() : undefined))
      .then((data) => {
        versions = data?.versions ?? [];
        if (propose && !editing && linking && !selection && review === original) {
          const match = suggestedDraft(versions, proposedName, request);
          if (match) selectDraft(match.id);
        }
      })
      .catch(() => {
        /* A new copy can still start with an empty project. */
      })
      .finally(() => {
        clearTimeout(timeout);
        checkingDrafts = false;
      });
    return () => abort.abort();
  });
  async function choose(id: string) {
    if (busy) return;
    busy = true;
    problem = '';
    try {
      const response = await fetch('/api/projects?review=' + encodeURIComponent(id));
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.base)
        throw Error(data?.message || 'Open a Git project with at least one commit.');
      selection = { id, base: data.base };
      worktrees = true;
      seed = undefined;
      choosing = editing = false;
    } catch (e) {
      if (choosing) throw e;
      problem = e instanceof Error ? e.message : 'Choose another project.';
    } finally {
      busy = false;
    }
  }

  const roster = $derived(
    selected.flatMap((i) => {
      const steps = chains[i].length
        ? chains[i]
        : [{ agentId: specialists[i], mode: stageModes[i], role: undefined, gate: gates[i] }];
      return steps.map((step, j) => {
        const agent = batch.specialists?.find((a) => a.id === step.agentId);
        const target = profiles.find((p) => p.id === overrides[i]) ?? agent;
        const worker = agent ? agent.spec : batch.providerSpec;
        const provider =
          target?.provider ?? target?.label.split(' · ')[agent?.icon ? 1 : 0] ?? batch.provider;
        return {
          key: JSON.stringify([i, j, step.agentId, target?.id]),
          eligible:
            (!!target?.preferred && !target.managedOnly) ||
            (!step.agentId && !!batch.defaultWorker),
          set: (mode: ChatMode) => {
            if (chains[i].length) chains[i][j].mode = mode;
            else stageModes[i] = mode;
          },
          agent,
          target,
          spec: target ? target.spec : batch.providerSpec,
          provider,
          mode: step.mode,
          gate: step.gate,
          name: worker?.model
            ? prettyModelLabel(worker.model)
            : (agent?.label.split(' · ')[0] ?? batch.provider),
          role: step.role ?? agent?.role
        };
      });
    })
  );
  function selectTask(index: number, checked: boolean) {
    selected = checked
      ? [...new Set([...selected, index])].sort((a, b) => a - b)
      : selected.filter((i) => i !== index);
  }
  const team = $derived(roster.length > 1);
  const providers = $derived(
    new Intl.ListFormat('en').format([...new Set(roster.map((s) => s.provider))])
  );
  const title = $derived(
    linking
      ? chosen?.name || proposedName || 'New project'
      : selected.length === 1
        ? batch.tasks[selected[0]].title
        : 'Choose what to start'
  );
  const base = $derived(
    selection
      ? { main: 'local origin/main', local: 'local main', head: 'the current commit' }[
          selection.base
        ]
      : batch.base
  );
  const details = $derived(
    linking && !selection
      ? 'New project on this computer · ' + projectPath(proposedName)
      : (linking && selection ? chosen?.path : batch.project) || ''
  );
  const preview = $derived(selected.some((i) => batch.tasks[i].preview));
  const previewOption = $derived(autoCommands && !preview);
  const previewOnly = $derived(
    batch.tasks.length === 1 &&
      !!batch.tasks[0].preview &&
      !!batch.tasks[0].sharedBranch &&
      !requested
  );
  const previewBlocked = $derived(previewOnly && !['approve', 'auto'].includes(stageModes[0]));
  const invalid = $derived(
    briefs.some((b) => !b.trim() || b.length > 16000) ||
      chains.some((steps) => steps.some((s) => !s.goal.trim()))
  );
</script>

{#if batch.project && projects.projects.some((p) => p.path === batch.project)}<ProjectConfig
    path={batch.project}
    name={projects.projects.find((p) => p.path === batch.project)?.name ?? 'Project'}
  />{/if}
<ActionCard
  {busy}
  icon={isolated ? 'box' : 'layers'}
  label={isolated ? 'Working copy' : team ? 'Team handoff' : 'Hand off'}
  {title}
  meta={details}
>
  {#snippet headerEnd()}
    {#if offering}
      <Button
        class="ms-auto"
        variant="quiet"
        size="sm"
        disabled={busy}
        onclick={() => (editing = !editing)}
      >
        {editing ? 'Done' : linking ? 'Change' : 'Use a working copy'}
      </Button>
    {/if}
  {/snippet}
  <fieldset disabled={busy} class="flex flex-col gap-3 text-small min-w-0">
    {#if offering && editing}
      <div class="action-detail grid gap-2">
        {#if linking && !selection}
          <label class="grid gap-1">
            Project name
            <input class="field h-8 px-2" bind:value={proposedName} maxlength="80" />
          </label>
        {/if}
        <div class="flex flex-wrap gap-2">
          {#if !linking || selection}
            <Button
              size="sm"
              variant="secondary"
              onclick={() => {
                worktrees = true;
                selection = undefined;
                problem = '';
              }}
            >
              New project
            </Button>
          {/if}
          <Button size="sm" variant="secondary" onclick={() => (choosing = true)}>
            Use existing project
          </Button>
          {#if batch.offerProject && linking && !ordered && !preview}
            <Button
              size="sm"
              variant="quiet"
              onclick={() => {
                worktrees = commands = autoSave = editing = false;
                seed = undefined;
                problem = '';
              }}
            >
              Chat only
            </Button>
          {/if}
        </div>
      </div>
    {/if}
    {#if linking && matches.length}
      <div class="flex flex-wrap gap-1 items-center text-content-secondary">
        <span>Use an existing project?</span>
        {#each matches as match}
          <Button size="sm" variant="quiet" onclick={() => choose(match.id)}>
            <ProjectIcon
              name={match.name}
              icon={match.icon || match.repoIcon}
              size={20}
            />{match.name}
          </Button>
        {/each}
      </div>
    {/if}
    {#if linking && !selection && checkingDrafts}
      <span role="status" class="text-content-secondary">Checking this chat for drafts…</span>
    {:else if linking && !selection && versions.length}
      <div class="grid gap-1">
        <span class="font-medium">Start with</span>
        <Dropdown
          label="Start with"
          value={draft}
          onchange={selectDraft}
          options={[
            { value: '', label: 'Empty project' },
            ...versions.map((v) => ({
              value: v.id,
              label: 'Copy ' + v.name + ' · Version ' + v.version + (v.current ? ' · Current' : '')
            }))
          ]}
        />
        {#if draft}<span class="text-content-secondary text-caption">
            Your original stays in this chat.
          </span>{/if}
      </div>
    {/if}
    {#if linking && selection && !chosen}
      <p role="alert">This project isn’t available. Choose another one.</p>
    {/if}
    {#each batch.specialists?.filter((a) => a.specialty && roster.some((member) => member.agent?.id === a.id)) ?? [] as guest (guest.id)}
      <StandIn agent={guest} folder={batch.folder} />
    {/each}
    {#if roster.length}
      {#if !graph}<div class="flex items-center flex-wrap gap-3 border-t border-border-subtle pt-3">
          {#each roster.slice(0, 6) as member}
            <div class="flex flex-1 min-w-28 items-center gap-2">
              {#if member.agent?.icon}
                <AgentFace
                  agent={{ id: member.agent.id, name: member.name, icon: member.agent.icon }}
                  size={32}
                />
              {:else if member.spec}
                <WorkerIdentity spec={{ ...member.spec, mode: member.mode }} iconOnly size={32} />
              {/if}
              <div class="min-w-0">
                <strong class="block">{member.name}</strong>
                <span class="text-caption text-content-secondary">
                  {stepCaption(member.mode, member.role)}
                </span>
              </div>
            </div>
          {/each}
          {#if roster.length > 6}<span>+{roster.length - 6} more</span>{/if}
        </div>{/if}
      <p class="text-caption text-content-secondary">
        Share {draft && linking ? 'the selected file and ' : ''}{team ? 'briefs' : 'the brief'} with {providers}.
        {#if isolated}
          {#if batch.tasks[0].sharedBranch}
            Continue on {batch.tasks[0].sharedBranch}, including local changes.
          {:else if base}
            {linking ? 'Link this chat and start' : 'Start'} from {base}, without uncommitted
            changes.
          {:else if linking}
            Link the new project to this chat.
          {:else}
            Use a separate working copy.
          {/if}
          {#if autoSave}Auto-save edits in the copy.{:else if autoEdits}Auto saves ordinary edits in
            its copy.{/if}
          {#if commands && platform.projectCommands}
            {allChecks
              ? 'All supported sandboxed checks'
              : 'Checks starting with ' + prefixes.join(', ')} allowed.
          {/if}
          {#if autoCommands}
            {previewOption && allowPreviews
              ? 'Auto can run offline commands and temporary localhost previews with read-only files.'
              : 'Auto can also run offline commands with read-only files.'}
          {/if}
          {#if preview}Review the local server before it starts.{/if}
        {:else if developer}Agents can edit and run commands in the shared folder.{/if}
        {#if roster.some((m) => m.gate === 'pause')}Pauses for review at selected steps.{/if}
      </p>
    {/if}
    <AutoModes
      steps={roster}
      reason={batch.resultsOnly
        ? 'Read-only plan. Auto needs a working copy.'
        : !developer
          ? 'Enable Developer Mode for this folder to use Auto.'
          : undefined}
    />
    {#if graph}
      {#each paths as stages, i}
        {#if stages[0]?.dependsOn}
          <section class="grid min-w-0 gap-2">
            <div class="flex items-center gap-2">
              {#if batch.tasks.length > 1}
                <input
                  type="checkbox"
                  class="accent-(--color-accent) size-4"
                  aria-label={'Start ' + batch.tasks[i].title}
                  checked={selected.includes(i)}
                  onchange={(e) => selectTask(i, e.currentTarget.checked)}
                />
              {/if}
              <h4 class="font-semibold text-content-primary flex-1">
                {batch.tasks.length > 1 ? batch.tasks[i].title : 'Team plan'}
              </h4>
              <Button
                variant="secondary"
                size="sm"
                onclick={() =>
                  (editor = {
                    index: i,
                    step: Math.max(
                      0,
                      stages.findIndex((s) => s.forEach)
                    )
                  })}
              >
                <Icon name="pencil" size={14} />Edit plan
              </Button>
            </div>
            <ol
              class="rounded-12 border border-border-subtle bg-surface-page overflow-hidden divide-y divide-border-subtle"
            >
              {#each stages as s, j}
                {@const agent = batch.specialists?.find((a) => a.id === s.agentId)}
                {@const from = stages.find((t) => t.id === s.workspace.fromStageId)}
                <li>
                  <button
                    type="button"
                    class="w-full flex gap-2.5 items-center text-start px-3 py-2.5 hover:bg-surface-inset focus-visible:bg-surface-inset"
                    onclick={() => (editor = { index: i, step: j })}
                  >
                    <span
                      class="w-7 shrink-0 text-center text-accent-label font-semibold tabular-nums"
                    >
                      {stepNumber(stages, j)}
                    </span>
                    {#if agent?.icon}<AgentFace
                        agent={{ id: agent.id, name: agent.label, icon: agent.icon }}
                        size={30}
                      />{:else if agent?.spec}<WorkerIdentity spec={agent.spec} iconOnly />{/if}
                    <span class="min-w-0 flex-1 grid gap-0.5">
                      <span class="flex flex-wrap items-baseline gap-x-2">
                        <strong class="text-content-primary">{s.name}</strong>
                        <span class="text-caption text-content-secondary">
                          {agent?.label.split(' · ')[0]} · {modes.find(
                            (m) => m.value === chains[i][j].mode
                          )?.label}
                        </span>
                      </span>
                      <span class="text-caption text-content-secondary">
                        {[
                          pathLabel(stages, s),
                          batch.resultsOnly
                            ? 'Read-only chat'
                            : from
                              ? 'Files from ' + from.name
                              : !s.integrate && !s.forEach
                                ? 'New worktree'
                                : '',
                          s.gate === 'pause' ? 'Pause for me' : ''
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      {#if pathOptions(s)}<span
                          class="flex gap-1.5 items-center text-accent-label text-caption"
                        >
                          <Icon
                            name={s.forEach ? 'layers' : s.integrate ? 'branch' : 'undo'}
                            size={14}
                            class="shrink-0"
                          />{pathOptions(s)}
                        </span>{/if}
                    </span>
                    <Icon name="chevron-right" size={15} class="shrink-0 text-content-muted" />
                  </button>
                </li>
              {/each}
            </ol>
          </section>
        {/if}
      {/each}
    {/if}
    {#if ordered}<AutonomyPicker bind:value={autonomy} />{/if}
    <details>
      <summary class="cursor-pointer font-medium text-accent-label">
        {#if graph}Access and files{:else}Review {team ? 'briefs' : 'brief'}, access and files{/if}
      </summary>
      <div class="mt-3 grid min-w-0 gap-3">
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
        {#if batch.tasks.some((t) => !t.chain?.[0]?.path)}<div
            class="grid max-h-[min(48vh,30rem)] overflow-y-auto rounded-8 border border-border-control bg-surface-card divide-y divide-border-control"
          >
            {#each batch.tasks as task, i (i)}
              {@const chosen = batch.specialists?.find((a) => a.id === specialists[i])}
              {@const target = profiles.find((a) => a.id === overrides[i]) ?? chosen}
              {@const targetSpec = target ? target.spec : batch.providerSpec}
              {@const workspace = task.sharedBranch
                ? 'Shared worktree'
                : worktrees || (developer && batch.developer === 'isolated')
                  ? 'New worktree'
                  : developer
                    ? 'Project folder'
                    : 'Chat only'}
              {#if !task.chain?.[0]?.path}<div class="flex items-start gap-3 px-3 py-3">
                  <input
                    type="checkbox"
                    class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
                    aria-label={'Start ' + task.title}
                    checked={selected.includes(i)}
                    onchange={(e) => selectTask(i, e.currentTarget.checked)}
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
                      {#if task.chain && !batch.resultsOnly && chains[i].some( (step) => batch.specialists?.some((a) => a.id === step.agentId && (a.spec || a.icon)) )}
                        <span class="mt-2 grid gap-2">
                          {#each chains[i] as step, index}
                            {@const who = batch.specialists?.find((a) => a.id === step.agentId)}
                            <span class="flex gap-2 items-center">
                              <span class="text-content-secondary text-caption tabular-nums">
                                {stepNumber(paths[i], index)}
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
                                  {who?.label ?? step.role} · {modes.find(
                                    (m) => m.value === step.mode
                                  )?.label} · {step.workspace === 'shared_worktree'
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
                      {:else if !task.chain && targetSpec}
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
                            spec={{ ...targetSpec, mode: stageModes[i] }}
                            {workspace}
                          />
                          {#if gates[i] === 'pause'}<span
                              class="text-caption text-content-secondary"
                            >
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
                          ? 'Review results before continuing.'
                          : 'Continue after success.'}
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
                            ...batch.specialists
                              .filter((a) => !a.specialty)
                              .map((a) => ({ value: a.id, label: a.label }))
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
                              (m) =>
                                (developer && !target.managedOnly) ||
                                m.value === 'ask' ||
                                m.value === 'plan'
                            )}
                            bind:value={stageModes[i]}
                          />
                        {/if}
                        <p class="mt-1 whitespace-pre-wrap text-content-secondary">
                          {batch.specialists.find((a) => a.id === specialists[i])?.instructions ??
                            ''}
                        </p>
                      {/if}
                    {/if}
                  </details>
                </div>{/if}
            {/each}
          </div>{/if}
        {#if graph || needsCombine || packageOption}
          <section class="grid gap-3 rounded-12 border border-border-control p-3">
            <TeamAccess {graph} {needsCombine} {busy} bind:coordinate bind:combine />
            {#if packageOption}
              <label class="flex items-start gap-2 text-small">
                <input
                  type="checkbox"
                  class="mt-0.5 size-4 shrink-0 accent-(--color-accent)"
                  bind:checked={starterPackage}
                />
                <span>
                  Allow Auto to create and combine a private <code>package.json</code> once.
                  <span class="block text-caption text-content-secondary">
                    No dependencies. Only <code>test</code> with <code>node --test</code> and
                    optional
                    <code>dev</code>
                    with <code>node scripts/dev.mjs</code>.
                  </span>
                </span>
              </label>
            {/if}
          </section>
        {/if}
        {#if batch.resultsOnly}
          <p>Read-only chats share briefs and results. No files or commands.</p>
        {:else if graph}
          <p class="text-content-secondary">Each step gets the brief and all selected results.</p>
        {:else if ordered}
          <p class="text-content-secondary">
            Separate copies per run. Steps receive the brief and previous result.
          </p>
        {:else}
          <details class="text-content-secondary">
            <summary class="cursor-pointer">First message for each chat</summary>
            <p class="mt-1">{HANDOFF_REQUEST}</p>
          </details>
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
                limitAuto = false;
                limitEdits = false;
                worktrees = !developer && !!batch.requiresCopy && !!batch.base;
                autoSave = false;
                for (const steps of chains)
                  for (const step of steps) step.mode = preferred(step.agentId, step.role);
                stageModes = specialists.map((id, i) => preferred(overrides[i] || id));
              }}
            />
            <span>
              Use folder Developer Mode.
              {batch.tasks[0].sharedBranch
                ? 'The agent can edit the selected worktree.'
                : batch.developer === 'isolated'
                  ? 'Edit and run commands in separate copies.'
                  : 'Shared edits and commands may overlap.'}
              {#if developer && isolated && (requested || commands || autoSave)}
                Limits apply to Auto. Plan stays read-only.
              {:else if developer && selected.some((i) => chains[i].some((s) => s.mode === 'auto') || stageModes[i] === 'auto')}
                Auto can edit without asking.
              {/if}
            </span>
          </label>
        {/if}
        {#if batch.base && !developer && !ordered && !batch.requiresCopy}
          <label class="flex items-start gap-2">
            <input
              class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
              type="checkbox"
              bind:checked={worktrees}
              onchange={() => {
                autoSave = false;
              }}
            />
            <span>
              New isolated worktree · {batch.base}
              <span class="block text-content-secondary">
                Start on a new branch without local edits.
              </span>
            </span>
          </label>
        {/if}
        {#if (isolated || requested) && !previewOnly}
          <section class="grid gap-3 border border-border-control rounded-12 p-3">
            <div>
              <h3 class="font-semibold">Working copy permissions</h3>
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
              <span>Auto-save edits</span>
              <Toggle
                label="Auto-save edits"
                disabled={!isolated}
                checked={isolated && autoSave}
                onchange={(value) => {
                  autoSave = value;
                  limitEdits = !value;
                }}
              />
            </div>
            {#if scopedAuto && !autoSave}
              <label class="flex items-start gap-2">
                <input
                  type="checkbox"
                  class="mt-0.5 size-4 shrink-0 accent-(--color-accent)"
                  bind:checked={limitEdits}
                />
                Review Auto edits too
              </label>
            {/if}
            {#if platform.projectCommands}
              {#if scopedAuto}
                <label class="flex items-start gap-2">
                  <input
                    type="checkbox"
                    class="mt-0.5 size-4 shrink-0 accent-(--color-accent)"
                    bind:checked={limitAuto}
                  />
                  Limit Auto to these checks
                </label>
              {/if}
              <div class="flex items-center justify-between gap-3">
                <span>
                  {platform.os === 'darwin'
                    ? 'Run sandboxed checks'
                    : 'Run checks offline in temporary copies'}
                </span>
                <Toggle
                  label="Run sandboxed checks"
                  disabled={!isolated}
                  checked={isolated && commands}
                  onchange={(value) => {
                    limitAuto = true;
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
                            limitAuto = true;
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
                    <Toggle
                      label="Allow all supported sandboxed checks"
                      checked={allChecks}
                      onchange={(value) => {
                        limitAuto = true;
                        allChecks = value;
                      }}
                    />
                  </div>
                </div>
              {/if}
              {#if previewOption}
                <label class="flex items-start gap-2 text-small">
                  <input
                    type="checkbox"
                    class="mt-0.5 size-4 shrink-0 accent-(--color-accent)"
                    disabled={busy}
                    bind:checked={allowPreviews}
                  />
                  <span>
                    Allow Auto to preview this project
                    <span class="block text-caption text-content-secondary">
                      Localhost only, with read-only files. No installs or private variables. Stops
                      when the step ends.
                    </span>
                  </span>
                </label>
              {/if}
              <p class="text-content-secondary">
                Only in these copies. Commits, pushes, deletes, secrets and external tools still
                need approval.
              </p>
            {:else}
              <p class="text-content-secondary">Edits only. Commands and tests are unavailable.</p>
            {/if}
          </section>
        {/if}
      </div>
    </details>
    {#if batch.requiresCopy && !developer && !isolated}
      <p role="alert">
        Review Developer Mode for this folder or choose a Git project to build in a copy.
      </p>
    {/if}
    {#if issue}<p role="alert">{issue}</p>{/if}
    {#if previewBlocked}<p role="alert">
        Choose Approve for me or Auto to run a managed server in this copy.
      </p>{/if}
    {#if needsCombine && !combine}<p role="alert">
        Enable Combine edits in Access and files, or remove the integration step in Edit plan.
      </p>{/if}
    {#if invalid}<p role="alert">
        Review the briefs and goals. Fill in blank fields and shorten long briefs.
      </p>{/if}
    {#if problem}<p role="alert" class="rounded-8 bg-surface-inset px-3 py-2">{problem}</p>{/if}
    <div class="action-footer justify-between border-t border-border-subtle pt-3">
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => void reply(false)}>
        {durable ? 'Dismiss' : 'Not now'}
      </Button>
      <Button
        size="sm"
        {busy}
        disabled={!selected.length ||
          !!issue ||
          previewBlocked ||
          (needsCombine && !combine) ||
          (batch.requiresCopy && !developer && !isolated) ||
          invalid ||
          (linking && (selection ? !chosen : checkingDrafts || !projectSlug(proposedName)))}
        onclick={() => void reply(true)}
      >
        {preview
          ? 'Request preview'
          : team
            ? graph
              ? 'Run team'
              : 'Start team'
            : isolated && base && !batch.tasks[0].sharedBranch
              ? 'Start in a copy'
              : isolated || developer
                ? 'Start building'
                : 'Start chat'}
        <span aria-hidden="true">→</span>
      </Button>
    </div>
  </fieldset>
</ActionCard>
{#if editor}
  {@const index = editor.index}
  <PlanEditor
    {batch}
    {developer}
    title={batch.tasks[index].title}
    initial={chains[index]}
    initialBrief={briefs[index]}
    start={editor.step}
    close={() => (editor = undefined)}
    apply={(steps, brief) => {
      chains[index] = steps;
      briefs[index] = brief;
      editor = undefined;
    }}
  />
{/if}
{#if choosing}<ProjectPicker codeOnly {choose} close={() => (choosing = false)} />{/if}
