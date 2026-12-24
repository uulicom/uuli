<script lang="ts">
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import { reviewedMode, reworkNotes } from './workflow-ui.ts';
  import { modes, supportsAuto, faster } from './models.ts';
  import { agentInstructions } from './agent-personality.ts';
  import { goto } from '$app/navigation';
  import { untrack } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { startChat } from './store.svelte.ts';
  import { handoffStages } from './handoff-plan.ts';
  import AgentFace from './AgentFace.svelte';
  import WorkflowDialog from './WorkflowDialog.svelte';
  import { roleLabel, agentChoice, agentsLink, type TeamLibrary } from './team.ts';
  import { AI_NAME } from './progress.ts';
  import type { AgentDefinition } from '@uuli/contract';
  let {
    library,
    parent,
    folder,
    selected,
    brief,
    close,
    done
  }: {
    library: TeamLibrary;
    parent: string;
    folder: string;
    selected: AgentDefinition[];
    brief: string;
    close: () => void;
    done: () => void;
  } = $props();
  const find = (id: string) => library.agents.find((a) => a.id === id)!;
  const assignment = (a: AgentDefinition) => ({
    agentId: a.id,
    mode: reviewedMode([a.target.mode], !!library.canElevate && supportsAuto(a.target.cli)),
    goal:
      (
        {
          review: 'Review the changes against the plan and report any blockers.',
          build: 'Implement the plan and test the result.',
          plan: 'Design an approach and identify risks.',
          pm: 'Clarify the requirements and define success.'
        } as Record<string, string>
      )[a.role] ?? 'Apply your expertise to the plan.'
  });
  let tasks = $state<ReturnType<typeof assignment>[]>(untrack(() => selected.map(assignment)));
  let title = $state(untrack(() => brief));
  let saving = $state(false);
  let name = $state('');
  let saved = $state(false);
  let busy = $state(false);
  let issue = $state('');
  const project = $derived(
    (platform.os === 'win32' || platform.os === 'linux') && !platform.worktreeHandoffs
      ? undefined
      : library.project
  );
  const limited = $derived(
    tasks
      .map(
        (t) => library.profiles.find((p) => p.id === find(t.agentId).target.profileId)?.textLimit
      )
      .find(Boolean)
  );
  const valid = $derived(
    tasks.every(
      (t) =>
        t.goal.trim() && library.profiles.some((p) => p.id === find(t.agentId).target.profileId)
    )
  );
  async function save() {
    if (!valid || busy || !name.trim()) return;
    busy = true;
    issue = '';
    try {
      const stages = handoffStages(tasks, library.agents);
      await send('/api/agents', 'POST', {
        action: 'save',
        folder: folder || undefined,
        name,
        slug: 'team-' + crypto.randomUUID().slice(0, 8),
        stages
      });
      saving = false;
      saved = true;
    } catch {
      issue = 'Couldn’t save the steps. Check the name and assignments.';
    } finally {
      busy = false;
    }
  }
  async function launch() {
    if (busy || !valid || (project && limited) || !title.trim() || title.length > 3000) return;
    busy = true;
    issue = '';
    try {
      if (!project) {
        const a = find(tasks[0].agentId);
        const profile = library.profiles.find((p) => p.id === a.target.profileId)!;
        if (
          !(await startChat(
            [title, tasks[0].goal].join('\n\n'),
            'agent:' + a.id,
            { folder: folder || undefined },
            agentChoice(a, profile)
          ))
        )
          return;
      } else {
        await send('/api/agents', 'POST', {
          action: 'handoff',
          revision: library.teamRevision,
          folder,
          parent,
          project,
          title,
          tasks
        });
        void refreshRuns();
      }
      done();
      if (project) await goto(agentsLink(folder, 'activity'));
    } catch {
      issue = 'Couldn’t start. Reopen the plan to check the team, folder and access settings.';
    } finally {
      busy = false;
    }
  }
</script>

