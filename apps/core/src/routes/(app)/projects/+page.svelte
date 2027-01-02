<script lang="ts">
  import { dateWords, dayOf } from '@uuli/contract';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { onMount, tick } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { get } from '#lib/api.ts';
  import { folders, loadFolders } from '#lib/chats/folders.svelte.ts';
  import { folderTree } from '#lib/chats/folder-tree.ts';
  import { chats, loadChats } from '#lib/chats/store.svelte.ts';
  import {
    library,
    refreshProjects,
    projectAction,
    projectHref,
    newProjectChat,
    importProjects
  } from '#lib/chats/projects.svelte.ts';
  import { matchesProject, type Project } from '#lib/chats/projects.ts';
  import ProjectPicker from '#lib/chats/ProjectPicker.svelte';
  import ProjectDiscovery from '#lib/chats/ProjectDiscovery.svelte';
  import ProjectSessions from '#lib/chats/ProjectSessions.svelte';
  import ProjectConfig from '#lib/chats/ProjectConfig.svelte';
  import ProjectActionOverview from '#lib/chats/ProjectActionOverview.svelte';
  import ProjectIcon from '#lib/chats/ProjectIcon.svelte';
  import ProjectIconEditor from '#lib/chats/ProjectIconEditor.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { palette } from '#lib/shell/palette.svelte.ts';
  const params = $derived(page.url.searchParams);
  const id = $derived(params.get('id'));
  const current = $derived(library.projects.find((p) => p.id === id));
  const tree = $derived(folderTree(folders.list));
  const paths = $derived(new Map(tree.map((row) => [row.f.id, row.path])));
  let query = $state(''),
    filter = $state(''),
    pinned = $state(false),
    settings = $state(false),
    editor = $state(false),
    open = $state(false);
  let folder = $state(''),
    chat = $state(''),
    name = $state(''),
    busy = $state(false),
    searchBox = $state<HTMLInputElement>();
  let hits = $state<string[]>([]);
  let actionProject = $state<string>();
  let actionsButton = $state<HTMLButtonElement>();
  function openActions() {
    if (current) actionProject = current.id;
  }
  async function closeActions() {
    actionProject = undefined;
    await tick();
    actionsButton?.focus();
  }
  $effect(() => {
    if (!current) return;
    const target = current.id;
    const show = () => {
      if (current?.id === target) openActions();
    };
    palette.projectActions = { name: current.name, open: show };
    return () => {
      if (palette.projectActions?.open === show) palette.projectActions = undefined;
    };
  });
  onMount(() => {
    void refreshProjects();
    void loadFolders();
    void loadChats();
  });
  $effect(() => {
    const p = current;
    name = p?.name ?? '';
  });
  $effect(() => {
    if (page.url) {
      query = filter = chat = folder = '';
      pinned = settings = editor = open = false;
      actionProject = undefined;
    }
  });
  $effect(() => {
    const q = query.trim();
    const scope = id ?? 'all';
    hits = [];
    if (q.length < 2) return;
    let live = true;
    const timer = setTimeout(async () => {
      const found = await get<{ chats: { id: string }[] }>(
        '/api/chats/search?project=' + encodeURIComponent(scope) + '&q=' + encodeURIComponent(q)
      ).catch(() => null);
      if (live && found) hits = found.chats.map((r) => r.id);
    }, 160);
    return () => {
      clearTimeout(timer);
      live = false;
    };
  });
  const inProject = $derived(library.chats.filter((c) => !id || c.project === id));
  const visible = $derived(
    inProject.filter(
      (c) =>
        (!filter || (c.folder_id || '-') === filter) &&
        (!query.trim() ||
          matchesProject(query, c.title, paths.get(c.folder_id ?? '') ?? 'Outside folders') ||
          hits.includes(c.id))
    )
  );
  const found = $derived(new Set(visible.map((c) => c.project)));
  const items = $derived(
    library.projects.filter(
      (p) => (!pinned || p.pinned) && (matchesProject(query, p.name, p.path) || found.has(p.id))
    )
  );
  const folderNames = $derived([...new Set(inProject.map((c) => c.folder_id || '-'))]);
  const byId = $derived(new Map(library.projects.map((p) => [p.id, p])));
  const matches = $derived(pinned ? visible.filter((c) => byId.get(c.project)?.pinned) : visible);
  const when = (s: string) => dateWords(dayOf(new Date(s)));
  async function act(change: () => Promise<unknown>, success = '') {
    if (busy) return;
    busy = true;
    try {
      await change();
      if (success) toast(success);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Try again.');
    } finally {
      busy = false;
    }
  }
  function toggle(p: Project) {
    void act(() => projectAction({ action: 'edit', id: p.id, pinned: !p.pinned }));
  }
  function close() {
    open = false;
    if (params.has('discover') || params.has('new')) void goto('/projects', { replaceState: true });
  }
  const row =
    'flex min-w-0 items-center gap-3 rounded-10 px-2 py-3 text-start hover:bg-surface-inset';
