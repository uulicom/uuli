<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { untrack } from 'svelte';
  import { Refused } from '#lib/api.ts';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { refreshRuns } from '#lib/chats/sidebar-runs.svelte.ts';
  import { AI_NAME } from '#lib/chats/progress.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { projectSlug } from '#lib/chats/projects.ts';
  import LaunchProject from './LaunchProject.svelte';
  import type { LaunchProject as ProjectChoice } from '../server/projects.ts';
  import RunAccess from './RunAccess.svelte';
  import StandIn from './StandIn.svelte';
  import WorkerControls from './WorkerControls.svelte';
  import { answer, BuildRefused } from './permits.svelte.ts';
  import {
    autoForAll,
    profileName,
    reviewedScope,
    reviewIssue,
    sameProfile,
    requiredProfiles,
    workerPick,
    offered
  } from './run-access.ts';
  import type { ChatBatch, PermitAsk, WorkerPick } from './types.ts';

  let { ask, batch }: { ask: PermitAsk; batch: ChatBatch } = $props();
  // Keep extra opt-ins independent of the logins used by assignments.
  let value = $state(
    untrack(
      () =>
        batch.envelope && {
          ...$state.snapshot(batch.envelope),
          approvedProviders: [] as typeof batch.envelope.approvedProviders
        }
    )
  );
  const configurable = $derived(
    batch.tasks.some((t) => t.profileChoices?.length || t.workerChoice)
  );
  let workers = $state(
    untrack(() =>
      batch.tasks.map((task) => {
        const profile = batch.workerProfiles?.find((p) => p.cli === task.cli);
        return task.workerChoice && profile ? workerPick(batch, task, profile.cli) : null;
      })
    )
  );
  const taskTargets = $derived(workers.some(Boolean) ? workers : undefined);
  function changeWorker(i: number, pick: WorkerPick) {
    workers[i] = pick;
    // Fill only unanswered login questions. Every worker remains independently editable.
    if (pick.profileId)
      workers.forEach((other, j) => {
        const task = batch.tasks[j];
        if (
          other?.cli === pick.cli &&
          !other.profileId &&
          (task.cli !== pick.cli ||
            !task.profileChoices ||
            task.profileChoices.some((p) => p.profileId === pick.profileId))
        )
          workers[j] = workerPick(batch, task, pick.cli, pick.profileId);
      });
  }
  let profiles = $state(
    untrack(() =>
      batch.tasks.map((t) =>
        t.profileChoices?.length ? (t.reviewedProfile ?? '') : (t.profileId ?? '')
      )
    )
  );
  let picks = $state<Record<string, string>>({});
  function chooseLogin(i: number, id: string) {
    profiles[i] = id;
    for (const [j, task] of batch.tasks.entries()) {
      if (
        !profiles[j] &&
        task.cli === batch.tasks[i].cli &&
        task.profileChoices?.some((o) => o.profileId === id)
      )
        profiles[j] = id;
    }
  }
  const taskProfiles = $derived(configurable && !taskTargets ? profiles : undefined);
  const setup = $derived(!batch.envelope?.project && (batch.needsProject || batch.offerProject));
  let project = $state<ProjectChoice>();
  let checking = $state(false);
  const checkingDrafts = $derived(checking && !!project && 'name' in project);
  const required = $derived(requiredProfiles(batch, taskProfiles, taskTargets));
  const fast = $derived(
    value?.project && !setup && batch.developer === 'isolated' && !platform.teamProjectIssue
      ? autoForAll(value, required, batch, picks, taskTargets, platform.projectDesktop)
      : undefined
  );
  // Keep extra provider grants separate from the access mode. Only the footer submits this scope.
  let all = $state(untrack(() => !!batch.envelope?.autoForAll));
  const automatic = $derived(all ? fast : undefined);
  const scope = $derived(
    value &&
      (automatic?.scope ??
        reviewedScope(value, required, platform.projectDesktop, batch.previousEnvelope))
  );
  const missing = $derived(
    batch.tasks.some((t, i) =>
      t.workerChoice ? !workers[i]?.profileId : t.profileChoices?.length && !profiles[i]
    )
  );
  const issue = $derived(
    (missing && 'Choose a login in Customize teammates & access.') ||
      (automatic?.groups.some((g) => !g.id) &&
        'Choose a login for each additional provider in Customize teammates & access.') ||
      (workers.some((w) => w && !offered(batch.workerProfiles ?? [], w)) &&
        'Choose an available model and reasoning level.') ||
      ((value?.project || batch.needsProject) && platform.teamProjectIssue) ||
      (project && 'name' in project && !projectSlug(project.name)
        ? 'Enter a project name with letters or numbers.'
        : scope
          ? reviewIssue(scope, batch.tasks.length)
          : 'This proposal has expired. Dismiss it and ask for a new one.')
  );
  const expanding = $derived(!!batch.previousEnvelope);
  const priorProfiles = $derived(batch.previousEnvelope?.approvedProviders ?? []);
  const addingProfiles = $derived(
    expanding && required.some((profile) => !priorProfiles.some((p) => sameProfile(p, profile)))
  );
  const count = $derived(batch.tasks.length);
  let busy = $state(false);
  let showAll = $state(false);
  // Default each reference when it arrives. Keep explicit choices through access and roster edits.
  let fileChoices = $state<Record<number, boolean>>({});
  const shareFiles = $derived(
    batch.references?.flatMap((_, i) => (fileChoices[i] !== false ? [i] : [])) ?? []
  );
  const visible = $derived(
    showAll || configurable || count <= 5 ? batch.tasks : batch.tasks.slice(0, 4)
  );
  let problem = $state('');

  async function reply(allow: boolean) {
    if (busy || (allow && (issue || checkingDrafts))) return;
    problem = '';
    busy = true;
    try {
      const selection =
        allow && scope
          ? {
              envelope: scope,
              taskProfiles,
              taskTargets,
              ...(batch.references?.length && { shareFiles }),
              selected: batch.tasks.map((_, i) => i),
              worktrees: true,
              commands: false,
              autoSave: false
            }
          : undefined;
      await answer(ask, allow, false, undefined, undefined, selection, allow ? project : undefined);
      if (allow) void refreshRuns();
    } catch (error) {
      problem =
        error instanceof BuildRefused
          ? error.message
          : error instanceof Refused && error.status === 409
            ? 'The team or its access changed. Dismiss this proposal and ask for a new one.'
            : 'Couldn’t send your answer. Check Activity before trying again.';
    } finally {
      busy = false;
    }
  }
