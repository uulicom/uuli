<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Drawer from '#lib/ui/Drawer.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import ProjectIcon from './ProjectIcon.svelte';
  import type { ProjectDiscovery } from './project-discovery.ts';
  import { matchesProject } from './projects.ts';

  let {
    onclose,
    onimport,
    existing
  }: {
    onclose: () => void;
    onimport: (paths: string[]) => Promise<void>;
    existing?: string[];
  } = $props();

  const limit = 50;
  let drawer: ReturnType<typeof Drawer>;
  let loading = $state(true);
  let saving = $state(false);
  let problem = $state('');
  let result = $state<ProjectDiscovery>();
  let known = $state<string[]>([]);
  let query = $state('');
  let checked = $state<string[]>([]);
  let manual = $state('');
  let picker = $state(false);
  let choosing = $state(false);
  let request: AbortController | undefined;
  const available = $derived(
    result?.projects.filter((p) => !(existing ?? known).includes(p.path)) ?? []
  );
  const visible = $derived(
    available.filter((p) => matchesProject(query, p.name, p.path, ...p.providers))
  );
  const selected = $derived([
    ...new Set([
      ...available.filter((p) => checked.includes(p.path)).map((p) => p.path),
      ...(manual.trim() ? [manual.trim()] : [])
    ])
  ]);
  const visibleSelected = $derived(visible.filter((p) => checked.includes(p.path)).length);
  const toAdd = $derived(
    Math.max(0, Math.min(limit - selected.length, visible.length - visibleSelected))
  );
  const clear = $derived(!toAdd && visibleSelected > 0);

  async function load() {
    loading = true;
    problem = '';
    const ctrl = new AbortController();
    request = ctrl;
    try {
      const [found, library, options] = await Promise.all([
        send<ProjectDiscovery>('/api/projects/discover', 'POST', {}, undefined, ctrl.signal),
        existing ? undefined : get<{ projects: { path: string }[] }>('/api/projects'),
        get<{ canChooseProject: boolean }>('/api/live-writes').catch(() => null)
      ]);
      result = found;
      known = library?.projects.map((p) => p.path) ?? [];
      picker = !!options?.canChooseProject;
    } catch {
      if (!ctrl.signal.aborted) problem = 'Couldn’t check your recent AI sessions. Try again.';
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
    return () => request?.abort();
  });

  function selectLabel() {
    if (clear) return query.trim() ? 'Clear matches' : 'Clear selection';
    if (!toAdd) return 'Selection full';
    if (toAdd < visible.length - visibleSelected) return 'Select ' + toAdd;
    return query.trim() ? 'Select matches' : 'Select all';
  }

  function toggle() {
    if (clear) checked = checked.filter((path) => !visible.some((p) => p.path === path));
    else
      checked = [
        ...checked,
        ...visible
          .filter((p) => !checked.includes(p.path))
          .slice(0, toAdd)
          .map((p) => p.path)
      ];
  }

  function check(path: string) {
    if (checked.includes(path)) checked = checked.filter((p) => p !== path);
    else if (selected.length < limit) checked = [...checked, path];
  }

  async function browse() {
    choosing = true;
    problem = '';
    try {
      const answer = await send<{ project?: string | null; message?: string }>(
        '/api/live-writes',
        'POST',
        { chooseProject: true }
      );
      if (answer.project) manual = answer.project;
      if (answer.message) problem = answer.message;
    } catch {
      problem = 'Couldn’t open the folder picker. Enter its path instead.';
    } finally {
      choosing = false;
    }
  }

  async function add() {
    if (!selected.length || saving || choosing || selected.length > limit) return;
    saving = true;
    problem = '';
    try {
      await onimport([...selected]);
      await drawer.close();
    } catch {
      problem =
        'Couldn’t add these projects. Check the folders still exist and Uuli can read them.';
    } finally {
      saving = false;
    }
  }
</script>

<Drawer
  bind:this={drawer}
  title="Pick up where you left off"
  eyebrow="Projects · Find on computer"
  {onclose}
  locked={saving || choosing}