</script>

<svelte:head><title>{current?.name ?? 'Projects'} · Uuli</title></svelte:head>
{#snippet search()}
  <label
    class="field flex min-w-0 flex-1 items-center gap-2 px-3 text-content-secondary focus-within:border-accent-line focus-within:ring-2 focus-within:ring-accent-surface {current
      ? 'h-11'
      : 'h-9 border-border-subtle bg-surface-card text-small'}"
  >
    <Icon name="search" /><input
      class="min-w-0 flex-1 text-content-primary outline-none"
      type="search"
      bind:this={searchBox}
      bind:value={query}
      aria-label={current ? 'Search project chats' : 'Search projects and chats'}
      aria-keyshortcuts="/"
      placeholder={current ? 'Search chats in ' + current.name : 'Search projects'}
      title={current ? undefined : 'Search by project, path, folder or chat'}
    /><kbd class="rounded-6 border border-border-subtle px-1.5 text-caption">/</kbd>
  </label>
{/snippet}
<svelte:window
  onkeydown={(e) => {
    if (
      e.key === '/' &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.defaultPrevented &&
      !e.isComposing &&
      !(e.target as Element)?.closest(
        'input,select,textarea,[contenteditable],[role=dialog],dialog'
      ) &&
      !document.querySelector('dialog[open],[aria-modal="true"]') &&
      searchBox
    ) {
      e.preventDefault();
      searchBox.focus();
    }
  }}
