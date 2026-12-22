<script lang="ts">
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { untrack } from 'svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import type { AgentDefinition, StageDefinition, WorkflowDefinition } from '@uuli/contract';

  let {
    agents,
    updating = false,
    folder,
    template,
    close,
    done
  }: {
    agents: AgentDefinition[];
    updating?: boolean;
    folder: string;
    template?: WorkflowDefinition;
    close: () => void;
    done: () => void;
  } = $props();
  let name = $state(untrack(() => (updating ? (template?.name ?? '') : '')));
  let softTokenAlert = $state<number | undefined>(
    untrack(() => template?.softTokenAlert ?? undefined)
  );
  let busy = $state(false);
  let problem = $state('');
  function blank(): StageDefinition {
    return {
      id: crypto.randomUUID(),
      name: '',
      role: 'custom',
      agentId: agents[0]?.id,
      interaction: 'autonomous',
      goal: '',
      parallelism: 'single',
      workspace: { mode: 'new_worktree' },
      gate: 'pause',
      briefTemplate: ''
    };
  }
  let stages = $state<StageDefinition[]>(
    untrack(() => (template ? structuredClone($state.snapshot(template.stages)) : [blank()]))
  );
  async function save() {
    if (busy) return;
    busy = true;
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
                .replace(/[^a-z0-9]+/g, '-'),
        stages,
        folder: folder || null,
        softTokenAlert
      });
      done();
    } catch {
      problem = 'Check the name, goals, agents and review steps.';
    } finally {
      busy = false;
    }
  }
  const workspaces = [
    [
      'new_worktree',
      'New isolated worktree',
      "Gives this agent its own clean copy of the repo on a new branch. Use this for independent tasks or parallel work so agents never step on each other's files."
    ],
    [
      'shared_worktree',
      'Share this worktree',
      'Runs this agent inside the exact worktree and branch from the previous step. Use this for follow-up chains like Builder to Reviewer or UI fixes, where the next agent needs to inspect, test, or polish the same code and running server.'
    ],
    [
      'attach_pr_or_branch',
      'Attach to existing PR or branch',
      "Checks out an existing GitHub pull request or local branch into a worktree for this agent. Use this to review a teammate's PR, fix failing CI on an open PR, or continue work already in flight."
    ]
  ];
</script>

<section class="card grid gap-4 p-4" aria-label="New workflow">
  <input
    class="rounded-8 bg-surface-inset p-2"
    aria-label="Workflow name"
    placeholder="Workflow name"
    bind:value={name}
  />
  {#each stages as step, i (step.id)}
    <div class="grid gap-3 border-t border-border-subtle pt-4">
      <div class="flex flex-wrap items-center gap-3">
        <span class="tabular-nums text-accent-label">{i + 1}</span>
        <input
          class="flex-1 min-w-0 bg-surface-inset rounded-8 p-2"
          aria-label="Step name"
          placeholder="Step name"
          bind:value={step.name}
        />
        {#if step.agentIds}
          <span>{step.agentIds.length} reviewers</span>
        {:else}
          <Dropdown
            label="Agent"
            value={step.agentId ?? ''}
            onchange={(v) => {
              step.agentId = v;
              step.targetOverride = undefined;
            }}
            options={[
              ...(step.targetOverride
                ? [
                    {
                      value: step.agentId ?? '',
                      label: 'Saved profile · ' + step.targetOverride.cli
                    }
                  ]
                : []),
              ...agents.map((a) => ({ value: a.id, label: a.name }))
            ]}
          />
        {/if}
        <Button variant="quiet" disabled={stages.length === 1} onclick={() => stages.splice(i, 1)}>
          Remove
        </Button>
      </div>
      <textarea
        rows="2"
        aria-label="Goal"
        class="bg-surface-inset rounded-8 p-2"
        placeholder="What should this step accomplish?"
        bind:value={step.goal}></textarea>
      <div class="flex flex-wrap gap-3 text-small">
        <Dropdown
          label="Interaction"
          bind:value={step.interaction}
          options={[
            { value: 'collaborate', label: 'Collaborate until aligned' },
            { value: 'autonomous', label: 'Run autonomously' }
          ]}
        />
        <Dropdown
          label="Workspace"
          bind:value={step.workspace.mode}
          options={workspaces.map((item) => ({
            value: item[0],
            label: item[1],
            disabled: i === 0 && item[0] === 'shared_worktree'
          }))}
        />
        <Dropdown
          label="Gate"
          bind:value={step.gate}
          options={[
            { value: 'pause', label: 'Pause for me' },
            { value: 'auto', label: 'Auto-advance' }
          ]}
        />
      </div>
      <details class="text-small text-content-secondary">
        <summary class="cursor-pointer">Advanced</summary>
        <div class="grid gap-2 pt-2">
          <p>{workspaces.find((w) => w[0] === step.workspace.mode)?.[2]}</p>
          <p>
            {step.interaction === 'collaborate'
              ? "This agent works back and forth with you until its goal is met. Nothing downstream starts until you say you're aligned."
              : "This agent works toward its goal without waiting for back-and-forth, and only pings you if it hits a decision it can't make."}
          </p>
          <p>
            {step.gate === 'pause'
              ? 'Stops here and shows you the results before starting the next step. Best after planning or before publishing changes.'
              : 'Moves straight to the next step as soon as this one finishes cleanly. Best when you want your agents moving fast without waiting on clicks.'}
          </p>
          <label>
            Role <Dropdown
              bind:value={step.role}
              label="Role"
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
                    checked={step.agentIds?.includes(reviewer.id) ?? step.agentId === reviewer.id}
                    onchange={(e) => {
                      const ids = new Set(step.agentIds ?? (step.agentId ? [step.agentId] : []));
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
      </details>
    </div>
  {/each}
  <label class="text-small">
    Alert me after <input
      type="number"
      min="1"
      bind:value={softTokenAlert}
      placeholder="Optional"
    /> tokens
  </label>
  {#if problem}<p role="alert">{problem}</p>{/if}
  <div class="flex flex-wrap gap-2">
    <Button
      {busy}
      disabled={!name.trim() || !stages.every((s) => s.name.trim() && s.goal.trim())}
      onclick={save}
    >
      Save workflow
    </Button>
    <Button variant="secondary" onclick={() => stages.push(blank())}>Add step</Button>
    <Button variant="quiet" onclick={close}>Cancel</Button>
  </div>
</section>
