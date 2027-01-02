<script lang="ts">
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import {
    reviewedScope,
    reviewIssue,
    sameProfile,
    initialAccess,
    teamProfiles,
    teamMode
  } from '../permits/run-access.ts';
  import RunAccess from '../permits/RunAccess.svelte';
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
  const project = $derived(library.project);
  let access = $state(
    untrack(() =>
      initialAccess(
        library,
        selected.map((a) => a.target.mode)
      )
    )
  );
  const profiles = $derived(teamProfiles(library.profiles));
  const required = $derived(
    profiles.filter((p) =>
      tasks.some((t) => {
        const target = find(t.agentId).target;
        return sameProfile(p, { cli: target.cli, profileId: target.profileId ?? '' });
      })
    )
  );
  const envelope = $derived(reviewedScope(access, required, platform.projectDesktop));
  const accessIssue = $derived(
    project ? platform.teamProjectIssue || reviewIssue(envelope, tasks.length) : ''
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
    if (
      busy ||
      !valid ||
      accessIssue ||
      (project && limited) ||
      !title.trim() ||
      title.length > 3000
    )
      return;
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
          envelope,
          tasks: tasks.map((t) => ({ ...t, mode: teamMode(envelope) }))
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
  <div class="space-y-3 p-5">
    <label class="block font-medium">
      Plan to share<textarea
        rows="3"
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
        {const a = $derived(find(t.agentId))}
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
          ? 'Uuli coordinates the team from this chat. Later teammates can use earlier results.'
          : !platform.teamProjectIssue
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
    {#if project && !saving}
      <fieldset disabled={busy} class="min-w-0">
        <RunAccess
          bind:value={access}
          {required}
          providers={profiles}
          auto={!!library.canElevate}
        />
      </fieldset>
      {#if accessIssue}<p role="alert" class="text-small text-status-danger-label">
          {accessIssue}
        </p>{/if}
    {/if}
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
    {/if}
  </div>
  {#snippet footer()}
    <div class="shrink-0 border-t border-border-subtle bg-surface-card px-5 py-4">
      {#if saving}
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
            disabled={!valid ||
              !!accessIssue ||
              !!(project && limited) ||
              !title.trim() ||
              title.length > 3000}
            {busy}
            onclick={launch}
          >
            <span class="truncate">
              {project ? 'Approve & start' : 'Start with ' + find(tasks[0].agentId).name}
            </span><Icon name="arrow-right" />
          </Button>
        </div>
      {/if}
    </div>
  {/snippet}
</WorkflowDialog>
