<script lang="ts">
  import WorkflowPaths from './WorkflowPaths.svelte';
  import PathSettings from './PathSettings.svelte';
  import { pathLabel, pathProblem, stepNumber } from './workflow-paths.ts';
  import AgentFace from './AgentFace.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { missingAgents, roleLabel } from './team.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import type { WorkflowDraft } from './workflow-drafts.ts';
  import { untrack } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import type { AgentDefinition, StageDefinition, WorkflowDefinition } from '@uuli/contract';

  let {
    agents,
    updating = false,
    folder,
    template,
    draft,
    slot,
    destination,
    close,
    done
  }: {
    agents: AgentDefinition[];
    updating?: boolean;
    folder: string;
    template?: WorkflowDefinition;
    draft: WorkflowDraft;
    slot: string;
    destination: string;
    close: () => void;
    done: () => Promise<void>;
  } = $props();
  let name = $state(
    untrack(
      () =>
        draft.steps?.name ??
        (template ? (updating ? template.name : (template.name + ' copy').slice(0, 100)) : '')
    )
  );
  let softTokenAlert = $state<number | undefined>(
    untrack(() =>
      draft.steps ? draft.steps.softTokenAlert : (template?.softTokenAlert ?? undefined)
    )
  );
  let busy = $state(false);
  let problem = $state('');
  function blank(first = true): StageDefinition {
    return {
      id: crypto.randomUUID(),
      name: '',
      role: agents[0]?.role ?? 'custom',
      agentId: agents[0]?.id,
      interaction: 'autonomous',
      goal: '',
      parallelism: 'single',
      workspace: { mode: first ? 'new_worktree' : 'shared_worktree' },
      gate: 'pause',
      briefTemplate: ''
    };
  }
  let stages = $state<StageDefinition[]>(
    untrack(() =>
      draft.steps
        ? $state.snapshot(draft.steps.stages)
        : template
          ? $state.snapshot(template.stages)
          : [blank()]
    )
  );
  const storage = untrack(() => unfinished(slot));
  const original = untrack(() => JSON.stringify({ name, stages, softTokenAlert }));
  let saved = $state(false);
  $effect(() => {
    if (saved) return;
    const steps = { name, stages, softTokenAlert };
    const changed = JSON.stringify(steps) !== original;
    const keep = changed || draft.steps || draft.prompt || (template && !updating);
    const body = keep ? JSON.stringify({ ...draft, steps }) : '';
    untrack(() => {
      if (storage.text !== body) storage.text = body;
    });
  });
  const paths = $derived(!!stages[0]?.dependsOn);
  const issue = $derived(pathProblem(stages));
  const incomplete = $derived.by(() => {
    if (!name.trim()) return 'Give your workflow a name.';
    for (const [i, step] of stages.entries()) {
      if (missingAgents(step, agents).length) return 'Choose an agent for step ' + (i + 1) + '.';
      if (!step.name.trim() || !step.goal.trim())
        return 'Add a name and instructions for step ' + (i + 1) + '.';
    }
    return '';
  });
  function configurePaths(enabled: boolean) {
    for (const [i, step] of stages.entries()) {
      if (!enabled) {
        delete step.dependsOn;
        delete step.forEach;
        delete step.integrate;
        delete step.revisions;
        if (step.workspace.fromStageId === stages[i - 1]?.id) delete step.workspace.fromStageId;
        continue;
      }
      step.dependsOn = i ? [step.workspace.fromStageId ?? stages[i - 1].id] : [];
      if (step.workspace.mode === 'shared_worktree' && i)
        step.workspace.fromStageId = step.dependsOn[0];
    }
  }
  function inputs(step: StageDefinition, id: string, checked: boolean) {
    const chosen = new Set(step.dependsOn);
    if (checked) chosen.add(id);
    else chosen.delete(id);
    step.dependsOn = stages.filter((s) => chosen.has(s.id)).map((s) => s.id);
    if (step.workspace.mode === 'shared_worktree' && !chosen.has(step.workspace.fromStageId ?? ''))
      step.workspace = { mode: 'new_worktree' };
  }
  function append() {
    const step = blank(false);
    if (paths) {
      const ends = stages.filter((s) => !stages.some((n) => n.dependsOn?.includes(s.id)));
      step.dependsOn = ends.map((s) => s.id);
      step.workspace.fromStageId = (ends.find((s) => s.role === 'build') ?? ends[0]).id;
    }
    stages.push(step);
    expanded = step.id;
  }
  function branch(i: number) {
    if (!paths) configurePaths(true);
    const original = stages[i];
    const sibling = blank();
    sibling.dependsOn = [...original.dependsOn!];
    sibling.gate = original.gate;
    stages.splice(i + 1, 0, sibling);
    for (const next of stages.slice(i + 2))
      if (next.dependsOn?.includes(original.id)) inputs(next, sibling.id, true);
    if (i + 2 === stages.length) append();
    expanded = sibling.id;
  }
  async function save() {
    if (busy || issue || incomplete) return;
    busy = true;
    const submitted = storage.entry;
    try {
      await send('/api/agents', 'POST', {
        action: 'save',
        workflowId: updating ? template?.id : undefined,
        name,
        slug:
          updating && template
            ? template.slug
            : name
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .slice(0, 80)
                .replace(/^-|-$/g, '') || crypto.randomUUID(),
        stages,
        folder: folder || null,
        softTokenAlert
      });
      saved = true;
      // A reopened editor may already have newer changes.
      if (storage.entry === submitted) storage.clear();
    } catch {
      problem = 'Check the name, goals, agents and review steps. Your draft is still here.';
      return;
    } finally {
      busy = false;
    }
    await done();
  }
  const workspaces = [
    ['new_worktree', 'New isolated worktree', 'Work in a fresh copy on a separate branch.'],
    [
      'shared_worktree',
      'Share this worktree',
      'Continue in the previous step’s copy to inspect or build on its changes.'
    ],
    [
      'attach_pr_or_branch',
      'Attach to existing PR or branch',
      'Choose a GitHub pull request or local branch when you start the workflow.'
    ]
  ];

  let expanded = $state(
    untrack(() => (stages.find((s) => missingAgents(s, agents).length) ?? stages[0])?.id)
  );
  let title = $state<HTMLInputElement>();
  const pauses = $derived(
    stages.filter((s) => s.gate === 'pause' || s.interaction === 'collaborate').length
  );
  function reorder(index: number, delta: number) {
    const next = [...stages];
    const [item] = next.splice(index, 1);
    if (paths && !delta) {
      for (const s of next) {
        if (!s.dependsOn?.includes(item.id)) continue;
        s.dependsOn = [
          ...new Set([...s.dependsOn.filter((id) => id !== item.id), ...(item.dependsOn ?? [])])
        ];
        if (s.workspace.fromStageId === item.id) s.workspace = { mode: 'new_worktree' };
      }
    }
    if (delta) next.splice(index + delta, 0, item);
    if (
      next.some((step, i) =>
        [step.workspace.fromStageId, step.loop?.backToStageId, ...(step.dependsOn ?? [])].some(
          (id) => id && !next.slice(0, i).some((prev) => prev.id === id)
        )
      )
    ) {
      problem = 'Another step needs this one first. Check its workspace or review settings.';
      return;
    }
    if (next[0].workspace.mode === 'shared_worktree') {
      next[0].workspace = { mode: 'new_worktree' };
      const previous = stages[0];
      if (delta && previous.workspace.mode === 'new_worktree' && !previous.workspace.base)
        previous.workspace = { mode: 'shared_worktree' };
    }
    problem = '';
    stages = next;
    if (!delta) expanded = next[Math.min(index, next.length - 1)].id;
  }