</script>

<ActionCard
  {busy}
  approval
  icon="people"
  label={expanding ? 'Update team access' : 'Team proposal'}
  title={(batch.title !== batch.tasks[0]?.title && batch.title) ||
    (expanding
      ? 'Review changes to this run'
      : 'Start with ' + count + (count === 1 ? ' teammate' : ' teammates'))}
>
  <fieldset disabled={busy} class="grid gap-2 text-small min-w-0 wrap-anywhere">
    {#if count}
      <div class="grid min-w-0 gap-1">
        {#each visible as t, i}
          {const assigned = $derived(batch.specialists?.[i])}
          {const agent = $derived(
            assigned?.id === t.agentId
              ? assigned
              : batch.specialists?.find((a) => a.id === t.agentId)
          )}
          {const worker = $derived(workers[i])}
          {const picked = $derived(
            worker ?? t.profileChoices?.find((p) => p.profileId === profiles[i])
          )}
          {const original = $derived(agent?.spec ?? (!agent ? batch.providerSpec : undefined))}
          {const spec = $derived(
            picked && original
              ? {
                  ...original,
                  provider: worker?.cli ?? original.provider,
                  model: picked.model,
                  reasoning: picked.effort
                }
              : original
          )}
          {const name = $derived(
            spec ? AI_NAME[spec.provider] : agent?.label.split(' · ')[0] || batch.provider
          )}
          {const target = $derived(
            worker
              ? worker.profileId
                ? worker
                : undefined
              : t.cli && profiles[i]
                ? { cli: t.cli, profileId: profiles[i] }
                : undefined
          )}
          {const profile = $derived(
            target ? profileName(target, batch.providers) : agent?.provider
          )}
          {const known = $derived(target && priorProfiles.some((p) => sameProfile(p, target)))}
          <div
            class="assignment min-w-0 rounded-12 border border-border-subtle bg-surface-page dark:bg-surface-inset/50 transition-colors duration-(--motion-fast) ease-out-soft"
          >
            <details class="group/brief min-w-0">
              <summary
                class="flex cursor-pointer list-none items-center gap-2.5 px-3 py-1.5 rounded-12"
              >
                {#if spec}
                  <WorkerIdentity iconOnly {spec} size={30} />
                {:else}
                  <AgentFace
                    agent={{ id: agent?.id ?? '', name, icon: agent?.icon ?? '' }}
                    size={30}
                  />
                {/if}
                <span class="grid min-w-0 flex-1">
                  <span class="font-semibold truncate" title={t.title}>{t.title}</span>
                  <span class="text-caption text-content-secondary">
                    {[
                      spec ? (picked ? name : profile || name) : name,
                      agent?.specialty ? 'Guest' : null,
                      !worker && (picked?.model ?? spec?.model),
                      !worker && (picked?.effort ?? spec?.reasoning),
                      !spec && !picked && profile !== name ? profile : null
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    {#if addingProfiles && target}
                      ·
                      {#if known}Profile already approved{:else}<span
                          class="font-medium text-accent-label"
                        >
                          Needs profile approval
                        </span>{/if}
                    {/if}
                  </span>
                </span>
                <span
                  class="flex shrink-0 items-center gap-1 font-medium text-caption text-content-secondary transition-colors duration-(--motion-fast) group-hover/brief:text-accent-label group-open/brief:text-accent-label group-focus-within/brief:text-accent-label"
                >
                  Brief
                  <Icon
                    name="chevron-right"
                    size={14}
                    class="transition-transform duration-(--motion-fast) ease-out-soft group-open/brief:rotate-90"
                  />
                </span>
              </summary>
              <div class="grid min-w-0 gap-2 mx-3 mb-3 border-s-2 border-accent-line ps-3">
                <p class="copyable whitespace-pre-wrap">{t.brief}</p>
                {#if agent?.specialty}
                  <StandIn compact {agent} folder={batch.folder} />
                {:else if agent?.instructions}
                  <details>
                    <summary class="cursor-pointer text-accent-label">
                      {name}’s instructions
                    </summary>
                    <p class="copyable mt-2 whitespace-pre-wrap">{agent.instructions}</p>
                  </details>
                {/if}
              </div>
            </details>
          </div>
        {/each}
        {#if count > 5 && !configurable}
          <button
            type="button"
            class="flex items-center justify-center gap-1.5 text-accent-label font-medium p-2.5 rounded-10 hover:bg-surface-card-hover"
            aria-expanded={showAll}
            onclick={() => (showAll = !showAll)}
          >
            {showAll ? 'Show fewer assignments' : 'Show all ' + count + ' assignments'}
            <Icon name="chevron-right" size={16} class={showAll ? '-rotate-90' : 'rotate-90'} />
          </button>
        {/if}
      </div>
    {/if}
    {#if value}
      {#if setup && platform.teamProjectIssue && !batch.needsProject}
        <p class="text-content-secondary">
          {platform.teamProjectIssue} You can still plan without files.
        </p>
      {:else if setup && ask.chat && !platform.teamProjectIssue}
        <LaunchProject {batch} chat={ask.chat} bind:value bind:project bind:checking bind:busy />
      {/if}
      {#if batch.references?.length || batch.sharedFileCount}
        <p class="text-caption text-content-secondary">
          {shareFiles.length} of {batch.references?.length ?? 0} files selected for the team. {#if batch.sharedFileCount}{batch.sharedFileCount}
            already shared.{/if}
        </p>
      {/if}
      <RunAccess
        bind:value
        {required}
        {fast}
        bind:all
        bind:picks
        providers={batch.providers}
        auto={!setup &&
          (batch.developer === 'isolated' || batch.envelope?.posture === 'auto_worktree')}
        previous={batch.previousEnvelope}
      >
        {#snippet customize()}
          {#each batch.tasks as t, i}
            {const worker = $derived(workers[i])}
            {#if worker || t.profileChoices?.length}
              <h4 class="font-medium">{t.title}</h4>
              {#if worker}
                <WorkerControls
                  {batch}
                  task={t}
                  pick={worker}
                  {busy}
                  change={(pick) => changeWorker(i, pick)}
                />
              {:else if t.profileChoices?.length && t.cli}
                {const cli = $derived(t.cli)}
                <div class="flex items-center gap-2 ps-15 pe-3 pb-3">
                  <span class="text-caption text-content-secondary">Profile</span>
                  <Dropdown
                    label={'Profile for ' + t.title}
                    size="sm"
                    value={profiles[i]}
                    onchange={(id) => chooseLogin(i, id)}
                    disabled={busy}
                    options={[
                      { value: '', label: 'Choose a login', disabled: true },
                      ...t.profileChoices.map(({ profileId }) => ({
                        value: profileId,
                        label: profileName({ cli, profileId }, batch.providers)
                      }))
                    ]}
                  />
                </div>
              {/if}
            {/if}
          {/each}
          {#if batch.references?.length || batch.sharedFileCount}
            <section aria-label="Team references" class="grid min-w-0 gap-2">
              <div class="flex items-center justify-between gap-2">
                <h4 class="font-semibold">Team references</h4>
                {#if batch.references?.length}
                  <span class="text-caption text-content-secondary tabular-nums" aria-live="polite">
                    {shareFiles.length} of {batch.references.length} selected
                  </span>
                {/if}
              </div>
              {#if batch.references?.length}
                <div class="flex flex-wrap gap-2 max-h-36 overflow-y-auto">
                  {#each batch.references as file, i}
                    <label
                      class="flex max-w-full items-center gap-2.5 cursor-pointer rounded-10 border border-border-subtle p-2 pe-3 hover:border-border-control has-checked:border-accent-line has-checked:bg-accent-surface has-focus-visible:ring-inset has-focus-visible:ring-2 has-focus-visible:ring-focus-ring transition-colors duration-(--motion-fast)"
                    >
                      <input
                        type="checkbox"
                        class="accent-accent size-4 shrink-0"
                        checked={shareFiles.includes(i)}
                        onchange={(e) => (fileChoices[i] = e.currentTarget.checked)}
                      />
                      {#if file.image && ask.chat}
                        <img
                          class="h-10 w-14 shrink-0 rounded-6 bg-surface-page object-contain"
                          loading="lazy"
                          alt=""
                          src={'/api/chats/' +
                            encodeURIComponent(ask.chat) +
                            '/media/' +
                            encodeURIComponent(file.image)}
                        />
                      {/if}
                      <span class="grid min-w-0">
                        <span class="font-medium">{file.marker.slice(2, -1)}</span>
                        <span class="text-caption text-content-secondary">
                          {file.current ? 'This request' : new Date(file.sent).toLocaleString()}
                        </span>
                      </span>
                    </label>
                  {/each}
                </div>
              {/if}
              <p class="text-caption text-content-secondary">
                Current and future teammates can read selected images and extracted document text.
                {#if batch.sharedFileCount}{batch.sharedFileCount} already shared.{/if}
              </p>
            </section>
          {/if}
        {/snippet}
      </RunAccess>
    {/if}
    {#if issue || problem}<p role="alert" class="text-status-danger-label">
        {issue || problem}
      </p>{/if}
    <div class="action-footer justify-end">
      {#if value}
        <Button {busy} disabled={!!issue || checkingDrafts} onclick={() => reply(true)}>
          {expanding ? 'Approve changes' : 'Approve & start'}<Icon name="arrow-right" size={16} />
        </Button>
      {/if}
      <Button variant="quiet" disabled={busy} onclick={() => reply(false)}>
        {value ? 'Not now' : 'Dismiss'}
      </Button>
    </div>
  </fieldset>
</ActionCard>

<style>
  .assignment:hover {
    border-color: var(--color-border-control);
    background-color: var(--color-surface-card-hover);
  }
  .assignment:has(> details[open]) {
    border-color: var(--color-accent-line);
  }
</style>
