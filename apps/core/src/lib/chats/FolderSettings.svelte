<script lang="ts">
  import { projectPath, projectSlug } from './projects.ts';
  import TeamLogins from './TeamLogins.svelte';
  import ProjectConfig from './ProjectConfig.svelte';
  import { library as projects, refreshProjects } from './projects.svelte.ts';
  import Connections from './Connections.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { onMount, untrack } from 'svelte';
  import { get, send, Refused } from '#lib/api.ts';
  import CheckoutSettings from './CheckoutSettings.svelte';
  import type { CheckoutSetup } from './models.ts';
  import CliAccess from './CliAccess.svelte';
  import DevelopmentSettings from './DevelopmentSettings.svelte';
  import { asSetup, launchFiles, setupProblem, type Setup } from './development.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import DeveloperReview from './DeveloperReview.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { AI_NAME } from './progress.ts';
  import { chatsWord, folders, moveChats, type ChatFolder } from './folders.svelte.ts';
  import {
    developerApproval,
    defaultEfforts,
    withPin,
    modes,
    chatModes,
    supportsAuto,
    type ChatMode,
    modelOf,
    reasoningOf,
    type ChatModels,
    type ChatProfile,
    type FolderDefaults
  } from './models.ts';

  let {
    folder,
    openDevelopment = false,
    returnToWorkflow = false,
    defaults,
    ids,
    done,
    dirty = $bindable(false),
    busy = $bindable(false),
    close
  }: {
    folder: ChatFolder;
    openDevelopment?: boolean;
    returnToWorkflow?: boolean;
    defaults: FolderDefaults & {
      developerStale?: boolean;
      inherited?: { name: string; project: string; isolated: boolean };
    };
    ids?: string[];
    done?: () => void;
    dirty?: boolean;
    busy?: boolean;
    close: () => void;
  } = $props();
  let archivePreference = $state<{
    enabled: boolean;
    global: boolean;
    permanent: boolean;
    globalPermanent: boolean;
  }>();
  let archiveFailed = $state(false);
  let archiveEnabled = $state(false);
  let visited = $state(false);
  $effect(() => {
    if (tab === 'Development environment') visited = true;
  });
  const initial = untrack(() => defaults);
  let agentNotes = $state<Record<string, string>>({ ...initial.agentNotes });
  let defaultWorkflowId = $state(initial.defaultWorkflowId ?? '');
  let maxConcurrentWorkers = $state(initial.maxConcurrentWorkers);
  let workflows = $state<{ id: string; name: string }[]>([]);
  let specialists = $state<{ id: string; name: string }[]>([]);
  let approvedConnections = $state<string[]>();
  let setup = $state<CheckoutSetup>(
    structuredClone($state.snapshot(initial.checkoutSetup ?? { links: [] }))
  );
  let teamLogins = $state<Record<string, string>>({ ...initial.teamLogins });
  let teamModels = $state<NonNullable<FolderDefaults['teamModels']>>({ ...initial.teamModels });
  let profile = $state(initial.choice?.profile ?? '');
  let model = $state(initial.choice?.override?.model ?? '');
  let effort = $state(initial.choice?.override?.effort ?? '');
  let mode = $state<ChatMode | ''>(initial.choice?.mode ?? '');
  let useMode = $state(false);
  const modeLabel = $derived(modes.find((m) => m.value === mode)?.label);
  let tab = $state<'General' | 'Development environment' | 'CLI access'>(
    untrack(() => openDevelopment) ? 'Development environment' : 'General'
  );
  let nativeFiles = $state<string[]>(initial.nativeFiles ?? []);
  let development = $state<Setup | undefined>(
    initial.development ? asSetup(initial.development) : undefined
  );
  let source = $state(initial.project ?? '');
  const tabs = ['General', 'Development environment', 'CLI access'] as const;
  const enabled = $derived(platform.macDesktop && !ids);
  const canIsolate = $derived(platform.worktreeHandoffs);
  const workSessions = $derived(platform.can('live-commands'));
  let project = $state(initial.project ?? '');
  let checkout = $state(initial.isolated === undefined ? '' : initial.isolated ? 'new' : 'current');
  let globalIsolation = $state<boolean>();
  let connections = $state(
    initial.connectors === undefined ? '' : initial.connectors ? 'profile' : 'off'
  );
  let useConnections = $state(false);
  let useCheckout = $state(false);
  let useAI = $state(false);
  let useModel = $state(false);
  let useEffort = $state(false);
  let useFolder = $state(false);
  let data = $state<ChatModels>();
  const primary = $derived(data?.profiles.find((p) => p.id === data?.primary));
  const active = $derived(profile ? data?.profiles.find((p) => p.id === profile) : primary);
  let resetting = $state(false);
  let confirmDeveloper = $state(false);
  let approveFresh = $state(false);
  let inherit = $state(initial.inheritDeveloper !== false);
  let trusted = $state(
    initial.developer && !initial.developerStale
      ? {
          project: initial.project,
          direct: initial.isolated === false,
          legacy: initial.developer.scope !== 'folder'
        }
      : undefined
  );
  let saved = $state.raw<typeof defaults>(initial);
  const developer = $derived(
    !!trusted &&
      !!profile &&
      (!trusted.legacy || saved.choice?.profile === profile) &&
      trusted.project === project.trim() &&
      (mode === 'auto' || (!mode && !trusted.legacy && !supportsAuto(active?.cli))) &&
      checkout === (trusted.direct ? 'current' : 'new')
  );
  async function enableDeveloper() {
    if (!active || !project.trim()) return;
    confirmDeveloper = false;
    profile = active.id;
    mode = supportsAuto(active.cli) ? 'auto' : '';
    checkout = checkout === 'current' ? 'current' : 'new';
    approveFresh = true;
    trusted = { project: project.trim(), legacy: false, direct: checkout === 'current' };
    await submit('inline');
  }
  let canChooseProject = $state(false);
  let choosing = $state(false);
  let locations = $state<string[]>([]);
  const fingerprint = () =>
    JSON.stringify([
      agentNotes,
      teamLogins,
      teamModels,
      defaultWorkflowId,
      maxConcurrentWorkers,
      profile,
      model,
      effort,
      mode,
      project,
      checkout,
      connections,
      development,
      nativeFiles,
      setup,
      inherit,
      approveFresh,
      developer
    ]);
  let before = $state(untrack(fingerprint));
  $effect(() => {
    dirty =
      fingerprint() !== before ||
      (!!archivePreference && archiveEnabled !== archivePreference.enabled);
  });
  const section = 'grid min-w-0 gap-3 rounded-14 border border-border-subtle bg-surface-card p-5';
  let failure = $state('');
  const label = (p: ChatProfile) => AI_NAME[p.cli] + (p.label === 'Default' ? '' : ' · ' + p.label);
  const effective = $derived(
    active && modelOf(active, model ? { model, effort: '' } : active.saved)
  );
  const fallback = $derived(
    active && reasoningOf(active, model ? { model, effort: '' } : active.saved)
  );
  const level = (s: string) =>
    s === 'xhigh' ? 'Extra high' : s.charAt(0).toUpperCase() + s.slice(1);
  const apply = $derived(useAI || useFolder || useCheckout || useConnections);
  const box = 'accent-(--color-accent) size-4 shrink-0';
  const row =
    'bg-surface-window text-content-primary flex items-center gap-3 rounded-8 px-3 py-2 text-small';
  onMount(() => {
    void refreshProjects();
    if (!ids)
      void send<{
        enabled: boolean;
        global: boolean;
        permanent: boolean;
        globalPermanent: boolean;
      }>('/api/chats/bulk', 'POST', {
        action: 'archive-preference',
        ids: [],
        scope: 'folder',
        folder: folder.id
      })
        .then((result) => {
          archivePreference = result;
          archiveEnabled = result.enabled;
        })
        .catch(() => (archiveFailed = true));
    if (!ids)
      void get<{ agents: typeof specialists; workflows: typeof workflows }>(
        '/api/agents?library&folder=' + encodeURIComponent(folder.id)
      )
        .then((result) => {
          specialists = result.agents;
          workflows = result.workflows;
        })
        .catch(() => (specialists = []));
    const reloadModels = () =>
      void get<ChatModels>('/api/chat-models')
        .then((v) => (data = v))
        .catch(() => (failure = 'Couldn’t load AI profiles. Close and try again.'));
    reloadModels();
    window.addEventListener('uuli-chat-models', reloadModels);
    if (!ids)
      void get<{ folders: { shown: string }[]; isolated: boolean; canChooseProject: boolean }>(
        '/api/live-writes'
      )
        .then((v) => {
          canChooseProject = v.canChooseProject;
          locations = v.folders.map((f) => f.shown);
          globalIsolation = v.isolated;
        })
        .catch(() => {});
    return () => window.removeEventListener('uuli-chat-models', reloadModels);
  });

  async function browse() {
    if (busy || choosing) return;
    choosing = true;
    const previous = project;
    try {
      const result = await send<{ project?: string | null; message?: string }>(
        '/api/live-writes',
        'POST',
        { chooseProject: true }
      );
      if (project !== previous || result.project === null) return;
      if (result.project) project = result.project;
      failure = result.message ?? '';
    } catch {
      failure = 'Couldn’t open the folder picker. Enter the project path instead.';
    } finally {
      choosing = false;
    }
  }

  function resetDefaults() {
    resetting = false;
    archiveEnabled = false;
    inherit = true;
    approveFresh = false;
    trusted = undefined;
    pickProfile('');
    teamLogins = {};
    teamModels = {};
    development = undefined;
    nativeFiles = [];
    setup = { links: [] };
    visited = false;
    source = '';
    project = '';
    checkout = '';
    connections = '';
    failure = '';
  }

  function pickProfile(value: string) {
    const keep = developer && !trusted?.legacy;
    const next = value ? data?.profiles.find((p) => p.id === value) : primary;
    profile = keep && next ? next.id : value;
    mode = keep && supportsAuto(next?.cli) ? 'auto' : '';
    model = '';
    effort = '';
  }
  function pickModel(value: string) {
    if (value && active) profile = active.id;
    model = value;
    effort = '';
  }
  function pickEffort(value: string) {
    if (value && active && effective) {
      profile = active.id;
      model = effective.id;
    }
    effort = value;
  }
  function pickMode(value: ChatMode | '') {
    if (value && active) profile = active.id;
    mode = value;
  }
  type StartPlan = { kind: 'create' | 'initialize' | 'commit'; revision: string };
  let plan = $state<StartPlan & { path: string; closeAfter: boolean; suggested: boolean }>();
  const isolated = $derived(checkout === 'new' || (!checkout && globalIsolation !== false));

  function confirmStart() {
    if (!plan || busy) return;
    if (plan.suggested) {
      project = plan.path;
      checkout = 'new';
    }
    return submit(plan.closeAfter ? 'save' : 'inline');
  }

  function cancelStart() {
    if (busy) return;
    plan = undefined;
    if (approveFresh) {
      approveFresh = false;
      trusted = undefined;
    }
  }

  async function submit(intent: 'new' | 'check' | 'inline' | 'save' = 'save') {
    if (busy || (!ids && !data)) return;
    busy = true;
    failure = '';
    let prepared = false;
    try {
      if (ids) {
        const selected: FolderDefaults = {};
        if (useFolder) selected.project = project;
        if (useConnections) selected.connectors = connections === 'profile';
        if (useCheckout) selected.isolated = checkout === 'new';
        if (useAI)
          selected.choice = {
            profile,
            ...(useMode && mode ? { mode } : {}),
            ...(useModel && model ? { override: { model, effort: useEffort ? effort : '' } } : {})
          };
        if (
          !(await moveChats(
            ids,
            folder.id,
            apply ? selected : undefined,
            (message) => (failure = message)
          ))
        )
          return;
        done?.();
      } else {
        const next: FolderDefaults = {};
        if (Object.keys(teamLogins).length) next.teamLogins = teamLogins;
        if (Object.keys(teamModels).length) next.teamModels = teamModels;
        const notes = Object.entries(agentNotes).filter(([, v]) => v.trim());
        if (notes.length) next.agentNotes = Object.fromEntries(notes);
        if (defaultWorkflowId) next.defaultWorkflowId = defaultWorkflowId;
        if (maxConcurrentWorkers) next.maxConcurrentWorkers = maxConcurrentWorkers;
        const links = setup.links.map((p) => p.trim()).filter(Boolean);
        const command = setup.command?.trim() || undefined;
        const cargoTarget = setup.cargoTarget?.trim() || undefined;
        const configure =
          developer && checkout === 'new' && (links.length || command || cargoTarget);
        if (project.trim() && (configure || setup.docs)) {
          if (setup.identity && saved.project !== project.trim()) {
            failure =
              'Clear the previous worktree setup and documentation access before changing projects.';
            return;
          }
          next.checkoutSetup = {
            links: configure ? links : [],
            ...(configure ? { command, cargoTarget } : {}),
            docs: !!setup.docs,
            identity: approveFresh && saved.developerStale ? undefined : setup.identity
          };
        }
        if (!inherit) next.inheritDeveloper = false;
        if (development) {
          const d = development;
          if (
            project.trim() !== source ||
            checkout !== 'new' ||
            (connections === 'off' &&
              d.launches.some((l) => l.services.some((s) => s.credentials.length)))
          ) {
            tab = 'Development environment';
            failure =
              'Check the project, isolated worktrees and connected tools, or remove the saved server configurations.';
            return;
          }
          const problem = setupProblem(d);
          if (problem) {
            tab = 'Development environment';
            failure = problem;
            return;
          }
          next.development = d;
          if (developer && !trusted?.legacy) {
            const allowed = launchFiles(d);
            const selected = nativeFiles.filter((f) => allowed.includes(f));
            if (selected.length) next.nativeFiles = selected;
          }
        }
        if (profile)
          next.choice = {
            profile,
            ...(mode ? { mode } : {}),
            ...(model ? { override: { model, effort } } : {})
          };
        // Keep a suggested project out of the editable settings until confirmation.
        const suggested = intent === 'new';
        if (suggested || project.trim())
          next.project = suggested ? projectPath(folder.name) : project.trim();
        if (connections) next.connectors = connections === 'profile';
        if (suggested || checkout) next.isolated = suggested || checkout === 'new';
        const url = '/api/chats/folders/' + encodeURIComponent(folder.id);
        if (
          canIsolate &&
          next.project &&
          (suggested || isolated) &&
          (plan ||
            next.project !== saved.project ||
            (checkout === 'new' && saved.isolated !== true) ||
            approveFresh ||
            suggested ||
            intent === 'check')
        ) {
          const path = next.project;
          const approved = plan?.path === path;
          const result = await send<StartPlan | { problem: string } | { ready: true }>(
            url,
            'POST',
            {
              startProject: true,
              project: path,
              revision: plan?.path === path ? plan.revision : undefined
            }
          );
          plan = undefined;
          if (suggested ? project.trim() !== '' : project.trim() !== path || !isolated) return;
          if ('problem' in result) {
            failure = result.problem;
            return;
          }
          if ('kind' in result) {
            plan = {
              ...result,
              path,
              closeAfter: intent === 'save' || (suggested && returnToWorkflow),
              suggested
            };
            return;
          }
          if (suggested) {
            project = path;
            checkout = 'new';
            failure = 'There’s already a project here. Save to use it or enter a different path.';
            return;
          }
          if (intent === 'check') {
            toast('This project is ready for isolated chats.');
            return;
          }
          if (approved) {
            prepared = true;
            next.isolated = true;
            checkout = 'new';
          }
        }
        const result = await send<FolderDefaults>(url, 'PUT', {
          ...next,
          ...(developer
            ? { developer: developerApproval(saved, approveFresh, approvedConnections) }
            : {})
        });
        if (archivePreference && archiveEnabled !== archivePreference.enabled) {
          await send('/api/chats/bulk', 'POST', {
            action: 'archive-shortcut',
            ids: [],
            scope: 'folder',
            folder: folder.id,
            enabled: archiveEnabled
          });
          archivePreference.enabled = archiveEnabled;
          archivePreference.permanent = false;
        }
        if (intent === 'inline') {
          // Keep the form mounted. Later saves must reuse the server's grant and
          // setup identity, never replay the one-time Developer Mode approval.
          saved = { ...result, inherited: saved.inherited };
          project = result.project ?? '';
          source = project;
          approveFresh = false;
          approvedConnections = undefined;
          trusted = result.developer
            ? {
                project,
                direct: result.isolated === false,
                legacy: result.developer.scope !== 'folder'
              }
            : undefined;
          setup = structuredClone(result.checkoutSetup ?? { links: [] });
          nativeFiles = result.nativeFiles ?? [];
          before = fingerprint();
        }
        if (next.project) void refreshProjects();
        folders.accessRevision++;
        toast(
          prepared ? 'Project ready. New chats will use isolated copies.' : 'Folder settings saved.'
        );
      }
      busy = false;
      dirty = false;
      if (intent === 'save') close();
    } catch (e) {
      plan = undefined;
      if (prepared) {
        failure =
          'The project is ready, but these settings didn’t save. Check them and save again.';
        return;
      }
      failure =
        e instanceof Refused && e.status === 409 && saved.developer
          ? 'Check the project folder. Reopen Folder Settings and enable Developer Mode again.'
          : (setup.docs || setup.command || setup.cargoTarget || setup.links.length) &&
              e instanceof Refused
            ? 'Check the Git project, relative paths and setup command. Reopen Folder Settings if the project moved.'
            : developer && e instanceof Refused && e.status === 400
              ? checkout === 'current'
                ? 'Choose a folder Uuli can read.'
                : 'Choose a Git project for an isolated worktree or select Direct checkout for other folders.'
              : development && !ids
                ? 'Check the project, startup command and selected variables. Refresh the list to see what is available.'
                : e instanceof Refused && e.status === 400 && project.trim()
                  ? 'Enter an existing project folder Uuli can read, or clear the path.'
                  : 'Couldn’t save. Check the folder and AI settings and try again.';
    } finally {
      busy = false;
    }
  }
