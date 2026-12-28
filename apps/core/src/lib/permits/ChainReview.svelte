<script lang="ts">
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
      <textarea
        class="w-full rounded-8 bg-surface-inset p-2"
        aria-label={label + ' goal'}
        rows="2"
        maxlength="3000"
        bind:value={step.goal}></textarea>
      <div class="flex flex-wrap gap-2 items-center text-content-secondary">
        {#if batch.resultsOnly}Read-only chat{:else if j}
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