<WorkflowDialog title="Hand off the plan" {close} locked={busy}>
  <div class="space-y-4 p-5">
    <label class="block font-medium">
      Plan to share<textarea
        rows="4"
        class="field mt-2 w-full resize-y px-3 py-2 font-normal"
        bind:value={title}
        disabled={busy}
        placeholder="What should the team do?"></textarea>
    </label>
    {#if title.length > 3000}<p class="text-small text-status-danger-label">
        Shorten the plan to 3,000 characters before starting.
      </p>{/if}
    <ol class="space-y-3">
      {#each tasks as t, i}
        {@const a = find(t.agentId)}
        <li class="flex items-start gap-3">
          <AgentFace agent={a} size={38} />
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center justify-between gap-1">
              <strong class="wrap-anywhere">{a.name} · {roleLabel(a)}</strong>
              <span class="text-small text-content-secondary">
                {AI_NAME[a.target.cli]} · {library.profiles.find((p) => p.id === a.target.profileId)
                  ?.label || 'Unavailable'}{#if !project}
                  · {a.target.mode === 'plan' ? 'Plan' : 'Ask me'}{/if}
              </span>
              {#if project && supportsAuto(a.target.cli)}
                <Dropdown
                  label={'Mode for ' + a.name}
                  options={modes.filter((m) => library.canElevate || !faster(m.value))}
                  bind:value={t.mode}
                  disabled={busy}
                />
              {:else if project}
                <span class="text-small text-content-secondary">Provider defaults</span>
              {/if}
            </div>
            <textarea
              class="field mt-1.5 w-full resize-y px-3 py-2 text-small"
              rows="2"
              maxlength="3000"
              aria-label={'Assignment for ' + a.name}
              bind:value={t.goal}
              disabled={busy || saved}></textarea>
          </div>
          {#if tasks.length > 1 && !saved}<Button
              size="sm"
              variant="quiet"
              disabled={busy}
              aria-label={'Remove ' + a.name}
              onclick={() => tasks.splice(i, 1)}
            >
              <Icon name="x" />
            </Button>{/if}
        </li>
      {/each}
    </ol>
    {#if project}
      {#each reworkNotes(handoffStages(tasks, library.agents)) as note}
        <p class="text-small text-content-secondary">{note}</p>
      {/each}
      {#if tasks.some((t) => faster(t.mode))}
        <p class="text-small text-content-secondary">
          These steps use Developer Mode. Auto can let your provider edit files and run commands
          without asking.
        </p>
      {/if}
    {/if}
    {#if project && tasks.length < 20 && !saved && !busy}
      <Dropdown
        label="Next agent"
        value=""
        options={[
          { value: '', label: '+ Add next step' },
          ...library.agents.map((a) => ({ value: a.id, label: a.name + ' · ' + roleLabel(a) }))
        ]}
        onchange={(v) => {
          if (v) tasks.push(assignment(find(v)));
        }}
      />
    {/if}
    <details class="rounded-12 bg-surface-inset p-3 text-small text-content-secondary">
      <summary class="cursor-pointer font-medium">What gets shared?</summary>
      <p class="mt-2">
        Each agent receives this plan, their assignment and their instructions. {project
          ? 'They work in order on one new worktree for ' +
            project +
            '. Later steps can see earlier results. The last step stops for review.'
          : platform.worktreeHandoffs
            ? 'This starts a separate chat with the agent. Choose a folder with a project to run multiple steps.'
            : 'This starts a separate chat with the agent.'}
      </p>
      {#each tasks as t}<p class="mt-2 whitespace-pre-wrap wrap-anywhere">
          <strong>{find(t.agentId).name}</strong> · {agentInstructions(
            find(t.agentId),
            library.notes?.[t.agentId]
          )}
        </p>{/each}
    </details>
    {#if !valid}<p class="text-small text-status-danger-label">
        Choose available profiles and fill in every assignment.
      </p>{/if}
    {#if limited && !saving}
      <p class="text-small text-content-secondary" role="status">
        {#if project}A project handoff needs full text for every assigned profile.{:else}The agent
          can only see the plan and this assignment. Its instructions and chat history are off.{/if}
        <a
          class="text-accent-label whitespace-nowrap underline underline-offset-2"
          href={'/settings#' + limited}
        >
          Review access
        </a>
      </p>
    {/if}
    {#if issue}<p role="alert" class="text-small text-status-danger-label">{issue}</p>{/if}
    {#if saving}
      <label class="block">
        Workflow name<input
          class="field mt-2 w-full px-3 py-2"
          bind:value={name}
          maxlength="100"
          disabled={busy}
        />
      </label>
      <p class="text-small text-content-secondary">
        Only the agents and assignments are saved. The plan stays in this chat.
      </p>
      <div class="flex justify-end gap-2">
        <Button variant="quiet" disabled={busy} onclick={() => (saving = false)}>
          Cancel
        </Button><Button disabled={!name.trim()} {busy} onclick={save}>Save workflow</Button>
      </div>
    {:else}
      <div class="flex flex-wrap items-center justify-between gap-2">
        {#if saved}<span role="status">Workflow saved</span>{:else}<Button
            variant="quiet"
            size="sm"
            disabled={!valid || busy}
            onclick={() => (saving = true)}
          >
            <Icon name="flow" />Save as workflow
          </Button>{/if}
        <Button
          class="max-w-full"
          disabled={!valid || !!(project && limited) || !title.trim() || title.length > 3000}
          {busy}
          onclick={launch}
        >
          <span class="truncate">Start with {find(tasks[0].agentId).name}</span><Icon
            name="arrow-right"
          />
        </Button>
      </div>
    {/if}
  </div>
</WorkflowDialog>
