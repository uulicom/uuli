<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { goto } from '$app/navigation';
  import { get, send } from '#lib/api.ts';
  import { ago } from '#lib/keepers/types.ts';
  import type { Artifact } from '@uuli/remote-protocol';
  import { savedPages } from '#lib/chats/artifact-client.ts';
  import { library, newProjectChat, projectAction } from '#lib/chats/projects.svelte.ts';
  import type { ReturningChat } from '#lib/chats/projects.ts';
  import type { Continuation, Continuations } from '#lib/chats/project-discovery.ts';
  import ProjectIcon from '#lib/chats/ProjectIcon.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import ProjectPicker from '#lib/chats/ProjectPicker.svelte';
  import WorkflowDialog from '#lib/chats/WorkflowDialog.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    recentWork,
    homeHighlights,
    findRecent,
    resumeMatches,
    type Recent,
    type Origin
  } from './returning.ts';
  import { splitReference } from '#lib/chats/project-discovery.ts';
  import { faster, type ChatChoice } from '#lib/chats/models.ts';
  import { unfinished } from '#lib/unfinished.svelte.ts';

  let {
    expanded,
    expand,
    busy,
    choice,
    starters,
    returning = $bindable(),
    prompt = ''
  }: {
    expanded: boolean;
    expand: () => void;
    busy: boolean;
    choice: ChatChoice | null;
    prompt?: string;
    starters?: Snippet<[boolean]>;
    returning?: boolean;
  } = $props();
  const filters = ['All', 'Uuli', 'AI sessions', 'My Artifacts'] as const;
  let filter = $state<Origin | 'All'>('All'),
    query = $state('');
  let chats = $state<ReturningChat[]>([]),
    pages = $state<Artifact[]>([]),
    sessions = $state<Continuation[]>([]);
  let loading = $state(true),
    hidden = $state(false),
    problem = $state(''),
    disabled = $state(false);
  let selected = $state<Continuation>(),
    checking = $state(false),
    changing = $state(false),
    error = $state('');
  let request: AbortController | undefined;
  let rows = $derived(recentWork(chats, library.projects, pages, sessions));
  const recent = $derived(homeHighlights(rows));
  $effect(() => {
    if (!expanded && (!loading || recent.length)) returning = recent.length > 0;
  });
  const results = $derived(
    expanded ? findRecent(rows, filter, query) : prompt ? resumeMatches(rows, prompt) : recent
  );
  const cautious = $derived(faster(choice?.mode));
  const api = '/api/projects/discover';
  async function load() {
    request?.abort();
    const { signal } = (request = new AbortController());
    loading = true;
    problem = '';
    disabled = false;
    chats = [];
    pages = [];
    sessions = [];
    try {
      const local = await get<{ chats: ReturningChat[]; enabled: boolean }>(
        '/api/projects?returning'
      );
      if (signal.aborted) return;
      hidden = !local.enabled;
      if (hidden) return;
      chats = local.chats;
      await Promise.all([
        savedPages()
          .then((v) => {
            if (!signal.aborted) pages = v.artifacts ?? [];
          })
          .catch(() => {
            if (!signal.aborted) problem = 'Couldn’t load My Artifacts.';
          }),
        send<Continuations>(api, 'POST', { recent: true }, undefined, signal)
          .then((v) => {
            if (signal.aborted) return;
            disabled = v.status === 'disabled';
            if (v.status === 'unavailable') problem = 'Couldn’t check your AI sessions.';
            sessions = v.items;
          })
          .catch(() => {
            if (!signal.aborted) problem = 'Couldn’t check your AI sessions.';
          })
      ]);
    } catch {
      if (!signal.aborted) problem = 'Couldn’t load recent work.';
    } finally {
      if (!signal.aborted) loading = false;
    }
  }
  onMount(() => {
    void load();
    return () => request?.abort();
  });
  $effect(() => {
    if (!expanded) {
      query = '';
      filter = 'All';
    }
  });
  function close() {
    selected = undefined;
    changing = false;
    error = '';
  }
  async function resume(
    item: Continuation,
    action: 'chat' | 'review' | 'original',
    replacement?: string
  ) {
    if (checking) return;
    const requested = prompt;
    const profile = choice && cautious ? { ...choice, mode: 'ask' as const } : choice;
    checking = true;
    error = '';
    try {
      const fresh = await send<Continuations>(api, 'POST', { resume: item.token });
      const exact = fresh.items.find((s) => s.token === item.token);
      if (fresh.status !== 'ready' || !exact) {
        error =
          'This session changed or is no longer available. Refresh recent work and choose it again.';
        return;
      }
      if (action === 'original' && exact.ownerChat) {
        await goto('/chats/' + exact.ownerChat + '?continueWork=1');
        return;
      }
      if (!exact.draft || exact.ownerChat) throw Error();
      let project = replacement;
      if (!project && action === 'review') {
        if (!exact.path || exact.location !== 'verified') throw Error();
        project =
          library.projects.find((p) => p.path === exact.path)?.id ??
          (await projectAction({ action: 'import', paths: [exact.path] }));
        if (!project) throw Error();
      }
      const code = library.projects.find((p) => p.id === project)?.code;
      const ref = splitReference(exact.draft);
      const draft = ref && requested.trim() ? requested.trim() + ref.line : exact.draft;
      await newProjectChat(project, draft, !!project && code !== false, profile);
      const home = unfinished('home');
      if (ref && requested.trim() && home.text === requested && !home.files.length) home.clear();
    } catch {
      error = 'Couldn’t open this session. Check file access or choose another project.';
    } finally {
      checking = false;
      changing = false;
    }
  }
  function open(item: Continuation) {
    selected = item;
    if (item.ownerChat) void resume(item, 'original');
  }
