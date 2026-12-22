<script lang="ts">
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { reviewedMode } from './workflow-ui.ts';
  import { modes, supportsAuto } from './models.ts';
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
    initial
  }: {
    folder: string;
    initial?: string;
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
  let starts = $state<number[]>([]);
  let branch = $state('');
  let overrides = $state<string[]>([]);
  let bases = $state<string[]>([]);
  let loadBranches = $state(false);
  let branches = $state<{ ref: string; sha: string }[]>([]);
  let busy = $state(false);
  let problem = $state('');
  let reviewed = $state(false);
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
    heading?.focus();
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
      mode: assignments[i].mode,
      ...patches[i]
    }))
  );
  function adjust(index: number, patch: Patch) {
    patches[index] = { ...patches[index], ...patch };
    reviewed = false;
  }
  const titles = $derived(
    text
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
  const needsBranch = $derived(
    flow?.slug === 'pr-review' ||
      flow?.stages.some((s) => s.workspace.mode === 'attach_pr_or_branch')
  );
  const blocked = $derived(
    !flow
      ? 'Choose a workflow.'
      : items.some((item) => item.title.length > 3000)
        ? 'Shorten each ticket to 3,000 characters or fewer.'
        : items.length > 16
          ? 'Choose up to 16 tickets.'
          : needsBranch && !branch && items.some((item) => !item.selection?.sha)
            ? 'Choose a local branch for tickets without a PR.'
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
    if (busy || !reviewed || blocked || !reviewing || !items.length) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'launch',
        workflowId,
        revision: (flow as (WorkflowDefinition & { revision?: string }) | undefined)?.revision,
        folder,
        items,
        controls,
        project: library.project,
        branch: needsBranch ? branch : undefined,
        agents: [...agents, ...inline].map((a) => ({ id: a.id, profile: a.target.profileId }))
      });
      started();
    } catch {
      problem = 'Check the pipeline before trying again. Check folder access and AI profiles.';
    } finally {
      busy = false;
    }
  }
</script>

<section class="card p-4 grid gap-3 wrap-anywhere min-w-0" aria-label="Launch batch">
  <h2 bind:this={heading} tabindex="-1" class="font-display text-heading">
    {reviewing ? 'Review ' + flow?.name : 'Launch batch'}
  </h2>
  <fieldset disabled={busy} class="min-w-0 grid grid-cols-1 gap-3">
    <p class="copyable wrap-anywhere">{library.project}</p>
    {#if !reviewing}
      <Dropdown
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
        options={library.workflows.map((w) => ({ value: w.id, label: w.name + ' · /' + w.slug }))}
      />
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
      <textarea
        class="bg-surface-inset rounded-8 p-3 w-full min-w-0"
        rows="4"
        aria-label="Tickets"
        placeholder="One ticket or brief per line. Include the details you want each agent to see."
        bind:value={text}
        oninput={() => {
          starts = [];
          overrides = [];
          bases = [];
          reviewed = false;
        }}></textarea>
      <details>
        <summary class="cursor-pointer text-accent-label">
          Choose from Linear or GitHub{flow?.slug === 'pr-review'
            ? ' · issues and pull requests'
            : ' issues'}{selected.length ? ' · ' + selected.length + ' selected' : ''}
        </summary>
        <div class="grid gap-2 py-2">
          <p class="text-small">
            Read recent issues from Linear or open items from this project’s GitHub origin. Select
            the briefs to share.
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
    {:else}
      <p class="text-small">
        {items.length}
        {items.length === 1 ? 'ticket' : 'tickets'}{branch ? ' · ' + branch : ''}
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
              {item.agentId ? ' · ' + library.agents.find((a) => a.id === item.agentId)?.name : ''}
              {item.base ?? ''}
            </span>
          </summary>
          <div class="grid gap-2 py-2">
            <span class="wrap-anywhere whitespace-pre-wrap min-w-0">{item.title}</span>
            {#if item.selection?.sha}
              <p class="text-small wrap-anywhere">
                Fetch this trusted GitHub PR into a clean isolated worktree at {item.selection.sha}.
                No publishing.
              </p>
            {/if}
            <Dropdown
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
      <h3 class="font-semibold">Stages and permissions</h3>
      <p class="text-small text-content-secondary">
        Open a stage to change its mode or when it pauses. Auto always requires a new selection.{!library.canElevate
          ? ' Higher modes need Developer Mode for this isolated folder.'
          : ''}
      </p>
      {#each flow?.stages ?? [] as s, i (s.id)}
        {@const assignment = assignments[i]}
        <details class="border-b border-border-subtle pb-2">
          <summary class="cursor-pointer">
            {i + 1}. {s.name}{assignment.skipped ? ' (skipped)' : ''} ·
            <strong>
              {assignment.targets.some((a) => supportsAuto(a.target.cli))
                ? (modes.find((m) => m.value === controls[i].mode)?.label ?? '') +
                  (assignment.native ? '' : ' · other providers use their defaults')
                : 'Provider defaults'}
            </strong>
            <span class="block text-small text-content-secondary">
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
                  disabled: (s.agentIds?.length ?? 0) > 1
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
              {a.name} · {a.target.cli} · {library.profiles.find((p) => p.id === a.target.profileId)
                ?.label ?? 'Unavailable'} · {a.target.model || 'Default model'}
            </summary>
            <p class="copyable whitespace-pre-wrap">
              {a.instructions}
              {library.notes?.[a.id] ?? ''}
            </p>
          </details>
        {/each}
      </details>
      <label class="text-small">
        <input type="checkbox" bind:checked={reviewed} />
        Send these briefs and each step’s results to the listed profiles. Let the first agent compare
        parallel reviews and check questions against approved specs. Start isolated worktrees and let
        later steps share them. Use the modes above. Edits, Approve and Auto require an existing folder
        Developer Mode grant.
      </label>
    {/if}
  </fieldset>
  {#if problem || blocked}<p role="alert">{problem || blocked}</p>{/if}
  <div class="flex flex-wrap gap-2">
    {#if reviewing}
      <Button {busy} disabled={!reviewed || !!blocked || !items.length} onclick={launch}>
        Launch {items.length}
        {items.length === 1 ? 'run' : 'runs'}
      </Button>
      <Button variant="secondary" disabled={busy} onclick={() => step(false)}>
        Back to tickets
      </Button>
    {:else}
      <Button disabled={!!loading || !!blocked || !items.length} onclick={() => step(true)}>
        Review {items.length || ''}
        {items.length === 1 ? 'ticket' : 'tickets'}
      </Button>
    {/if}
    <Button variant="quiet" disabled={busy} onclick={close}>Cancel</Button>
  </div>
</section>
