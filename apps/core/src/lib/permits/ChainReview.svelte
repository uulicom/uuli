<script lang="ts">
  import PathSettings from '../chats/PathSettings.svelte';
  import { stepNumber, pathProblem } from '../chats/workflow-paths.ts';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { send } from '#lib/api.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { chainStages } from '../chats/handoff-plan.ts';
  import { reviewedMode } from '../chats/workflow-ui.ts';
  import { modes } from '../chats/models.ts';
  import type { Reviewed } from '../server/workflows/chain-schema.ts';
  import type { ChatBatch } from './types.ts';
  let {
    batch,
    steps = $bindable(),
    developer,
    title
  }: { batch: ChatBatch; steps: Reviewed[]; developer: boolean; title: string } = $props();
  const agents = $derived(batch.specialists?.filter((a) => !a.profile || a.spec) ?? []);
  const stages = $derived(
    chainStages(steps, (id) => agents.find((a) => a.id === id)?.label.split(' · ')[0] ?? 'Agent')
  );
  let saving = $state(false);
  let name = $state('');
  let status = $state('');
  async function save() {
    if (!name.trim() || saving) return;
    saving = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'save',
        folder: batch.folder,
        name: name.trim(),
        slug: 'team-' + crypto.randomUUID().slice(0, 8),
        stages: chainStages(steps, (id) => agents.find((a) => a.id === id)!.label.split(' · ')[0])
      });
      status = 'Saved to Workflows';
    } catch {
      status = 'Couldn’t save the workflow. Check the name and goals.';
    } finally {
      saving = false;
    }
  }
</script>

<ol class="flex flex-col gap-3 py-2">
  {#each steps as step, j}
    {@const agent = agents.find((a) => a.id === step.agentId)}
    {@const label = title + ' · Step ' + (j + 1)}
    <li class="grid gap-2 border-s-2 border-border-subtle ps-3">
      <div class="flex flex-wrap items-center gap-2">
        <strong>{stepNumber(stages, j)}</strong>
        {#if agent?.spec}<WorkerIdentity spec={agent.spec} size={24} iconOnly />{/if}
        <Dropdown
          label={label + ' agent'}
          value={step.agentId}
          onchange={(id) => {
            step.agentId = id;
            const selected = agents.find((a) => a.id === id);
            step.role = selected?.role ?? 'custom';
            step.mode = batch.resultsOnly
              ? 'plan'
              : reviewedMode(
                  [
                    selected?.preferred ??
                      (['build', 'verify'].includes(step.role) ? 'ask' : 'plan')
                  ],
                  developer
                );
          }}
          options={agents.map((a) => ({ label: a.label, value: a.id }))}
        />
        {#if batch.resultsOnly}Plan{:else if agent?.preferred}
          <Dropdown
            label={label + ' mode'}
            options={modes.filter(
              (m) => (developer && !agent.managedOnly) || m.value === 'ask' || m.value === 'plan'
            )}
            bind:value={step.mode}
          />
        {:else}Provider defaults{/if}
      </div>
      {#if step.path}
        <input
          class="field w-full p-2"
          aria-label={label + ' name'}
          value={step.path.name ?? stages[j].name}
          maxlength="100"
          onchange={(e) => (step.path!.name = e.currentTarget.value.trim())}
        />
        {#if j}
          <fieldset class="grid gap-1">
            <legend>Wait for results from</legend>
            {#each stages.slice(0, j) as prior, k}
              <label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={step.path.after.includes(k + 1)}
                  onchange={(e) => {
                    const p = step.path!;
                    p.after = e.currentTarget.checked
                      ? [...p.after, k + 1].sort((a, b) => a - b)
                      : p.after.filter((n) => n !== k + 1);
                    if (p.filesFrom === k + 1) {
                      delete p.filesFrom;
                      step.workspace = 'new_worktree';
                    }
                  }}
                />
                {stepNumber(stages, k)}. {prior.name}
              </label>
            {/each}
            {#if !batch.resultsOnly}<Dropdown
                label={label + ' files'}
                value={String(step.path.filesFrom ?? 0)}
                onchange={(v) => {
                  step.path!.filesFrom = Number(v) || undefined;
                  step.workspace = Number(v) ? 'shared_worktree' : 'new_worktree';
                }}
                options={[
                  { value: '0', label: 'New isolated worktree' },
                  ...step.path.after.map((n) => ({
                    value: String(n),
                    label: 'Files from ' + stages[n - 1]?.name
                  }))
                ]}
              />
            {/if}<PathSettings
              resultsOnly={batch.resultsOnly}
              bind:options={step.path}
              review={step.role === 'review' && j === steps.length - 1}
            />
          </fieldset>
        {/if}
      {/if}
      <textarea
        class="w-full rounded-8 bg-surface-inset p-2"
        aria-label={label + ' goal'}
        rows="2"
        maxlength="3000"
        bind:value={step.goal}></textarea>
      <div class="flex flex-wrap gap-2 items-center text-content-secondary">
        {#if batch.resultsOnly}Read-only chat{:else if step.path}
          {step.path.filesFrom ? 'Use selected files' : 'New worktree'}
        {:else if j}
          <Dropdown
            label={label + ' workspace'}
            bind:value={step.workspace}
            options={[
              { value: 'shared_worktree', label: 'Same worktree' },
              { value: 'new_worktree', label: 'New worktree' }
            ]}
          />
        {:else}New worktree{/if}
        <Dropdown
          label={label + ' gate'}
          bind:value={step.gate}
          options={[
            { value: 'pause', label: 'Pause for me' },
            {
              value: 'auto',
              label: j === steps.length - 1 ? 'Finish automatically' : 'Auto-advance'
            }
          ]}
        />
      </div>
      {#if agent?.instructions}
        <details class="text-content-secondary">
          <summary class="cursor-pointer">Agent instructions</summary>
          <p class="whitespace-pre-wrap">{agent.instructions}</p>
        </details>
      {/if}
    </li>
  {/each}
</ol>
{#if !steps.some((step) => agents.some((a) => a.id === step.agentId && a.profile))}
  <details class="py-2">
    <summary class="cursor-pointer font-medium text-accent-label">Save as workflow…</summary>
    <p class="my-2 text-content-secondary">
      Reuse the agents, goals, worktrees and gates. The task brief and permissions stay here.
    </p>
    <div class="flex items-center gap-2">
      <input
        class="min-w-0 flex-1 rounded-8 bg-surface-inset p-2"
        aria-label="Workflow name"
        placeholder="Workflow name"
        maxlength="100"
        bind:value={name}
        oninput={() => (status = '')}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={!!saving ||
          !name.trim() ||
          !!pathProblem(stages) ||
          steps.some((s) => !s.goal.trim()) ||
          status === 'Saved to Workflows'}
        onclick={save}
      >
        Save
      </Button>
    </div>
    <span role="status">{status}</span>
  </details>
{/if}
