<script lang="ts">
  import { onMount } from 'svelte';
  import type { AgentDefinition } from '@uuli/contract';
  import { get, send, Refused } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import WorkflowDialog from './WorkflowDialog.svelte';
  import AgentFace from './AgentFace.svelte';
  import { roleLabel } from './team.ts';

  let {
    agent,
    agents,
    close,
    changed
  }: {
    agent: AgentDefinition;
    agents: AgentDefinition[];
    close: () => void;
    changed: () => Promise<void>;
  } = $props();
  type Impact = Awaited<ReturnType<typeof import('#lib/server/workflows/retirement.ts').impact>>;
  let impact = $state<Impact>();
  let busy = $state(false);
  let problem = $state('');
  let choice = $state('');
  let replacement = $state('');
  const options = $derived(
    agents
      .filter((a) => impact?.replacements.includes(a.id))
      .map((a) => ({ value: a.id, label: a.name + ' · ' + roleLabel(a) }))
  );
  const ready = $derived(
    impact &&
      (!impact.stages.length || choice === 'remove' || (choice === 'replace' && replacement))
  );

  async function check(stale = false) {
    impact = undefined;
    problem = '';
    choice = '';
    replacement = '';
    try {
      const params = new URLSearchParams({
        impact: agent.id,
        ...(agent.folderId ? { folder: agent.folderId } : {})
      });
      impact = await get<Impact>('/api/agents?' + params);
      if (stale) problem = 'Your team changed. Review the updated list before removing this agent.';
    } catch {
      problem = 'Couldn’t check which workflows use this agent.';
    }
  }
  onMount(() => {
    void check();
  });
  async function remove() {
    if (!impact || !ready || busy) return;
    const { id: agentId, name } = agent;
    busy = true;
    try {
      const { token } = await send<{ token: string }>('/api/agents', 'POST', {
        action: 'delete',
        agentId,
        folder: agent.folderId ?? undefined,
        revision: impact.revision,
        replacement: choice === 'replace' ? replacement : null
      });
      close();
      await changed();
      toast('Removed ' + name + ' from your roster.', async () => {
        try {
          await send('/api/agents', 'POST', { action: 'undo-delete', agentId, token });
          await changed();
        } catch {
          toast('Couldn’t restore ' + name + '.');
        }
      });
    } catch (e) {
      if (e instanceof Refused && e.status === 409) await check(true);
      else problem = 'Couldn’t remove this agent. Try again.';
    } finally {
      busy = false;
    }
  }
</script>

<WorkflowDialog title={'Remove ' + agent.name + ' from your roster?'} {close} locked={busy}>
  <div class="grid gap-5 p-6 wrap-anywhere">
    <div class="flex items-center gap-3">
      <AgentFace {agent} size={48} />
      <p class="text-content-secondary">
        Past chats and usage history stay intact. {agent.folderId
          ? ''
          : 'This change applies across all folders.'}
      </p>
    </div>
    {#if impact}
      {#if impact.active}
        <p class="text-small text-content-secondary">
          {impact.active}
          {impact.active === 1 ? 'active run keeps its' : 'active runs keep their'} current settings and
          can finish as planned.
        </p>
      {/if}
      {#if impact.stages.length}
        <section>
          <h3 class="mb-2 font-semibold">Affected workflows</h3>
          <ul
            class="max-h-44 overflow-y-auto rounded-12 border border-border-subtle divide-y divide-border-subtle text-small"
          >
            {#each impact.stages as s}
              <li class="px-3 py-2">
                <span class="font-medium">{s.name}</span>
                <span class="text-content-secondary">· Stage {s.number} ({s.stage})</span>
              </li>
            {/each}
          </ul>
        </section>
        <fieldset class="grid gap-3">
          <legend class="sr-only">How to handle affected workflows</legend>
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="resolution"
              bind:group={choice}
              value="replace"
              disabled={!options.length || busy}
            />Replace in affected workflows
          </label>
          {#if choice === 'replace'}<Dropdown
              class="ms-6 justify-self-start"
              label="Choose an agent"
              {options}
              bind:value={replacement}
              disabled={busy}
            />
          {:else if !options.length}<p class="ms-6 text-small text-content-secondary">
              No other agent is available for every affected stage.
            </p>{/if}
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="resolution"
              bind:group={choice}
              value="remove"
              disabled={busy}
            />Remove anyway
          </label>
          <p class="ms-6 text-small text-content-secondary">
            You’ll need to assign a new agent before running those workflows again.
          </p>
        </fieldset>
      {/if}
    {:else if !problem}<p role="status">Checking workflows…</p>{/if}
    {#if problem}<p role="alert" class="text-status-caution-label">{problem}</p>{/if}
    <div class="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" disabled={busy} onclick={close}>Cancel</Button>
      {#if !impact && problem}<Button onclick={() => check()}>Try again</Button>
      {:else}<Button variant="danger" {busy} disabled={!ready} onclick={remove}>
          Remove agent
        </Button>{/if}
    </div>
  </div>
</WorkflowDialog>