>
  {#if loading}
    <p role="status" class="text-content-secondary">
      Checking recent AI sessions for working folders…
    </p>
  {:else if result}
    {#if result.status === 'disabled'}
      <p class="text-content-secondary">
        To find projects from your AI sessions, allow AI session history and file access in
        Settings.
      </p>
    {:else if result.status === 'unavailable'}
      <p class="text-content-secondary">This copy of Uuli can’t open your local AI profiles.</p>
    {:else if available.length}
      <p class="text-content-secondary">
        Choose working folders from recent AI sessions. Each folder appears once, even if you used
        several providers.
      </p>
      {#if available.length > 5}
        <label class="field mt-4 flex items-center gap-2 px-3">
          <Icon name="search" size={16} />
          <input
            type="search"
            aria-label="Filter projects"
            placeholder="Filter by name, path or provider"
            class="min-w-0 flex-1 bg-transparent"
            bind:value={query}
          />
        </label>
      {/if}
      <div class="mt-4 flex items-center justify-between gap-2">
        <span class="text-small font-medium text-content-secondary" aria-live="polite">
          {visible.length}
          {visible.length === 1 ? 'folder' : 'folders'}
        </span>
        {#if visible.length}
          <Button
            variant="quiet"
            size="sm"
            disabled={saving || (!clear && !toAdd)}
            onclick={toggle}
          >
            {selectLabel()}
          </Button>
        {/if}
      </div>
      <div class="mt-1 divide-y divide-border-subtle">
        {#each visible as project (project.path)}
          <label
            class="flex cursor-pointer items-center gap-3 rounded-8 px-2 py-3 hover:bg-surface-card-hover"
          >
            <input
              class="size-4 shrink-0 accent-(--color-accent)"
              type="checkbox"
              checked={checked.includes(project.path)}
              onchange={() => check(project.path)}
              disabled={saving || (selected.length >= limit && !checked.includes(project.path))}
            />
            <ProjectIcon name={project.name} size={36} />
            <span class="min-w-0 wrap-anywhere">
              <span class="block font-semibold">{project.name}</span>
              <span class="mt-0.5 block font-mono text-caption text-content-secondary" dir="auto">
                {project.path}
              </span>
              <span class="mt-1 block text-small text-content-muted">
                {project.providers.join(' · ')}
              </span>
            </span>
          </label>
        {:else}
          <p class="py-4 text-small text-content-muted">No folder matches that search.</p>
        {/each}
      </div>
    {:else}
      <p class="text-content-secondary">
        {result.projects.length
          ? 'You’ve already added the working folders Uuli found.'
          : 'No verified working folders found in recent AI sessions.'}
      </p>
    {/if}

    <details
      class="mt-5 rounded-12 border border-border-subtle bg-surface-inset p-4"
      open={available.length === 0 || !!manual}
    >
      <summary class="cursor-pointer font-semibold">
        {result.manual.length
          ? 'Choose a folder for ' + result.manual.join(' or ')
          : 'Add a folder manually'}
      </summary>
      {#if result.manual.length}
        <p class="mt-2 text-small text-content-secondary">
          These sessions don’t identify a working folder. Only the folder you choose will be linked.
        </p>
      {/if}
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <input
          aria-label="Working folder path"
          class="field min-w-0 flex-1 px-3 py-2 font-mono text-small"
          placeholder="Full folder path"
          bind:value={manual}
          disabled={saving || choosing}
        />
        {#if picker}<Button
            size="sm"
            variant="secondary"
            busy={choosing}
            disabled={saving}
            onclick={browse}
          >
            <Icon name="folder" size={15} /> Browse…
          </Button>{/if}
      </div>
    </details>
  {:else}
    <Button variant="secondary" onclick={load}>Try again</Button>
  {/if}
  {#snippet footer()}
    {#if problem}<p role="alert" class="mb-2 text-small text-status-danger-label">{problem}</p>{/if}
    <p class="mb-3 text-small text-content-secondary">
      Files stay in place. Adding a project won’t copy chats, enable Developer Mode or change
      permissions.
    </p>
    {#if selected.length >= limit}<p class="mb-2 text-small text-content-secondary">
        Add up to {limit} projects at a time.
      </p>{/if}
    <div class="flex flex-wrap items-center justify-between gap-2">
      <Button variant="quiet" disabled={saving || choosing} onclick={() => drawer.close()}>
        Maybe later
      </Button>
      <Button
        disabled={!selected.length || selected.length > limit || choosing}
        busy={saving}
        onclick={add}
      >
        {selected.length
          ? 'Add ' + selected.length + ' project' + (selected.length === 1 ? '' : 's')
          : 'Add projects'}
        <Icon name="arrow-right" size={16} />
      </Button>
    </div>
  {/snippet}
</Drawer>
