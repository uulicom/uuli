<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import { agentInstructions } from './agent-personality.ts';
  import { AI_NAME } from './progress.ts';
  import { pathLabel, stepNumber, pathOptions } from './workflow-paths.ts';
  import WorkflowDialog from './WorkflowDialog.svelte';
  import { goto } from '$app/navigation';
  import { agentsLink, missingAgents } from './team.ts';
  import { folders } from './folders.svelte.ts';
  import AgentFace from './AgentFace.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { reviewedMode } from './workflow-ui.ts';
  import { modes, supportsAuto } from './models.ts';
  import TeamAccess from './TeamAccess.svelte';
  import AutoModes from './AutoModes.svelte';
  import { tick, untrack } from 'svelte';
  import { kept } from '#lib/keepers/store.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { get, send } from '#lib/api.ts';
  import type { AgentDefinition, WorkflowDefinition, SpecialistTarget } from '@uuli/contract';
  import type { ChatProfile } from './models.ts';
  let {
    folder,
    library,
    close,
    started,
    initial,
    edit
  }: {
    folder: string;
    initial?: string;
    edit: (flow: WorkflowDefinition) => void;
    close: () => void;
    started: () => void;
    library: {
      agents: AgentDefinition[];
      profiles: ChatProfile[];
      workflows: WorkflowDefinition[];
      project?: string;
      canElevate?: boolean;
      notes?: Record<string, string>;
      defaultWorkflowId?: string;
    };
  } = $props();
  let workflowId = $state(
    untrack(() => initial || library.defaultWorkflowId || library.workflows[0]?.id)
  );
  const flow = $derived(library.workflows.find((w) => w.id === workflowId));
  let text = $state('');
  let multiple = $state(false);
  let attach = $state<HTMLInputElement>();
  let reading = $state(false);
  async function insert(file?: File) {
    if (!file) return;
    problem = '';
    reading = true;
    try {
      if (file.size > 12000 || !/[.](md|txt)$/i.test(file.name)) throw new Error();
      const body = await file.text();
      const next = [text, body].filter(Boolean).join('\n\n');
      if (!body.trim() || next.length > 3000 || body.includes('\0')) throw new Error();
      text = next;
      resetItems();
    } catch {
      problem = 'Use a text or Markdown file that fits in the 3,000-character task.';
    } finally {
      reading = false;
    }
  }
  let starts = $state<number[]>([]);
  let branch = $state('');
  let overrides = $state<string[]>([]);
  let bases = $state<string[]>([]);
  let loadBranches = $state(false);
  let branches = $state<{ ref: string; sha: string }[]>([]);
  let busy = $state(false);
  let problem = $state('');
  let reviewed = $state(false);
  import AutonomyPicker from './AutonomyPicker.svelte';
  import { defaultPolicy } from './autonomy.ts';
  let autonomy = $state(defaultPolicy());
  let coordinate = $state(true);
  let combine = $state(true);
  let reviewing = $state(false);
  let heading = $state<HTMLHeadingElement>();
  async function step(review: boolean) {
    reviewed = false;
    if (review) frozen = drafts;
    else if (JSON.stringify(drafts) !== JSON.stringify(frozen)) resetItems();
    reviewing = review;
    patches = {};
    problem = '';
    await tick();
    heading?.focus({ preventScroll: true });
    heading?.closest('section')?.scrollIntoView({ block: 'start' });
  }
  type Stage = WorkflowDefinition['stages'][number];
  type Patch = Partial<Pick<Stage, 'gate' | 'interaction'> & { mode: SpecialistTarget['mode'] }>;
  let patches = $state<Record<number, Patch>>({});
  const assignments = $derived(
    (flow?.stages ?? []).map((s, i) => {
      const active = items.filter((item) => item.start <= i);
      const includeDefault =
        !active.length || active.some((item) => item.start < i || !item.agentId);
      const targets = s.targetOverride
        ? [{ name: 'Custom', target: s.targetOverride as SpecialistTarget }]
        : library.agents.filter(
            (a) =>
              (includeDefault && (s.agentIds ?? [s.agentId]).includes(a.id)) ||
              items.some((item) => item.start === i && item.agentId === a.id)
          );
      const native = targets.length > 0 && targets.every((a) => supportsAuto(a.target.cli));
      const elevated = native && !!library.canElevate;
      return {
        targets,
        native,
        skipped: !active.length,
        elevated,
        mode: reviewedMode(
          targets.map((a) => a.target.mode),
          elevated
        )
      };
    })
  );
  const controls = $derived(
    (flow?.stages ?? []).map((s, i) => ({
      id: s.id,
      gate: s.gate,
      interaction: s.interaction,
      mode: s.integrate && assignments[i].mode === 'plan' ? ('ask' as const) : assignments[i].mode,
      ...patches[i]
    }))
  );
  function adjust(index: number, patch: Patch) {
    patches[index] = { ...patches[index], ...patch };
    reviewed = false;
  }
  const titles = $derived(
    !multiple
      ? text.trim()
        ? [text.trim()]
        : []
      : text
          .split(/\r?\n/)
          .map((s) => s.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim())
          .filter(Boolean)
  );
  let chosen = $state<string[]>([]);
  type Source = 'linear' | 'issues' | 'pulls';
  type Ticket = { title: string; selection: { kind: Source; proof: string; sha?: string } };
  let tickets = $state<Partial<Record<Source, Ticket[]>>>({});
  let picked = $state<string[]>([]);
  let loading = $state<Source>();
  const sources = $derived<{ kind: Source; label: string }[]>([
    { kind: 'linear', label: 'Read Linear issues with Codex' },
    { kind: 'issues', label: 'Read GitHub issues' },
    ...(flow?.slug === 'pr-review'
      ? [{ kind: 'pulls' as const, label: 'Read GitHub pull requests' }]
      : [])
  ]);
  function resetItems() {
    starts = [];
    overrides = [];
    bases = [];
    reviewed = false;
  }
  async function readTickets(kind: Source) {
    if (loading || busy) return;
    problem = '';
    loading = kind;
    const project = library.project,
      original = folder;
    try {
      const result = await send<{ tickets: Ticket[] }>('/api/agents', 'POST', {
        action: 'tickets',
        kind,
        folder,
        project
      });
      if (original !== folder || project !== library.project) return;
      tickets[kind] = result.tickets;
      resetItems();
    } catch {
      problem =
        kind === 'linear'
          ? 'Check the primary Codex profile’s Linear connection, connected tools and folder access.'
          : 'Check the project’s GitHub origin, folder login and read access.';
    } finally {
      loading = undefined;
    }
  }
  const selected = $derived(
    sources.flatMap((s) => tickets[s.kind] ?? []).filter((t) => picked.includes(t.selection.proof))
  );
  const drafts = $derived([
    ...titles.map((title) => ({ title, selection: undefined })),
    ...kept.open
      .filter((k) => chosen.includes(k.id))
      .map((k) => ({ title: k.title, task: k.id, selection: undefined })),
    ...selected
  ]);
  let frozen = $state<typeof drafts>([]);
  const items = $derived(
    (reviewing ? frozen : drafts).map((item, i) => ({
      ...item,
      start: starts[i] ?? 0,
      agentId: overrides[i] || undefined,
      base: bases[i] || undefined
    }))
  );
  const ids = $derived(
    new Set([
      ...(flow?.stages.filter((s) => !s.targetOverride).flatMap((s) => s.agentIds ?? [s.agentId]) ??
        []),
      ...overrides.filter(Boolean)
    ])
  );
  const inline = $derived(
    flow?.stages.flatMap((s) =>
      s.targetOverride
        ? [{ id: s.agentId ?? 'inline-' + s.id, target: s.targetOverride as SpecialistTarget }]
        : []
    ) ?? []
  );
  const agents = $derived(library.agents.filter((a) => ids.has(a.id)));
  const recipients = $derived([
    ...new Set([...agents, ...inline].map((a) => AI_NAME[a.target.cli]))
  ]);
  const needsBranch = $derived(
    flow?.slug === 'pr-review' ||
      flow?.stages.some((s) => s.workspace.mode === 'attach_pr_or_branch')
  );
  const limited = $derived(
    [...agents, ...inline]
      .map((a) => library.profiles.find((p) => p.id === a.target.profileId)?.textLimit)
      .find(Boolean)
  );
  const blocked = $derived(
    !flow
      ? 'Choose a workflow.'
      : reviewing && !combine && flow.stages.some((s) => s.integrate)
        ? 'Enable Combine edits in Access and files, or edit this workflow.'
        : reviewing && flow.stages.some((s, i) => s.integrate && controls[i]?.mode === 'plan')
          ? 'Choose an editing mode to combine worktrees.'
          : flow.stages.some((s) => missingAgents(s, library.agents).length)
            ? 'This workflow needs an agent. Assign one in Workflows first.'
            : items.some((item) => item.title.length > 3000)
              ? 'Shorten each task to 3,000 characters or fewer.'
              : items.length > 16
                ? 'Choose up to 16 tasks.'
                : needsBranch && !branch && items.some((item) => !item.selection?.sha)
                  ? 'Choose a local branch for tasks without a PR.'
                  : agents.length !== ids.size ||
                      [...agents, ...inline].some(
                        (a) =>
                          !library.profiles.some(
                            (p) => p.id === a.target.profileId && p.cli === a.target.cli
                          )
                      )
                    ? 'Check the workflow’s agents and provider profiles.'
                    : ''
  );
  $effect(() => {
    if (needsBranch || loadBranches)
      void get<{ branches: typeof branches }>(
        '/api/agents?library&branches&folder=' + encodeURIComponent(folder)
      )
        .then((r) => (branches = r.branches))
        .catch(() => (problem = 'Couldn’t read local branches.'));
  });
  async function launch() {
    if (busy || !reviewed || blocked || limited || !reviewing || !items.length) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'launch',
        workflowId,
        revision: (flow as (WorkflowDefinition & { revision?: string }) | undefined)?.revision,
        folder,
        items,
        controls,
        autonomy,
        ...(flow?.stages[0]?.dependsOn && { coordinate }),
        combine: combine && flow?.stages.some((s) => s.integrate),
        project: library.project,
        branch: needsBranch ? branch : undefined,
        agents: [...agents, ...inline].map((a) => ({ id: a.id, profile: a.target.profileId }))
      });
      void refreshRuns();
      started();
    } catch {
      problem = 'Check Activity before trying again. The workflow or its access may have changed.';
    } finally {
      busy = false;
    }
  }