</script>

<section
  inert={busy}
  aria-label="Workflow editor"
  class="mx-auto grid max-w-[54rem] gap-4 px-5 py-8 sm:px-8"
>
  <button
    class="inline-flex items-center gap-2 justify-self-start text-small text-content-secondary hover:text-accent-label"
    onclick={close}
    disabled={busy}
  >
    <Icon name="arrow-right" size={16} class="rotate-180" /> Workflows
  </button>
  <div class="flex flex-wrap items-center gap-3">
    <div class="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
      <input
        bind:this={title}
        class="min-w-0 rounded-8 font-display text-title font-semibold"
        style:inline-size={Math.max(14, name.length + 1) + 'ch'}
        aria-label="Workflow name"
        maxlength="100"
        placeholder="Workflow name"
        bind:value={name}
      />
      <button
        aria-label="Rename workflow"
        class="rounded-8 p-1 text-content-secondary hover:bg-surface-inset"
        onclick={() => {
          title?.focus();
          title?.select();
        }}
      >
        <Icon name="pencil" size={16} />
      </button>
      {#if !updating}<span
          class="rounded-full bg-surface-inset px-2 py-1 text-caption text-content-secondary"
        >
          Draft
        </span>{/if}
    </div>
    <Button {busy} disabled={!!issue || !!incomplete} onclick={save}>Save workflow</Button>
  </div>
  <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-small text-content-secondary">
    <span class="inline-flex min-w-0 items-center gap-1.5">
      <Icon name="folder" size={16} /><span class="truncate">{destination}</span>
    </span>
    <span>Changes save as a draft on this Mac.</span>
    {#if incomplete}<span role="status" class="text-accent-label">{incomplete}</span>{/if}
  </div>
  {#if draft.prompt}
    <details class="text-small text-content-secondary">
      <summary class="cursor-pointer">Your original description</summary>
      <p class="copyable mt-2 whitespace-pre-wrap wrap-anywhere">{draft.prompt}</p>
    </details>
  {/if}
  <p class="text-content-secondary">
    {stages.length}
    {stages.length === 1 ? 'step' : 'steps'} · {pauses === 0
      ? 'Runs without scheduled pauses'
      : pauses === 1
        ? 'One stop for your review'
        : pauses + ' stops for your review'}
  </p>
  <label class="inline-flex items-center gap-2 text-small font-medium">
    <input
      type="checkbox"
      checked={paths}
      onchange={(e) => configurePaths(e.currentTarget.checked)}
    />
    Choose which steps run in parallel
  </label>
  {#if paths}
    <p class="text-small text-content-secondary">
      Each step waits for all selected results. Choose a file source or combine changes in a fresh
      copy.
    </p>
    <WorkflowPaths {stages} {agents} selected={expanded} select={(id) => (expanded = id)} />
    {#if issue}<p role="alert" class="text-small text-status-caution-label">{issue}</p>{/if}
  {/if}
  {#if problem}<p role="alert">{problem}</p>{/if}
  {#each stages as step, i (step.id)}
    {const open = $derived(expanded === step.id)}
    {const members = $derived(
      agents.filter((a) => (step.agentIds ?? [step.agentId]).includes(a.id))
    )}
    {const missing = $derived(missingAgents(step, agents))}
    {const person = $derived(members[0])}
    {const names = $derived(
      step.targetOverride?.cli ?? (members.map((a) => a.name).join(' + ') || 'Choose an agent')
    )}
    <article
      class="rounded-16 border bg-surface-card p-5 {open
        ? 'border-accent-line'
        : 'border-border-subtle'}"
    >
      <div class="flex items-center gap-3">
        <span class="text-small text-content-muted">{stepNumber(stages, i)}</span>
        {#if person && !step.targetOverride}<AgentFace agent={person} size={40} />{:else}<Icon
            name="people"
          />{/if}
        {#if open}
          <div class="min-w-0 grow grid gap-2">
            {#if missing.length}<span class="text-caption text-status-caution-label">
                Needs an agent
              </span>{/if}
            <input
              class="min-w-0 rounded-8 text-heading font-semibold"
              maxlength="100"
              aria-label="Step name"
              placeholder="Step name"
              bind:value={step.name}
            />
            {#if step.agentIds}<span class="text-small text-content-secondary">{names}</span>
              {#each missing as id}
                <Dropdown
                  label="Choose a replacement"
                  size="sm"
                  value=""
                  options={agents
                    .filter((a) => !members.includes(a))
                    .map((a) => ({ value: a.id, label: a.name + ' · ' + roleLabel(a) }))}
                  onchange={(v) => {
                    step.agentIds = step.agentIds?.map((a) => (a === id ? v : a));
                  }}
                />
              {/each}
            {:else}
              <Dropdown
                label={missing.length ? 'Choose a replacement' : 'Agent'}
                size="sm"
                class="justify-self-start"
                value={step.targetOverride ? '' : (step.agentId ?? '')}
                onchange={(v) => {
                  step.agentId = v;
                  step.targetOverride = undefined;
                  step.role = agents.find((a) => a.id === v)?.role ?? 'custom';
                  if (step.role !== 'review') step.loop = undefined;
                }}
                options={[
                  ...(step.targetOverride
                    ? [{ value: '', label: 'Saved profile · ' + step.targetOverride.cli }]
                    : []),
                  ...agents.map((a) => ({ value: a.id, label: a.name + ' · ' + roleLabel(a) }))
                ]}
              />
            {/if}
          </div>
          <button
            aria-expanded="true"
            aria-label="Collapse step"
            class="rounded-8 p-2 hover:bg-surface-inset"
            onclick={() => (expanded = '')}
          >
            <Icon name="chevron-down" />
          </button>
        {:else}
          <button
            aria-expanded="false"
            class="flex min-w-0 flex-1 items-center gap-2 text-start"
            onclick={() => (expanded = step.id)}
          >
            <span class="grow min-w-0 wrap-anywhere">
              <strong class="text-heading">{step.name || 'Untitled step'}</strong><span
                class="mt-1 block text-small text-content-secondary"
              >
                {#if missing.length}<span class="text-status-caution-label">
                    Needs an agent ·
                  </span>{/if}{names}{person && !step.agentIds && !step.targetOverride
                  ? ' · ' + roleLabel(person)
                  : ''}
              </span>
            </span>
            {#if step.gate === 'pause' || step.interaction === 'collaborate'}
              <span
                class="inline-flex items-center gap-1 rounded-full bg-accent-surface px-2 py-1 text-caption text-accent-label"
              >
                <Icon name="pause" size={14} />Wait for me
              </span>
            {:else}<span class="text-small text-content-secondary">
                {i === stages.length - 1 ? 'Finish automatically' : 'Continue automatically'}
              </span>{/if}
            <Icon name="chevron-right" />
          </button>
        {/if}
      </div>
      {#if paths}<p class="mt-2 sm:ps-16 text-small text-accent-label">
          {pathLabel(stages, step)}
        </p>{/if}
      {#if open}
        <div class="mt-4 grid gap-4 sm:ps-16">
          {#if paths && i}
            <fieldset class="grid gap-2 text-small">
              <legend class="mb-2 font-semibold">Wait for results from</legend>
              {#each stages.slice(0, i) as prior, j (prior.id)}
                <label class="flex gap-2 items-center">
                  <input
                    type="checkbox"
                    checked={step.dependsOn?.includes(prior.id)}
                    onchange={(e) => inputs(step, prior.id, e.currentTarget.checked)}
                  />
                  {stepNumber(stages, j)}. {prior.name || 'Untitled step'}
                </label>
              {/each}
              <Dropdown
                label="Files for this step"
                value={step.workspace.mode === 'shared_worktree'
                  ? (step.workspace.fromStageId ?? '')
                  : step.workspace.mode}
                onchange={(id) =>
                  (step.workspace =
                    id === 'new_worktree' || id === 'attach_pr_or_branch'
                      ? { mode: id }
                      : { mode: 'shared_worktree', fromStageId: id })}
                options={[
                  { value: 'new_worktree', label: 'New isolated worktree' },
                  ...stages
                    .filter((s) => step.dependsOn?.includes(s.id))
                    .map((s) => ({
                      value: s.id,
                      label: 'Use files from ' + (s.name || 'Untitled step')
                    })),
                  { value: 'attach_pr_or_branch', label: 'Attach to existing PR or branch' }
                ]}
              />
              <PathSettings
                bind:options={stages[i]}
                review={step.role === 'review' && !step.forEach && !step.integrate}
              />
            </fieldset>
          {/if}
          <label class="grid gap-2">
            <span class="text-small font-semibold">What should {names} do?</span>
            <textarea
              class="field w-full resize-y p-3"
              rows="3"
              maxlength="3000"
              placeholder="Describe a specific outcome for this step."
              bind:value={step.goal}></textarea>
          </label>
          <div class="flex flex-wrap items-center justify-between gap-2 text-small">
            <strong>When finished</strong>
            <Dropdown
              label="When finished"
              bind:value={step.gate}
              options={[
                { value: 'pause', label: 'Wait for my approval' },
                {
                  value: 'auto',
                  label: i === stages.length - 1 ? 'Finish automatically' : 'Continue automatically'
                }
              ]}
            />
          </div>
          {#if i}
            <Button
              variant="secondary"
              size="sm"
              class="justify-self-start"
              disabled={stages.length + (i === stages.length - 1 ? 2 : 1) > 20}
              onclick={() => branch(i)}
            >
              <Icon name="branch" size={15} /> Add parallel step
            </Button>
          {/if}
          <details class="text-small text-content-secondary">
            <summary class="cursor-pointer">Advanced options</summary>
            <div class="grid min-w-0 gap-3 pt-3">
              <Dropdown
                label="Interaction"
                disabled={!!step.agentIds}
                bind:value={step.interaction}
                options={[
                  { value: 'collaborate', label: 'Collaborate until aligned' },
                  { value: 'autonomous', label: 'Run autonomously' }
                ]}
              />
              {#if !paths || !i}<Dropdown
                  label="Workspace"
                  value={step.workspace.mode}
                  onchange={(mode) =>
                    (step.workspace = { mode: mode as StageDefinition['workspace']['mode'] })}
                  options={workspaces.map((item) => ({
                    value: item[0],
                    label: item[1],
                    disabled: i === 0 && item[0] === 'shared_worktree'
                  }))}
                />
                <p>{workspaces.find((w) => w[0] === step.workspace.mode)?.[2]}</p>{/if}
              <p>
                {step.interaction === 'collaborate'
                  ? 'This agent will wait for you to agree on a plan.'
                  : 'This agent works independently and asks for help if blocked.'}
              </p>
              <label>
                Role <Dropdown
                  value={step.role}
                  onchange={(role) => {
                    step.role = role as StageDefinition['role'];
                    if (role !== 'review') step.loop = undefined;
                  }}
                  label="Role"
                  disabled={!!step.agentIds}
                  options={['pm', 'plan', 'build', 'review', 'verify', 'research', 'custom'].map(
                    (label) => ({ value: label, label })
                  )}
                />
              </label>
              {#if step.role === 'review' && step.interaction === 'autonomous' && !step.targetOverride}
                <fieldset>
                  <legend>Reviewers</legend>
                  {#each agents as reviewer (reviewer.id)}
                    <label class="block">
                      <input
                        type="checkbox"
                        checked={step.agentIds?.includes(reviewer.id) ??
                          step.agentId === reviewer.id}
                        onchange={(e) => {
                          const ids = new Set(
                            (step.agentIds ?? (step.agentId ? [step.agentId] : [])).filter(
                              (id) => !missing.includes(id)
                            )
                          );
                          if (e.currentTarget.checked) ids.add(reviewer.id);
                          else ids.delete(reviewer.id);
                          if (!ids.size || ids.size > 6) {
                            e.currentTarget.checked = !e.currentTarget.checked;
                            return;
                          }
                          step.agentIds = ids.size > 1 ? [...ids] : undefined;
                          step.agentId = ids.size === 1 ? [...ids][0] : undefined;
                          step.parallelism = ids.size > 1 ? 'fan_out' : 'single';
                        }}
                      />
                      {reviewer.name} · {reviewer.target.cli}
                    </label>
                  {/each}
                </fieldset>
              {/if}
              {#if step.interaction === 'collaborate'}
                <label>
                  Spec name <input
                    placeholder="Optional"
                    value={step.artifactName ?? ''}
                    oninput={(e) => (step.artifactName = e.currentTarget.value || undefined)}
                  />
                </label>
              {/if}
              {#if step.workspace.mode === 'new_worktree'}
                <label>
                  Start from <Dropdown
                    value={step.workspace.base ?? 'auto'}
                    onchange={(e) => (step.workspace.base = e as typeof step.workspace.base)}
                    label="Start from"
                    options={[
                      { value: 'auto', label: 'Latest main' },
                      { value: 'local', label: 'Local main' },
                      { value: 'main', label: 'Origin main' },
                      { value: 'head', label: 'Current commit' }
                    ]}
                  />
                </label>
              {/if}
              {#if step.role === 'review' && i > 0}
                <label>
                  Return blockers to
                  <Dropdown
                    value={step.loop?.backToStageId ?? ''}
                    onchange={(e) =>
                      (step.loop = e ? { on: 'blocking_findings', backToStageId: e } : undefined)}
                    label="Send blockers to"
                    options={[
                      { value: '', label: 'Me' },
                      ...stages
                        .slice(0, i)
                        .filter((s) => s.role === 'build')
                        .map((s) => ({ value: s.id, label: s.name }))
                    ]}
                  />
                </label>
                {#if step.loop}<label>
                    Maximum rework passes <input
                      type="number"
                      min="1"
                      max="10"
                      placeholder="3"
                      bind:value={step.loop.maxLoops}
                    />
                  </label>{/if}
              {/if}
              <textarea
                rows="4"
                class="bg-surface-inset p-2 rounded-8"
                aria-label="Brief"
                placeholder="Brief"
                bind:value={step.briefTemplate}></textarea>
            </div>
            <div class="flex flex-wrap justify-end gap-1 border-t border-border-subtle pt-3">
              <Button size="sm" variant="quiet" disabled={!i} onclick={() => reorder(i, -1)}>
                Move up
              </Button>
              <Button
                size="sm"
                variant="quiet"
                disabled={i + 1 === stages.length}
                onclick={() => reorder(i, 1)}
              >
                Move down
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={stages.length === 1}
                onclick={() => reorder(i, 0)}
              >
                Remove
              </Button>
            </div>
          </details>
        </div>
      {/if}
    </article>
  {/each}
  <div class="flex flex-wrap items-center justify-between gap-3">
    <Button
      variant="quiet"
      class="text-accent-label"
      disabled={stages.length >= 20}
      onclick={append}
    >
      <Icon name="plus" size={16} />{paths &&
      stages.filter((s) => !stages.some((n) => n.dependsOn?.includes(s.id))).length > 1
        ? 'Join paths'
        : 'Add step'}
    </Button>
    <p class="text-small text-content-secondary">
      {#if platform.worktreeHandoffs}After saving, choose Run workflow to add a task.
      {:else}Saving won’t start a task.{/if}
    </p>
  </div>
  <details class="text-small text-content-secondary">
    <summary class="cursor-pointer">Token alert</summary>
    <label class="mt-2 flex items-center gap-2">
      Alert me after <input
        class="field p-2"
        type="number"
        min="1"
        bind:value={softTokenAlert}
        placeholder="Optional"
      /> tokens
    </label>
  </details>
</section>
