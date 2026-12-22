<script lang="ts">
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { untrack } from 'svelte';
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
  let controls = $derived(
    (flow?.stages ?? []).map((s) => ({
      id: s.id,
      gate: s.gate,
      interaction: s.interaction,
      mode: s.role === 'build' || s.role === 'verify' ? 'ask' : 'plan'
    }))
  );
  function adjust(index: number, patch: Partial<(typeof controls)[number]>) {
    controls = controls.map((c, i) => (i === index ? { ...c, ...patch } : c));
    reviewed = false;
  }
  const titles = $derived(
    text
      .split(/\r?\n/)
      .map((s) => s.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim())
      .filter(Boolean)
  );
  let chosen = $state<string[]>([]);
  const items = $derived(
    [
      ...titles.map((title) => ({ title })),
      ...kept.open.filter((k) => chosen.includes(k.id)).map((k) => ({ title: k.title, task: k.id }))
    ].map((item, i) => ({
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
  $effect(() => {
    if (needsBranch || loadBranches)
      void get<{ branches: typeof branches }>(
        '/api/agents?library&branches&folder=' + encodeURIComponent(folder)
      )
        .then((r) => (branches = r.branches))
        .catch(() => (problem = 'Couldn’t read local branches.'));
  });
  async function launch() {
    if (busy || !reviewed) return;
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

<section class="card p-4 grid gap-3" aria-label="Launch batch">
  <h2 class="font-display text-heading">Launch batch</h2>
  <p class="copyable wrap-anywhere">{library.project}</p>
  <Dropdown
    label="Workflow"
    value={workflowId}
    onchange={(v) => {
      workflowId = v;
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
        { value: '', label: 'Choose a local branch' },
        ...branches.map((b) => ({
          value: b.ref + '@' + b.sha,
          label: b.ref + ' · ' + b.sha.slice(0, 8)
        }))
      ]}
    />
  {/if}
  <textarea
    class="bg-surface-inset rounded-8 p-3"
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
  {#if kept.open.length}
    <details>
      <summary class="cursor-pointer text-accent-label">Choose from Tasks</summary>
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
  {#each items as item, i}
    {@const first = flow?.stages[item.start]}
    <div class="flex flex-wrap gap-2 justify-between">
      <span class="wrap-anywhere">{item.title}</span>
      <Dropdown
        label={'Starting step for ' + item.title}
        value={item.start}
        onchange={(e) => {
          starts[i] = Number(e);
          overrides[i] = '';
          bases[i] = '';
          reviewed = false;
        }}
        options={(flow?.stages ?? []).map((s, j) => ({ value: j, label: 'Start at ' + s.name }))}
      />

      <details
        ontoggle={(e) => {
          if (e.currentTarget.open) loadBranches = true;
        }}
      >
        <summary class="cursor-pointer text-small">First step options</summary>
        <div class="flex flex-wrap gap-2 py-2">
          {#if first && !first.agentIds && !first.targetOverride}
            <Dropdown
              label={'First agent for ' + item.title}
              value={item.agentId ?? ''}
              onchange={(e) => {
                overrides[i] = e;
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
        </div>
      </details>
    </div>
  {/each}
  {#each flow?.stages ?? [] as s, i (s.id)}
    <details>
      <summary class="cursor-pointer">
        {s.name} · {controls[i].mode} · {controls[i].interaction === 'collaborate'
          ? 'Align with me'
          : 'Run on its own'} · {controls[i].gate === 'auto' ? 'Auto-advance' : 'Pause for me'}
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
        <Dropdown
          label={'Mode for ' + s.name}
          value={controls[i].mode}
          options={['plan', 'ask', 'edits', 'approve', 'auto'].map((value) => ({
            value,
            label: value
          }))}
          onchange={(mode) => adjust(i, { mode })}
        />
      </div>
      <p class="copyable whitespace-pre-wrap">{s.goal} {s.briefTemplate}</p>
    </details>
  {/each}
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
      <p class="copyable whitespace-pre-wrap">{a.instructions} {library.notes?.[a.id] ?? ''}</p>
    </details>
  {/each}
  <label class="text-small">
    <input type="checkbox" bind:checked={reviewed} />
    Send these briefs and each step’s results to the listed profiles. Let the first agent compare parallel
    reviews and check questions against approved specs. Start isolated worktrees and let later steps share
    them. Use the modes above. Edits, Approve and Auto require an existing folder Developer Mode grant.
  </label>
  {#if problem}<p role="alert">{problem}</p>{/if}
  <div class="flex gap-3">
    <Button
      {busy}
      disabled={!reviewed ||
        !flow ||
        !items.length ||
        items.length > 16 ||
        agents.length !== ids.size ||
        !!(needsBranch && !branch)}
      onclick={launch}
    >
      Launch {items.length}
      {items.length === 1 ? 'run' : 'runs'}
    </Button>
    <Button variant="quiet" onclick={close}>Cancel</Button>
  </div>
</section>