</script>

{#snippet scope()}
  <p class="text-caption text-content-secondary">
    {#if developer && !ids}Auto lets your AI review commands in this project.
    {:else if mode === 'plan'}
      Inspect and plan without making changes.
    {:else if mode === 'ask'}
      Use existing approvals and ask before granting new access.
    {:else if !workSessions}
      This saved mode requires a work session for project changes. Work sessions are unavailable on
      this computer.
      {#if mode === 'auto'}Auto can still allow public page reads.{/if}
    {:else}
      {#if mode === 'edits'}
        Uuli saves ordinary edits in approved checkouts, even after reading outside sources.
      {:else}
        Uuli can save edits and run sandboxed commands in approved checkouts, even after reading
        outside sources.
      {/if}
      {#if mode === 'auto'}
        Auto adds public web reads and permitted package and Git downloads.
        {#if platform.macDesktop}When asked, Uuli can check out a PR, start an approved service and
          open the preview in your browser.{/if}
        {#if project.trim() && (!ids || useFolder) && ((ids && !useCheckout) || checkout !== 'current')}
          With isolation on, Uuli can start a worktree in the selected project.
        {/if}
      {/if}
      {#if ids}
        Current work sessions get no new checkout permissions.
      {/if}
    {/if}
  </p>
{/snippet}

{#if ids}
  <Confirm
    title={'Move ' + chatsWord(ids.length) + ' to ' + folder.name + '?'}
    confirm={apply ? 'Move and apply' : 'Move only'}
    danger={false}
    {busy}
    onconfirm={submit}
    oncancel={() => {
      if (!busy) close();
    }}
  >
    <div
      class="flex min-w-0 flex-col gap-3 overflow-y-auto text-small"
      style="max-block-size:max(8rem,100dvh - 16rem)"
    >
      <p>
        Choose which settings to apply. Leave everything unchecked to keep the current settings.
      </p>
      {#if profile}
        <label class={row}>
          <input
            type="checkbox"
            class={box}
            disabled={!active}
            checked={useAI}
            onchange={(e) => {
              useAI = e.currentTarget.checked;
              if (!useAI) useMode = useModel = useEffort = false;
            }}
          />
          AI · {active ? label(active) : 'Profile unavailable'}
        </label>
        {#if model}
          <label class={row}>
            <input
              type="checkbox"
              class={box}
              disabled={!active}
              checked={useAI && useModel}
              onchange={(e) => {
                useModel = e.currentTarget.checked;
                if (useModel) useAI = true;
                else useEffort = false;
              }}
            />
            Model · {model}
          </label>
          {#if effort}
            <label class={row}>
              <input
                type="checkbox"
                class={box}
                disabled={!active}
                checked={useAI && useModel && useEffort}
                onchange={(e) => {
                  useEffort = e.currentTarget.checked;
                  if (useEffort) useAI = useModel = true;
                }}
              />
              Reasoning · {level(effort)}
            </label>
          {/if}
        {/if}
        {#if mode}
          <label class={row}>
            <input
              type="checkbox"
              class={box}
              disabled={!active}
              checked={useAI && useMode}
              onchange={(e) => {
                useMode = e.currentTarget.checked;
                if (useMode) useAI = true;
              }}
            />
            Mode · {modeLabel}
          </label>
          {#if useMode}
            {@render scope()}
          {/if}
        {/if}
        <p class="text-caption">
          Choosing a model or mode also selects its AI. Switching profiles resets the chat’s model
          and mode.
        </p>
      {/if}
      {#if project}
        <label class={row}>
          <input type="checkbox" class={box} bind:checked={useFolder} />
          <span class="wrap-anywhere">Project folder · {project}</span>
        </label>
      {/if}
      {#if connections}
        <label class={row}>
          <input type="checkbox" class={box} bind:checked={useConnections} />
          Connected tools in work sessions · {connections === 'profile'
            ? 'Use profile settings'
            : 'Off'}
        </label>
      {/if}
      {#if checkout && workSessions}
        <label class={row}>
          <input type="checkbox" class={box} bind:checked={useCheckout} />
          Work sessions · {checkout === 'new' ? 'Isolated worktree' : 'Current checkout'}
        </label>
      {/if}
      {#if saved.development}<p class="text-caption">
          Isolated previews for this project use the destination folder’s setup. Private variables
          need approval.
        </p>{/if}

      {#if failure}<p role="alert" class="text-status-danger-label">{failure}</p>{/if}
    </div>
  </Confirm>
{:else}
  <div class="@container flex h-full min-h-0 flex-col text-small text-content-secondary">
    <header class="border-b border-border-subtle pt-5 px-5 @2xl:px-9">
      <div class="mx-auto max-w-[68rem]">
        <div
          class="flex items-center gap-2 text-caption font-medium text-content-muted max-sm:ps-7"
        >
          <Icon name="folder" size={15} />Folder settings
        </div>
        <h1 class="mt-1 mb-4 text-xl font-semibold text-content-primary wrap-anywhere">
          {folder.name}
        </h1>
        {#if enabled}
          <div class="flex gap-4 @lg:gap-5 overflow-x-auto whitespace-nowrap">
            {#each tabs as label}
              <button
                type="button"
                class="pb-3 border-b-2 font-medium {tab === label
                  ? 'border-accent text-accent-label'
                  : 'border-transparent hover:text-content-primary'}"
                aria-pressed={tab === label}
                onclick={() => {
                  tab = label;
                  failure = '';
                }}
              >
                {label}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </header>
    <div inert={busy} class="min-h-0 flex-1 overflow-y-auto px-5 @2xl:px-9 py-6">
      <div class="mx-auto max-w-[68rem]">
        {#if data}
          <div hidden={tab !== 'General'}>
            <p class="mb-5">
              {#if returnToWorkflow}Choose a Git project or select New project. Saving returns you
                to the workflow for review.
              {:else}New chats use these defaults. Existing chats keep their settings.{/if}
            </p>
            {#if specialists.length}
              <details class="mb-5">
                <summary class="cursor-pointer text-accent-label">
                  {workSessions
                    ? 'Workflow and agent notes for this folder'
                    : 'Agent notes for this folder'}
                </summary>
                {#if workSessions}
                  <label class="grid gap-2 py-2">
                    Default workflow
                    <Dropdown
                      bind:value={defaultWorkflowId}
                      label="Default workflow"
                      options={[
                        { value: '', label: 'Choose at launch' },
                        ...workflows.map((w) => ({ value: w.id, label: w.name }))
                      ]}
                    />
                  </label>
                  <label>
                    Concurrent workers <input
                      type="number"
                      min="1"
                      max="16"
                      placeholder="3"
                      bind:value={maxConcurrentWorkers}
                    />
                  </label>
                {/if}
                {#each specialists as specialist (specialist.id)}
                  <label class="grid gap-1 mt-3">
                    {specialist.name}
                    <textarea
                      class="bg-surface-inset rounded-8 p-2"
                      rows="2"
                      maxlength="8000"
                      bind:value={agentNotes[specialist.id]}></textarea>
                  </label>
                {/each}
              </details>
            {/if}
            <div class="grid items-start gap-5 @3xl:grid-cols-2">
              <section class={section}>
                <h2 class="font-semibold text-base text-content-primary">
                  {workSessions ? 'Project & work sessions' : 'Project'}
                </h2>
                <div class="flex flex-col gap-2">
                  <div class="flex items-end gap-2">
                    <label class="flex min-w-0 flex-1 flex-col gap-1">
                      Project folder
                      <input
                        class="field text-content-primary h-8 min-w-0 px-2.5"
                        placeholder="Use Uuli’s default"
                        bind:value={project}
                        autocomplete="off"
                        spellcheck="false"
                      />
                    </label>
                    {#if canChooseProject}
                      <Button
                        variant="secondary"
                        class="h-8! text-small!"
                        busy={choosing}
                        disabled={busy}
                        onclick={browse}
                        aria-label="Browse for project folder"
                      >
                        <Icon name="folder" size={16} />Browse…
                      </Button>
                    {/if}
                  </div>
                  {#if canIsolate && !project.trim() && projectSlug(folder.name)}
                    <Button
                      variant="secondary"
                      size="sm"
                      class="self-start"
                      disabled={busy || choosing}
                      onclick={() => submit('new')}
                    >
                      <Icon name="plus" size={15} />New project
                    </Button>
                  {:else if canIsolate && project.trim() && isolated && !dirty}
                    <Button
                      variant="quiet"
                      size="sm"
                      class="self-start"
                      disabled={busy || choosing}
                      onclick={() => submit('check')}
                    >
                      Check project setup
                    </Button>
                  {/if}
                  {#if projects.projects.length}<Dropdown
                      label="Choose a project"
                      value=""
                      onchange={(v) => {
                        project = v;
                      }}
                      options={projects.projects.map((p) => ({
                        value: p.path,
                        label: p.name + ' · ' + p.path
                      }))}
                    />{/if}
                  {#if !ids}{#each projects.projects.filter((p) => p.path === project) as linked (linked.id)}<ProjectConfig
                        path={project}
                        name={linked.name}
                        ondone={refreshProjects}
                      />{/each}{/if}
                  {#if locations.length}
                    <Dropdown
                      label="Choose a saved folder"
                      value=""
                      onchange={(v) => (project = v)}
                      options={[
                        { value: '', label: 'Choose a saved folder…' },
                        ...locations.map((v) => ({ value: v, label: v }))
                      ]}
                    />
                  {/if}
                  <p class="text-caption">
                    {#if canIsolate && isolated}
                      Enter a new path or choose an existing folder. Uuli will ask before creating
                      anything.
                    {:else}
                      Leave blank to use Uuli’s default. File access settings still apply.
                    {/if}
                  </p>
                </div>
                {@render developerPanel()}
                {#snippet sessionSettings()}
                  <div class="flex flex-col gap-1">
                    <span>Work sessions</span>
                    <Dropdown
                      label="Work sessions"
                      value={checkout}
                      onchange={(v) => (checkout = v)}
                      options={[
                        {
                          value: '',
                          label:
                            globalIsolation === undefined
                              ? 'Uuli default'
                              : 'Uuli default · ' +
                                (globalIsolation ? 'Isolated worktree' : 'Current checkout')
                        },
                        { value: 'current', label: 'Direct checkout' },
                        { value: 'new', label: 'Isolated worktree' }
                      ]}
                    />
                    <p class="text-caption">
                      An isolated worktree gives each chat its own Git branch. Direct checkout
                      shares files across chats and works with or without Git.
                    </p>
                    {#if workSessions}<span class="mt-2">Connected tools during work</span>
                      <Dropdown
                        label="Connected tools during work"
                        value={connections}
                        onchange={(v) => (connections = v)}
                        options={[
                          { value: '', label: 'Uuli default · Use profile settings' },
                          { value: 'profile', label: 'Use profile settings' },
                          { value: 'off', label: 'Off during work sessions' }
                        ]}
                      />
                      <p class="text-caption">
                        Applies to new sessions. Your saved tool permissions stay intact.
                      </p>{/if}
                  </div>
                {/snippet}
                {#if workSessions && developer}
                  <details>
                    <summary class="cursor-pointer font-medium text-accent-label mb-2">
                      Advanced work session settings
                    </summary>
                    {@render sessionSettings()}
                  </details>
                {:else if canIsolate}
                  {@render sessionSettings()}
                {/if}
                {#if enabled && project.trim()}
                  <CheckoutSettings
                    id={folder.id}
                    selectedProject={project.trim()}
                    project={project.trim() === saved.project ? saved.project : undefined}
                    trusted={developer && checkout === 'new'}
                    bind:setup
                    {busy}
                  />
                {/if}
              </section>
              <section class={'@container ' + section}>
                <Connections folder={folder.id} />
              </section>
              <section class={'@container ' + section}>
                <h2 class="font-semibold text-base text-content-primary">AI &amp; permissions</h2>
                <div class="grid items-center @sm:grid-cols-[7rem_minmax(0,1fr)] gap-x-2 gap-y-3">
                  <span>AI profile</span>
                  <Dropdown
                    label="AI profile"
                    value={profile}
                    onchange={pickProfile}
                    options={[
                      {
                        value: '',
                        label: primary ? 'Uuli default · ' + label(primary) : 'Uuli default'
                      },
                      ...data.profiles.map((p) => ({ value: p.id, label: label(p) })),
                      ...(profile && !active
                        ? [{ value: profile, label: 'Unavailable profile', disabled: true }]
                        : [])
                    ]}
                  />
                  {#if active}
                    <span>Model</span>
                    <Dropdown
                      label="Model"
                      value={model}
                      onchange={pickModel}
                      options={[
                        {
                          value: '',
                          label:
                            'Default' +
                            (modelOf(active, active.saved)
                              ? ' · ' +
                                (modelOf(active, active.saved)?.label ??
                                  modelOf(active, active.saved)?.id)
                              : '')
                        },
                        ...withPin(
                          active.models.map((m) => ({ value: m.id, label: m.label ?? m.id })),
                          model,
                          active.discovery === 'offline'
                        )
                      ]}
                    />
                    {#if effective?.efforts.length || effort}
                      <span>Reasoning</span>
                      <Dropdown
                        label="Reasoning level"
                        value={effort}
                        onchange={pickEffort}
                        options={[
                          {
                            value: '',
                            label: fallback ? 'Default · ' + level(fallback) : 'Model default'
                          },
                          ...withPin(
                            (effective ? defaultEfforts(effective) : []).map((v) => ({
                              value: v,
                              label: level(v)
                            })),
                            effort
                          )
                        ]}
                      />
                    {/if}
                    {#if supportsAuto(active.cli)}
                      <span>Mode</span>
                      <Dropdown
                        label="Chat mode"
                        value={mode}
                        onchange={pickMode}
                        options={[
                          { value: '', label: 'Uuli default · Ask me' },
                          ...chatModes(workSessions, mode)
                        ]}
                      />
                    {/if}
                  {/if}
                </div>
                {#if mode && active}
                  {@render scope()}
                {/if}
                <TeamLogins models={data} bind:value={teamLogins} bind:choices={teamModels} />
                {#if (profile && !active) || (model && !effective)}
                  <p class="text-status-danger-label">
                    This selection is unavailable. Choose another AI or model.
                  </p>
                {/if}
              </section>
            </div>
          </div>
          {#snippet developerPanel()}
            {#if enabled}
              <section
                class={tab === 'General'
                  ? 'grid gap-3 border-y border-border-subtle py-4'
                  : section + ' mb-5'}
              >
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="grid min-w-0 flex-1 basis-72 gap-1">
                    <h2 class="text-base font-semibold text-content-primary">Developer Mode</h2>
                    {#if developer}
                      <p class="text-small">
                        {approveFresh
                          ? 'Pending save'
                          : trusted?.legacy
                            ? 'On for one profile. Review access to use it across this folder.'
                            : 'On for this folder'} · {mode === 'auto'
                          ? 'Auto'
                          : 'Auto where supported'} · {checkout === 'current'
                          ? 'Direct checkout'
                          : 'Isolated worktrees'}
                      </p>
                    {:else if saved.developerStale && saved.project === project.trim()}
                      <p class="text-small text-status-caution-label">
                        Uuli can’t verify the previous approval. Check the project folder, then
                        enable Developer Mode again.
                      </p>
                    {:else if !project.trim()}
                      <p class="text-small">
                        Off. Choose or create a project first. Auto in a chat doesn’t enable
                        Developer Mode for the folder.
                      </p>
                    {:else}
                      <p class="text-small">
                        Off. By default, commands run in Uuli’s sandbox. Enable your AI’s own tools
                        for edits, tests and Git. Uuli manages context, worktrees and previews.
                      </p>
                    {/if}
                  </div>
                  {#if developer && trusted?.legacy}
                    <Button
                      variant="secondary"
                      disabled={busy || choosing || !active}
                      onclick={() => (confirmDeveloper = true)}
                    >
                      Enable for folder
                    </Button>
                  {/if}
                  <Button
                    variant="secondary"
                    disabled={busy || choosing || (!developer && (!project.trim() || !active))}
                    onclick={() => {
                      if (developer) {
                        approveFresh = false;
                        trusted = undefined;
                        if (folder.parent_id) inherit = false;
                      } else confirmDeveloper = true;
                    }}
                  >
                    {developer ? 'Turn off' : 'Enable Developer Mode'}
                  </Button>
                </div>
                {#if folder.parent_id && !developer}
                  <label class="flex items-center gap-2 text-small">
                    <input type="checkbox" bind:checked={inherit} disabled={busy} />
                    Inherit Developer Mode from the parent folder for the same project and checkout
                  </label>
                  {#if inherit && saved.inherited}
                    <p class="text-caption wrap-anywhere">
                      Parent folder {saved.inherited.name} uses {saved.inherited.isolated
                        ? 'an isolated worktree'
                        : 'direct checkout'} in {saved.inherited.project}. A different project,
                      checkout or explicit chat mode takes precedence.
                    </p>
                  {/if}
                {/if}
                {#if developer}
                  <p class="text-caption">
                    {#if !supportsAuto(active?.cli)}This profile supports managed work only. Choose
                      Codex or Claude for native tools.
                    {:else}Native tools · {connections === 'off'
                        ? 'Uuli connections off. Provider settings still apply'
                        : 'Connected tools follow profile settings'}.{/if} Preview servers keep their
                    own launch permissions.
                  </p>
                {:else if saved.developer && !saved.developerStale}
                  <p class="text-caption">
                    Save to remove remembered access. Review chat defaults in General.
                  </p>
                {:else if !project.trim() && !(inherit && saved.inherited)}
                  <p class="text-caption">Choose a project folder in General to get started.</p>
                {:else if !active}
                  <p class="text-caption">Choose an available AI profile in General.</p>
                {/if}
              </section>
            {/if}
          {/snippet}
          {#if tab !== 'General' && tab !== 'CLI access'}{@render developerPanel()}{/if}
          {#if tab === 'General'}
            {#if !ids}
              <section class="mt-5 flex items-start gap-4 border-t border-border-subtle pt-4">
                <div class="flex-1">
                  <h2 class="text-base font-semibold text-content-primary">
                    Skip archive review in this folder
                  </h2>
                  <p class="text-small text-content-secondary mt-1">
                    {#if archiveFailed}Couldn’t load archive settings. Reopen Folder Settings to try
                      again.
                    {:else if archivePreference?.globalPermanent}<span
                        class="text-status-danger-label"
                      >
                        Global permanently deletes worktree files without confirmation. Turn it off
                        in Settings → Manage worktrees.
                      </span>
                    {:else if archivePreference?.global}Global is on. Turn it off in Settings →
                      Manage worktrees to use folder preferences.
                    {:else if archivePreference?.permanent && archiveEnabled}<span
                        class="text-status-danger-label"
                      >
                        Archiving permanently deletes worktree files, including ignored files and
                        uncommitted edits, without confirmation.
                      </span>
                    {:else}Stop work and move worktree files to {platform.words.trash}, including
                      uncommitted edits and ignored files. Subfolders have their own settings.{/if}
                  </p>
                </div>
                <Toggle
                  label="Skip archive review in this folder"
                  checked={archivePreference?.global || archiveEnabled}
                  disabled={busy || !archivePreference || archivePreference.global}
                  onchange={(value) => (archiveEnabled = value)}
                />
              </section>
            {/if}
            <div class="mt-5">
              <button
                type="button"
                class="text-accent-label justify-self-start font-medium hover:underline"
                disabled={busy || choosing}
                onclick={() => (resetting = true)}
              >
                Reset to Defaults
              </button>
            </div>
          {/if}
          {#if enabled}
            {#if tab === 'CLI access'}
              {#key folder.id}<CliAccess
                  {folder}
                  project={saved.project === project ? project : ''}
                  developerIdentity={developer &&
                  !approveFresh &&
                  saved.developer?.scope === 'folder' &&
                  saved.project === project &&
                  (checkout === 'current') === (saved.isolated === false)
                    ? saved.developer.identity
                    : undefined}
                  onConnections={(keys) => (approvedConnections = keys)}
                  connected={connections !== 'off'}
                />{/key}
            {/if}
            <div hidden={tab !== 'Development environment'}>
              {#if visited || tab === 'Development environment'}
                <DevelopmentSettings
                  id={folder.id}
                  project={project.trim()}
                  bind:development
                  bind:nativeFiles
                  allowNativeFiles={developer && !trusted?.legacy}
                  bind:source
                  bind:checkout
                  {globalIsolation}
                  {developer}
                  connected={connections !== 'off'}
                  general={() => (tab = 'General')}
                />
              {/if}
            </div>
          {/if}
        {:else if !failure}<p role="status">Loading settings…</p>{/if}
      </div>
    </div>
    <footer class="border-t border-border-subtle px-5 @2xl:px-9 py-4">
      <div class="mx-auto flex max-w-[68rem] items-center gap-3 flex-wrap">
        {#if failure}<p role="alert" class="flex-1 text-status-danger-label">{failure}</p>
        {:else if dirty}<p class="text-caption text-content-muted">Unsaved changes</p>{/if}
        <div class="ms-auto flex gap-2">
          <Button variant="quiet" disabled={busy} onclick={close}>
            {dirty ? 'Cancel' : returnToWorkflow ? 'Back to workflow' : 'Back'}
          </Button>
          {#if tab !== 'CLI access' || dirty}<Button
              {busy}
              disabled={!data || !dirty || choosing}
              onclick={() => submit()}
            >
              {returnToWorkflow ? 'Save and return' : 'Save settings'}
            </Button>{/if}
        </div>
      </div>
    </footer>
  </div>
  {#if plan}
    <Confirm
      title={plan.kind === 'create' ? 'Create this project?' : 'Set up isolated chats?'}
      confirm={plan.kind === 'create' ? 'Create and save' : 'Set up and save'}
      danger={false}
      {busy}
      onconfirm={confirmStart}
      oncancel={cancelStart}
    >
      <p class="font-medium wrap-anywhere">{plan.path}</p>
      <p>
        {#if plan.kind === 'create'}Uuli will create the folder and set up Git with an empty first
          commit.
        {:else if plan.kind === 'initialize'}Uuli will set up Git in this folder with an empty first
          commit.
        {:else}Uuli will add an empty first commit to this Git project.{/if}
        Each new chat will get its own working copy.
      </p>
      <p>Everything stays on this computer.</p>
    </Confirm>
  {/if}
  {#if confirmDeveloper && active}
    <DeveloperReview
      project={project.trim()}
      direct={checkout === 'current'}
      connectionsOff={connections === 'off'}
      onconfirm={enableDeveloper}
      oncancel={() => (confirmDeveloper = false)}
    >
      {#if saved.developerStale && (setup.links.length || setup.command || setup.cargoTarget || setup.docs)}
        <p>Check the saved worktree setup before approving it for this project.</p>
        {#if setup.command}<code class="wrap-anywhere">{setup.command}</code>{/if}
        {#if setup.links.length}<p class="wrap-anywhere">
            Linked files include {setup.links.join(', ')}.
          </p>{/if}
      {/if}
    </DeveloperReview>
  {/if}
  {#if resetting}
    <Confirm
      title="Reset settings for {folder.name}?"
      confirm="Reset to Defaults"
      onconfirm={resetDefaults}
      oncancel={() => (resetting = false)}
    >
      <p>
        This resets the project path, AI preferences, work session defaults and connected tool
        settings.{#if development || saved.development}
          It also removes this folder’s development launch configurations.{/if}
      </p>
      <p>
        Existing chats, files and saved credentials stay in place. Changes take effect when you save
        settings.
      </p>
    </Confirm>
  {/if}
{/if}