/>
<div class="h-full min-h-0 flex-1 overflow-auto text-body text-content-primary @container">
  {#if current}<div
      class="flex items-center gap-2 border-b border-border-subtle px-6 py-4 text-small text-content-secondary"
    >
      <a href="/projects" class="flex items-center gap-2 hover:text-accent-label">
        <Icon name="box" />Projects
      </a><Icon name="chevron-right" size={14} /><span class="truncate">{current.name}</span>
    </div>{/if}
  <div
    class="mx-auto flex flex-col gap-5 px-4 pb-7 @min-[36rem]:px-8 {current
      ? 'max-w-[58rem] pt-7 @min-[50rem]:py-10'
      : 'max-w-[66rem] pt-10 @min-[50rem]:pt-16'}"
  >
    {#if library.problem}<p role="alert">
        {library.problem}
        <Button variant="quiet" onclick={refreshProjects}>Retry</Button>
      </p>
    {:else if !library.ready}<p class="text-content-secondary">Loading projects…</p>
    {:else if id && !current}<a href="/projects" class="text-accent-label">Back to projects</a>
    {:else}
      <div class="flex flex-wrap items-center justify-between gap-3">
        {#if current}
          <div class="flex min-w-0 items-center gap-3">
            <button
              class="group relative shrink-0"
              aria-label="Edit project icon"
              title="Edit project icon"
              onclick={() => (editor = true)}
            >
              <ProjectIcon
                name={current.name}
                icon={current.icon || current.repoIcon}
                size={52}
              /><span
                class="absolute -end-1 -bottom-1 rounded-full bg-surface-card p-1 text-accent-label shadow-1"
              >
                <Icon name="pencil" size={13} />
              </span>
            </button>
            <div class="min-w-0">
              <h1 class="font-display text-heading font-semibold wrap-anywhere">{current.name}</h1>
              <p class="text-small font-mono text-content-secondary wrap-anywhere">
                {current.path}
              </p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              bind:this={actionsButton}
              aria-haspopup="dialog"
              class="pressable inline-flex h-8.5 items-center gap-2 rounded-10 px-3.5 {LOOK.secondary}"
              onclick={openActions}
            >
              <Icon name="branch" />Project actions
            </button>
            <Button {busy} onclick={() => act(() => newProjectChat(current!.id))}>
              <Icon name="plus" />New chat
            </Button>
          </div>
        {:else}
          <h1 class="me-auto font-display text-2xl font-bold">Projects</h1>
          <div
            class="flex min-w-0 basis-full items-center gap-2 @min-[36rem]:basis-[19rem] @min-[50rem]:border-e @min-[50rem]:border-border-subtle @min-[50rem]:pe-3.5"
          >
            {@render search()}
            <button
              type="button"
              aria-pressed={pinned}
              aria-label="Pinned only"
              title={pinned ? 'Show all projects' : 'Pinned only'}
              class="pressable grid size-9 shrink-0 place-items-center rounded-10 border border-border-subtle text-content-secondary hover:bg-surface-inset aria-pressed:border-accent-line aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
              onclick={() => (pinned = !pinned)}
            >
              <Icon name="pushpin" size={16} />
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Button
              class="h-9 bg-surface-card"
              variant="secondary"
              aria-haspopup="dialog"
              onclick={() => (open = true)}
            >
              <Icon name="folder" />Open folder
            </Button><Button
              class="h-9"
              aria-haspopup="dialog"
              onclick={() => goto('/projects?new')}
            >
              <Icon name="plus" />New project
            </Button>
          </div>
        {/if}
      </div>
      {#if current}
        <div class="flex gap-6 border-b border-border-subtle text-small font-semibold">
          {#each ['Chats', 'Project settings'] as tab, i}
            <button
              class="border-b-2 py-3 {settings === !!i
                ? 'text-accent-label border-accent'
                : 'text-content-secondary border-transparent hover:text-accent-label'}"
              aria-pressed={settings === !!i}
              onclick={() => (settings = !!i)}
            >
              {tab}
            </button>
          {/each}
        </div>
        {#key current.id}
          {#if actionProject === current.id}
            <ProjectActionOverview project={current} onclose={closeActions} />
          {:else}
            <ProjectConfig path={current.path} name={current.name} ondone={refreshProjects} />
          {/if}
        {/key}
      {/if}
      {#if current && settings}
        <section class="grid gap-4">
          <div class="flex flex-wrap items-end gap-2">
            <label class="grid flex-1 gap-1">
              Project name<input class="field h-9 px-3" maxlength="80" bind:value={name} />
            </label><Button
              variant="secondary"
              disabled={busy || !name.trim() || name.trim() === current.name}
              onclick={() => act(() => projectAction({ action: 'edit', id, name }), 'Name saved.')}
            >
              Save
            </Button>
            <Button variant="quiet" onclick={() => (editor = true)}>Change icon</Button>
          </div>
          <div class="mt-2 grid gap-2 border-t border-border-subtle pt-5">
            <h2 class="font-semibold">Default for folders</h2>
            <p class="text-small text-content-secondary">
              New chats use this project. Existing chats and folder permissions stay as they are.
            </p>
            {#each tree.filter((t) => library.defaults[t.f.id] === id) as t}<a
                class="text-accent-label"
                href={'/folders/' + t.f.id}
              >
                {t.path}
              </a>{/each}
            <div class="flex flex-wrap items-center gap-2">
              <Dropdown
                label="Choose folder"
                class="min-w-0 flex-1"
                bind:value={folder}
                options={[
                  { value: '', label: 'Choose folder…' },
                  ...tree
                    .filter((t) => !library.defaults[t.f.id])
                    .map((t) => ({ value: t.f.id, label: t.path }))
                ]}
              />
              <Button
                variant="secondary"
                disabled={!folder || busy}
                onclick={() =>
                  act(async () => {
                    await projectAction({ action: 'folder', folder, id });
                    folders.accessRevision++;
                    folder = '';
                  }, 'Folder default saved.')}
              >
                Set default
              </Button>
            </div>
          </div>
          <div class="mt-2 grid gap-2 border-t border-border-subtle pt-5">
            <h2 class="font-semibold">Individual chats</h2>
            <p class="text-small text-content-secondary">
              Change the working project for one chat. It stays in its original folder.
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <Dropdown
                label="Choose chat"
                class="min-w-0 flex-1"
                bind:value={chat}
                options={[
                  { value: '', label: 'Choose chat…' },
                  ...chats.list
                    .filter(
                      (c) =>
                        !c.archived_at &&
                        !c.context?.startsWith('handoff:') &&
                        !inProject.some((r) => r.id === c.id)
                    )
                    .map((c) => ({
                      value: c.id,
                      label:
                        (c.title || 'New chat') +
                        ' · ' +
                        (paths.get(c.folder_id ?? '') ?? 'Outside folders')
                    }))
                ]}
              />
              <Button
                variant="secondary"
                disabled={!chat || busy}
                onclick={() =>
                  act(async () => {
                    await projectAction({ action: 'link', chat, id });
                    chat = '';
                  }, 'Chat linked.')}
              >
                Link chat
              </Button>
            </div>
          </div>
        </section>
      {:else}
        {#if current}
          <div class="flex flex-wrap items-center gap-3">
            {@render search()}
            {#if folderNames.length > 1}
              <Dropdown
                label="Filter by folder"
                class="max-w-48"
                bind:value={filter}
                options={[
                  { value: '', label: 'All folders' },
                  ...folderNames.map((f) => ({
                    value: f,
                    label: paths.get(f) ?? 'Outside folders'
                  }))
                ]}
              />
            {/if}
          </div>
        {:else}
          <div>
            <span class="sr-only" aria-live="polite">
              {items.length}
              {items.length === 1 ? 'project' : 'projects'}
            </span>
            {#each items as p, i (p.id)}
              {#if !i || items[i - 1].pinned !== p.pinned}
                <h2 class="text-small ps-2 pt-2 pb-1 font-sans font-semibold {i ? 'mt-6' : ''}">
                  {p.pinned ? 'Pinned' : 'Recent'}
                </h2>
              {/if}
              {const linked = $derived(library.chats.filter((c) => c.project === p.id))}
              <div class="group flex items-center border-b border-border-subtle py-1">
                <a href={projectHref(p.id)} class="{row} flex-1">
                  <ProjectIcon name={p.name} icon={p.icon || p.repoIcon} size={39} />
                  <div class="min-w-0 flex-1">
                    <p class="truncate font-semibold">{p.name}</p>
                    <p
                      title={p.path}
                      class="mt-1 truncate font-mono text-small text-content-secondary"
                    >
                      {p.path}
                    </p>
                  </div>
                  <span class="hidden text-small text-content-secondary @min-[30rem]:inline">
                    {linked.length}
                    {linked.length === 1 ? 'chat' : 'chats'}{linked[0]
                      ? ' · ' + when(linked[0].updated_at)
                      : ''}
                  </span>
                </a>
                <button
                  aria-label={(p.pinned ? 'Unpin ' : 'Pin ') + p.name}
                  aria-pressed={p.pinned}
                  class="rounded-8 p-2 hover:bg-surface-inset {p.pinned
                    ? 'text-accent-label'
                    : 'text-content-muted hover:text-accent-label'}"
                  onclick={() => toggle(p)}
                >
                  <Icon name="pushpin" size={16} />
                </button>
              </div>
            {:else}
              <div class="my-8 flex flex-col items-center gap-3 text-center">
                <div class="rounded-16 bg-accent-surface p-4 text-accent-label">
                  <Icon name="box" size={28} />
                </div>
                <h2 class="font-display text-heading font-semibold">
                  {library.projects.length ? 'No matching projects' : 'Bring your work together'}
                </h2>
                <p class="max-w-sm text-content-secondary">
                  {library.projects.length
                    ? 'Try a different name or path.'
                    : 'Open a working folder or find projects from your connected AI tools. Chats can stay in their folders.'}
                </p>
                {#if query || pinned}
                  <Button
                    variant="secondary"
                    onclick={() => {
                      query = '';
                      pinned = false;
                      searchBox?.focus();
                    }}
                  >
                    Clear filters
                  </Button>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
        {#if current || (query.trim() && matches.length)}
          <div>
            <h2 class="mb-1 text-small font-semibold text-content-secondary" aria-live="polite">
              {current
                ? visible.length + ' ' + (visible.length === 1 ? 'chat' : 'chats')
                : 'Matching chats'}
            </h2>
            {#each matches as c (c.id)}
              {const p = $derived(byId.get(c.project))}
              <a class={row} href={'/chats/' + c.id}>
                <Icon name="chat-bubble" />
                <div class="min-w-0 flex-1">
                  <p class="truncate font-medium">{c.title || 'New chat'}</p>
                  <p class="truncate text-small text-content-secondary">
                    {current ? '' : (p?.name ?? '') + ' · '}{paths.get(c.folder_id ?? '') ??
                      'Outside folders'}
                  </p>
                </div>
                <span class="text-small text-content-muted">{when(c.updated_at)}</span>
              </a>
            {:else}<p class="py-4 text-content-secondary">
                {query || filter
                  ? 'No chats match your search.'
                  : 'Start a chat here or link an existing one in Project settings.'}
              </p>{/each}
          </div>
        {/if}
        {#if current}{#key current.id}<ProjectSessions
              path={current.path}
              oncontinue={(draft) => newProjectChat(current!.id, draft)}
            />{/key}{/if}
      {/if}
    {/if}
  </div>
</div>
{#if open || params.has('new')}<ProjectPicker
    start={open ? 'open' : 'create'}
    discover={() => goto('/projects?discover')}
    {close}
    choose={async (id) => {
      await goto(projectHref(id));
    }}
  />{/if}
{#if params.has('discover')}<ProjectDiscovery
    onclose={close}
    existing={library.projects.map((p) => p.path)}
    onimport={importProjects}
  />{/if}
{#if editor && current}<ProjectIconEditor
    name={current.name}
    icon={current.icon}
    repoIcon={current.repoIcon}
    onclose={() => (editor = false)}
    onsave={(icon) => {
      void act(async () => {
        await projectAction({ action: 'edit', id, icon });
        editor = false;
      });
    }}
  />{/if}