</script>

<WorkflowDialog title={reviewing ? 'Review workflow' : 'Start a workflow'} {close} locked={busy}>
  <section class="grid min-w-0 gap-4 wrap-anywhere px-6 py-4" aria-label="Start workflow">
    <h2 bind:this={heading} tabindex="-1" class="sr-only">
      {reviewing ? 'Review ' + flow?.name : 'Choose a workflow and task'}
    </h2>
    <fieldset disabled={busy} class="min-w-0 grid grid-cols-1 gap-3">
      {#if !reviewing}
        <div class="flex min-w-0 items-center gap-2">
          <Icon name="flow" class="shrink-0 text-content-secondary" />
          <Dropdown
            class="shrink"
            label="Workflow"
            value={workflowId}
            onchange={(v) => {
              workflowId = v;
              patches = {};
              picked = [];
              branch = '';
              starts = [];
              overrides = [];
              bases = [];
              reviewed = false;
            }}
            options={library.workflows.map((w) => ({
              value: w.id,
              label: w.name
            }))}
          />
          {#if flow && !drafts.length}
            <Button
              class="ms-auto shrink-0 text-accent-label"
              variant="quiet"
              size="sm"
              onclick={() => {
                if (flow) edit(flow);
              }}
            >
              {(flow.folderId ?? '') === folder ? 'Edit steps' : 'Edit a copy'}
            </Button>
          {/if}
        </div>
        {#if needsBranch}
          <Dropdown
            label="Local branch"
            value={branch}
            onchange={(v) => {
              branch = v;
              reviewed = false;
            }}
            options={[
              { value: '', label: 'Local branch for briefs without a PR' },
              ...branches.map((b) => ({
                value: b.ref + '@' + b.sha,
                label: b.ref + ' · ' + b.sha.slice(0, 8)
              }))
            ]}
          />
        {/if}

        <label class="mt-1 grid gap-2">
          <span class="font-semibold">
            {multiple ? 'What tasks do you want done?' : 'What do you want done?'}
          </span>
          {#if multiple}<span class="text-small text-content-secondary">
              One task per line. Each gets its own workflow run.
            </span>{/if}
          <textarea
            class="field resize-y p-3 w-full min-w-0"
            rows="4"
            placeholder={multiple
              ? 'One task per line'
              : 'Describe the task and how you’ll know it’s done.'}
            bind:value={text}
            disabled={reading}
            oninput={resetItems}></textarea>
        </label>
        <div class="flex flex-wrap items-center justify-between gap-2">
          {#if !multiple}
            <input
              class="hidden"
              aria-label="Attach text file"
              bind:this={attach}
              type="file"
              accept=".txt,.md"
              onchange={(e) => {
                void insert(e.currentTarget.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
            <Button
              variant="quiet"
              size="sm"
              busy={reading}
              title="Insert text from a .txt or .md file into this task"
              onclick={() => attach?.click()}
            >
              <Icon name="file" size={15} />Attach text file
            </Button>
          {/if}
          <Button
            variant="quiet"
            size="sm"
            class="ms-auto text-accent-label"
            disabled={reading}
            aria-expanded={multiple}
            onclick={() => {
              multiple = !multiple;
              resetItems();
            }}
          >
            {#if !multiple}<Icon name="plus" size={15} />{/if}{multiple
              ? 'One task'
              : 'Add more tasks'}
          </Button>
        </div>
        {#if multiple || selected.length || chosen.length}
          <details>
            <summary class="cursor-pointer text-accent-label">
              Choose from Linear or GitHub{flow?.slug === 'pr-review'
                ? ' · issues and pull requests'
                : ' issues'}{selected.length ? ' · ' + selected.length + ' selected' : ''}
            </summary>
            <div class="grid gap-2 py-2">
              <p class="text-small">
                Read recent issues from Linear or open items from this project’s GitHub origin.
                Select the briefs to share.
              </p>
              {#each sources as source (source.kind)}
                <Button
                  variant="quiet"
                  disabled={!!loading || busy}
                  busy={loading === source.kind}
                  onclick={() => readTickets(source.kind)}
                >
                  {source.label}
                </Button>
                {#if tickets[source.kind]}
                  <div class="grid gap-2 max-h-64 overflow-auto">
                    {#each tickets[source.kind] ?? [] as ticket (ticket.selection.proof)}
                      <label class="wrap-anywhere text-small">
                        <input
                          type="checkbox"
                          value={ticket.selection.proof}
                          bind:group={picked}
                          onchange={resetItems}
                        />
                        {ticket.title.split('\n')[0]}
                        {ticket.selection.sha?.slice(0, 10) ?? ''}
                      </label>
                    {:else}
                      <p class="text-small">No eligible items found.</p>
                    {/each}
                  </div>
                {/if}
              {/each}
            </div>
          </details>
          {#if kept.open.length}
            <details>
              <summary class="cursor-pointer text-accent-label">
                Choose from Tasks{chosen.length ? ' · ' + chosen.length + ' selected' : ''}
              </summary>
              <div class="grid gap-2 max-h-64 overflow-auto p-2">
                {#each kept.open as task (task.id)}
                  <label>
                    <input
                      type="checkbox"
                      value={task.id}
                      bind:group={chosen}
                      onchange={() => {
                        starts = [];
                        overrides = [];
                        bases = [];
                        reviewed = false;
                      }}
                    />
                    {task.title}
                  </label>
                {/each}
              </div>
            </details>
          {/if}
        {/if}
        <div class="flex flex-wrap items-center gap-2">
          <Icon name="folder" size={17} class="text-content-secondary" />
          <strong>Project</strong>
          {#if folders.list.length}
            <Dropdown
              label="Project folder"
              disabled={!!drafts.length || !!loading || reading}
              value={folder}
              options={folders.list.map((f) => ({ value: f.id, label: f.name }))}
              onchange={(id) => goto(agentsLink(id, 'workflows', workflowId))}
            />
          {/if}
          <span class="copyable text-small text-content-secondary">{library.project}</span>
        </div>
        <div class="grid gap-3 rounded-12 bg-surface-inset p-4">
          {#each flow?.stages ?? [] as s (s.id)}
            <div class="flex flex-wrap items-center gap-2 text-small">
              {#if s.targetOverride}<Icon name="people" /><strong>{s.targetOverride.cli}</strong>
              {:else}
                {#each library.agents.filter( (a) => (s.agentIds ?? [s.agentId]).includes(a.id) ) as agent (agent.id)}
                  <AgentFace {agent} size={31} /><strong>{agent.name}</strong>
                {/each}
              {/if}
              <span class="text-content-secondary">{s.name}</span>
              {#if flow && s.dependsOn}<span class="text-accent-label">
                  {pathLabel(flow.stages, s)}
                </span>{/if}
              {#if s.gate === 'pause' || s.interaction === 'collaborate'}
                <span
                  class="ms-auto inline-flex items-center gap-1 rounded-full bg-accent-surface px-2 py-1 text-caption text-accent-label"
                >
                  <Icon name="pause" size={14} />Wait for me
                </span>
              {/if}
            </div>
          {/each}
        </div>
      {:else}
        <h3 class="font-display text-heading font-semibold">{flow?.name}</h3>
        <p class="copyable text-small text-content-secondary">{library.project}</p>
        <p class="text-small">
          {items.length}
          {items.length === 1 ? 'task' : 'tasks'}{branch ? ' · ' + branch : ''}
        </p>
        {#each items as item, i}
          {@const first = flow?.stages[item.start]}
          <details
            class="border-b border-border-subtle pb-2"
            ontoggle={(e) => {
              if (e.currentTarget.open) loadBranches = true;
            }}
          >
            <summary class="cursor-pointer">
              {item.title.split('\n')[0].slice(0, 90)}{item.title.length > 90 ? '…' : ''}
              <span class="block text-small text-content-secondary">
                Start at {first?.name}
                {item.agentId
                  ? ' · ' + library.agents.find((a) => a.id === item.agentId)?.name
                  : ''}
                {item.base ?? ''}
              </span>
            </summary>
            <div class="grid gap-2 py-2">
              <span class="wrap-anywhere whitespace-pre-wrap min-w-0">{item.title}</span>
              {#if item.selection?.sha}
                <p class="text-small wrap-anywhere">
                  Fetch this trusted GitHub PR into a clean isolated worktree at {item.selection
                    .sha}. No publishing.
                </p>
              {/if}
              <Dropdown
                disabled={!!flow?.stages[0]?.dependsOn}
                label={'Starting step for ' + item.title}
                value={item.start}
                onchange={(e) => {
                  starts[i] = Number(e);
                  patches = {};
                  overrides[i] = '';
                  bases[i] = '';
                  reviewed = false;
                }}
                options={(flow?.stages ?? []).map((s, j) => ({
                  value: j,
                  label: 'Start at ' + s.name
                }))}
              />

              <div class="flex flex-wrap gap-2 py-2">
                {#if first && !first.agentIds && !first.targetOverride}
                  <Dropdown
                    label={'First agent for ' + item.title}
                    value={item.agentId ?? ''}
                    onchange={(e) => {
                      overrides[i] = e;
                      patches = {};
                      reviewed = false;
                    }}
                    options={[
                      { value: '', label: 'Workflow agent' },
                      ...library.agents.map((a) => ({
                        value: a.id,
                        label: a.name + ' · ' + a.target.cli
                      }))
                    ]}
                  />
                {/if}
                {#if !item.selection?.sha}
                  <Dropdown
                    label={'Worktree for ' + item.title}
                    value={item.base ?? ''}
                    onchange={(e) => {
                      bases[i] = e;
                      reviewed = false;
                    }}
                    options={[
                      {
                        value: '',
                        label:
                          first?.workspace.mode === 'attach_pr_or_branch'
                            ? 'Workflow branch'
                            : 'New isolated worktree'
                      },
                      ...branches.map((b) => ({
                        value: b.ref + '@' + b.sha,
                        label: b.ref + ' · ' + b.sha.slice(0, 8)
                      }))
                    ]}
                  />
                {/if}
              </div>
            </div>
          </details>
          {#if item.selection?.sha}<p class="text-small">
              Fetch PR head {item.selection.sha.slice(0, 10)} into an isolated worktree.
            </p>{/if}
        {/each}
        {#if flow?.stages[0]?.dependsOn || flow?.stages.some((s) => s.integrate)}
          <details class="text-small">
            <summary class="cursor-pointer font-medium text-accent-label">Access and files</summary>
            <div class="grid gap-3 mt-3">
              <TeamAccess
                graph={!!flow?.stages[0]?.dependsOn}
                needsCombine={!!flow?.stages.some((s) => s.integrate)}
                {busy}
                bind:coordinate
                bind:combine
              />
            </div>
          </details>
        {/if}
        <AutonomyPicker bind:value={autonomy} />
        <h3 class="font-semibold">Steps and permissions</h3>
        <AutoModes
          steps={controls.flatMap((step, i) =>
            assignments[i].skipped
              ? []
              : [
                  {
                    key: JSON.stringify([step.id, assignments[i].targets.map((a) => a.target)]),
                    mode: step.mode,
                    eligible: assignments[i].elevated,
                    set: (mode) => adjust(i, { mode })
                  }
                ]
          )}
        />
        <p class="text-small text-content-secondary">
          Open a step to change its mode or when it pauses. Check each agent’s mode before starting.{!platform.projectCommands
            ? ' Workflows here support Plan and Ask me. Shell commands and test runs are unavailable.'
            : !library.canElevate
              ? ' Higher modes need Developer Mode for this isolated folder.'
              : ''}
        </p>
        {#each flow?.stages ?? [] as s, i (s.id)}
          {@const assignment = assignments[i]}
          <details class="border-b border-border-subtle pb-2">
            <summary class="cursor-pointer">
              {stepNumber(flow?.stages ?? [], i)}. {s.name}{assignment.skipped ? ' (skipped)' : ''} ·
              <strong>
                {assignment.targets.some((a) => supportsAuto(a.target.cli))
                  ? (modes.find((m) => m.value === controls[i].mode)?.label ?? '') +
                    (assignment.native ? '' : ' · other providers use their defaults')
                  : 'Provider defaults'}
              </strong>
              {#if flow && s.dependsOn}
                <span class="block text-small text-accent-label">
                  {pathLabel(flow.stages, s)} · {s.integrate
                    ? 'New integration worktree'
                    : s.workspace.fromStageId
                      ? 'Files from ' +
                        flow.stages.find((p) => p.id === s.workspace.fromStageId)?.name
                      : 'Separate worktree'}
                </span>
              {/if}
              <span class="block text-small text-content-secondary">
                {pathOptions(s)}
                {assignment.targets
                  .map((a) =>
                    [
                      a.name,
                      a.target.cli,
                      library.profiles.find((p) => p.id === a.target.profileId)?.label ??
                        'Unavailable',
                      a.target.model,
                      a.target.effort
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  )
                  .join(' + ')}
              </span><span class="text-small">
                {controls[i].interaction === 'collaborate' ? 'Align with me' : 'Run on its own'} · {controls[
                  i
                ].gate === 'auto'
                  ? 'Auto-advance'
                  : 'Pause for me'}
              </span>
            </summary>
            <div class="flex flex-wrap gap-2">
              <Dropdown
                label={'Gate for ' + s.name}
                value={controls[i].gate}
                options={[
                  { value: 'pause', label: 'Pause for me' },
                  { value: 'auto', label: 'Auto-advance' }
                ] as const}
                onchange={(gate) => adjust(i, { gate })}
              />
              <Dropdown
                label={'Interaction for ' + s.name}
                value={controls[i].interaction}
                options={[
                  {
                    value: 'collaborate',
                    label: 'Collaborate until aligned',
                    disabled: !!s.dependsOn || (s.agentIds?.length ?? 0) > 1
                  },
                  { value: 'autonomous', label: 'Run autonomously' }
                ] as const}
                onchange={(interaction) => adjust(i, { interaction })}
              />
              {#if assignment.targets.some((a) => supportsAuto(a.target.cli))}<Dropdown
                  label={'Mode for ' + s.name}
                  value={controls[i].mode}
                  options={modes.filter(
                    (m) => assignment.elevated || m.value === 'plan' || m.value === 'ask'
                  )}
                  onchange={(mode) => adjust(i, { mode })}
                />{/if}
            </div>
            <p class="copyable whitespace-pre-wrap">{s.goal} {s.briefTemplate}</p>
          </details>
        {/each}
        <details>
          <summary class="cursor-pointer text-small">Agent instructions and profiles</summary>
          {#each inline as a}
            <p class="text-small">
              {a.target.cli} · {library.profiles.find((p) => p.id === a.target.profileId)?.label ??
                'Unavailable'} · {a.target.model || 'Default model'}
            </p>
          {/each}
          {#each agents as a (a.id)}
            <details class="text-small">
              <summary class="cursor-pointer">
                {a.name} · {a.target.cli} · {library.profiles.find(
                  (p) => p.id === a.target.profileId
                )?.label ?? 'Unavailable'} · {a.target.model || 'Default model'}
              </summary>
              <p class="copyable whitespace-pre-wrap">
                {agentInstructions(a, library.notes?.[a.id])}
              </p>
            </details>
          {/each}
        </details>
      {/if}
    </fieldset>
  </section>
  {#snippet footer()}
    <div
      class="grid shrink-0 gap-3 border-t border-border-subtle bg-surface-card px-6 py-4 wrap-anywhere"
    >
      {#if reviewing}
        <label class="flex items-start gap-2 text-small">
          <input type="checkbox" class="mt-1 shrink-0" bind:checked={reviewed} disabled={busy} />
          <span>
            Share briefs and results with the listed profiles. Let the first agent compare reviews
            and check questions against approved specs. Use the modes and working copies shown
            above.
          </span>
        </label>
      {:else}
        <div class="flex items-start gap-2 text-small text-content-secondary">
          <Icon name="shield" size={16} class="mt-0.5 shrink-0" />
          <p>
            {new Intl.ListFormat('en').format(recipients)} will receive your task and the team’s work.
            Review permissions before starting.
          </p>
        </div>
      {/if}
      {#if problem || blocked}<p role="alert">{problem || blocked}</p>
      {:else if limited}<p role="status" class="text-small text-content-secondary">
          Running this workflow needs full text for every assigned profile.
          <a
            class="text-accent-label whitespace-nowrap underline underline-offset-2"
            href={'/settings#' + limited}
          >
            Review access
          </a>
        </p>{/if}
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" disabled={busy} onclick={close}>Cancel</Button>
        {#if reviewing}
          <Button variant="secondary" disabled={busy} onclick={() => step(false)}>Back</Button>
          <Button
            {busy}
            disabled={!reviewed || !!blocked || !!limited || !items.length}
            onclick={launch}
          >
            {items.length > 1 ? 'Start ' + items.length + ' runs' : 'Start workflow'}
            <Icon name="arrow-right" size={16} />
          </Button>
        {:else}
          <Button
            disabled={!!loading || reading || !!blocked || !!limited || !items.length}
            onclick={() => step(true)}
          >
            {items.length > 1 ? 'Review ' + items.length + ' tasks' : 'Review and start'}
            <Icon name="arrow-right" size={16} />
          </Button>
        {/if}
      </div>
    </div>
  {/snippet}
</WorkflowDialog>