</script>

{#snippet rowBody(row: Recent)}
  {#if row.session}
    <span aria-hidden="true" class="inline-flex shrink-0">
      <WorkerIdentity
        iconOnly
        size={32}
        spec={{
          provider:
            row.session.provider === 'Claude Code'
              ? 'claude'
              : row.session.provider === 'Codex'
                ? 'codex'
                : 'agy',
          mode: 'ask'
        }}
      />
    </span>
  {:else if row.project}
    <ProjectIcon
      name={row.project.name}
      icon={row.project.icon || row.project.repoIcon}
      size={32}
    />
  {:else}
    <span
      class="bg-accent-surface text-accent-label grid size-8 shrink-0 place-items-center rounded-10"
    >
      <Icon name={row.origin === 'Uuli' ? 'chat-bubble' : 'file'} size={17} />
    </span>
  {/if}
  <span class="min-w-0 flex-1">
    <span class="block truncate font-medium text-body">{row.title}</span>
    <span class="flex min-w-0 items-center gap-1.5 text-caption text-content-muted">
      <span class="truncate">{row.hint}</span>
      <span class="shrink-0">
        · {expanded
          ? new Date(row.when).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit'
            })
          : ago(new Date(row.when).toISOString())}
      </span>
    </span>
    {#if expanded && row.path}<span
        class="block truncate text-caption text-content-muted"
        title={row.path}
      >
        {row.path}
      </span>{/if}
  </span>
  <Icon
    name="arrow-right"
    size={15}
    class="text-content-muted motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5 group-hover:text-accent-label"
  />
{/snippet}
{#snippet list()}
  {#each results as row (row.key)}
    {@const style =
      'group pressable flex min-w-0 w-full items-center gap-2.5 text-start rounded-10 px-2 py-2 hover:bg-surface-inset'}
    {#if row.session}
      {@const item = row.session}
      <button
        type="button"
        class={style}
        title={row.title}
        disabled={busy || checking}
        onclick={() => open(item)}
      >
        {@render rowBody(row)}
      </button>
    {:else}
      <a class={style} href={row.href} title={row.title}>{@render rowBody(row)}</a>
    {/if}
  {/each}
{/snippet}
{#if expanded && !hidden}
  <div class="grid min-w-0 gap-1 border-b border-border-subtle pb-2">
    <div class="flex flex-wrap items-center gap-1">
      {#each filters as tab}
        <button
          type="button"
          class="pressable text-small rounded-8 px-2 py-1.5 {filter === tab
            ? 'bg-accent-surface text-accent-label font-medium'
            : 'text-content-secondary hover:bg-surface-inset'}"
          aria-pressed={filter === tab}
          onclick={() => (filter = tab)}
        >
          {tab}
        </button>
      {/each}
      <input
        class="field h-8 min-w-0 flex-1 basis-40 px-2 text-small"
        placeholder="Search recent work…"
        aria-label="Search recent work"
        bind:value={query}
      />
    </div>
    <div class="grid max-h-72 min-w-0 overflow-y-auto overscroll-contain">
      {@render list()}
    </div>
    {#if loading}
      <p class="text-small text-content-muted p-1.5" role="status">Looking for recent work…</p>
    {:else if filter === 'AI sessions' && disabled}
      <p class="text-small text-content-secondary p-1.5">
        To continue an AI session, allow access to AI chats and their text in Settings.
      </p>
    {:else if !results.length && !problem}
      <p class="text-small text-content-muted p-1.5">
        {query ? 'No matches. Try a project name or folder.' : 'Nothing recent here yet.'}
      </p>
    {/if}
    {#if problem}
      <p class="text-small text-content-secondary p-1.5" role="status">
        {problem} <button type="button" class="text-accent-label" onclick={load}>Try again</button>
      </p>
    {/if}
  </div>
{:else if !expanded && results.length}
  <section aria-label="Recent work" class="mt-4 min-w-0">
    <div class="flex items-center justify-between px-1.5">
      <h2 class="font-display text-body font-semibold">
        {prompt ? 'Possible matches' : 'Continue'}
      </h2>
      {#if !prompt}<button
          type="button"
          class="pressable text-small inline-flex items-center gap-2 rounded-8 px-2 py-1 text-accent-label hover:bg-surface-inset"
          disabled={busy}
          onclick={expand}
        >
          See all work <Icon name="arrow-right" size={15} />
        </button>{/if}
    </div>
    <div class="recent grid min-w-0 gap-x-3">{@render list()}</div>
  </section>
{:else if !expanded && !prompt && !loading}
  {@render starters?.(!hidden && sessions.length > 0)}
{/if}
{#if selected && changing}
  {@const item = selected}
  <ProjectPicker
    choose={async (id) => resume(item, 'review', id)}
    close={() => (changing = false)}
  />
{:else if selected && (!selected.ownerChat || error)}
  {@const item = selected}
  <WorkflowDialog title={'Continue from ' + item.provider} {close} locked={checking}>
    <div class="grid gap-4 p-5">
      <div class="grid gap-1">
        <p class="font-semibold wrap-anywhere">{item.title || item.name}</p>
        <p class="text-small text-content-secondary">{new Date(item.updatedAt).toLocaleString()}</p>
      </div>
      {#if !item.ownerChat}
        {#if item.path}
          <div class="flex items-center gap-2 rounded-10 bg-surface-inset p-3">
            <Icon name="folder" size={18} /><span class="wrap-anywhere text-small">
              {item.path}
            </span>
          </div>
          <p class="text-content-secondary">
            Use this folder to work with files, or continue without a project.
          </p>
        {:else}
          <p class="text-content-secondary">
            {item.location === 'missing'
              ? 'The original folder is no longer here. Choose its new location or continue without files.'
              : 'This session has no known folder. Choose a project or continue without files.'}
          </p>
        {/if}
        <p class="text-small text-content-muted">
          This opens a new Uuli chat with a link to the earlier conversation. Send the draft when
          you’re ready for your AI to read it. The original thread stays unchanged.
        </p>
        {#if cautious}<p class="text-small text-content-secondary">
            This new chat will start in Ask me. Choose a different mode there if needed.
          </p>{/if}
      {/if}
      {#if error}
        <p role="alert" class="text-small text-content-secondary">{error}</p>
        <div class="flex justify-end">
          <Button
            onclick={() => {
              close();
              void load();
            }}
          >
            Refresh recent work
          </Button>
        </div>
      {:else}
        <div class="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" disabled={checking} onclick={() => resume(item, 'chat')}>
            Continue without a project
          </Button>
          {#if item.path}
            <Button disabled={checking} busy={checking} onclick={() => resume(item, 'review')}>
              Open draft with project
            </Button>
          {:else}
            <Button disabled={checking} onclick={() => (changing = true)}>Choose project</Button>
          {/if}
        </div>
      {/if}
    </div>
  </WorkflowDialog>
{/if}

<style>
  .recent {
    margin-block-start: 0.4rem;
  }
  .recent > :global(:is(a, button)) {
    min-block-size: 4.2rem;
    gap: 0.85rem;
    border-block-end: 1px solid var(--color-border-subtle);
    border-radius: 0;
  }
  .recent > :global(:is(a, button):last-child) {
    border-block-end: none;
  }
</style>
