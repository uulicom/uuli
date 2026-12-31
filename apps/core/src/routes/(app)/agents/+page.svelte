<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { get } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { folders } from '#lib/chats/folders.svelte.ts';
  import { agentsLink, type TeamLibrary } from '#lib/chats/team.ts';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import MyAgents from '#lib/chats/MyAgents.svelte';
  import WorkflowLibrary from '#lib/chats/WorkflowLibrary.svelte';
  import MissionControl from '#lib/chats/MissionControl.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Connections from '#lib/chats/Connections.svelte';
  const tabs = [
    ['team', 'people', 'My agents'],
    ['workflows', 'flow', 'Workflows'],
    ['activity', 'activity', 'Activity'],
    ['connections', 'plug', 'Connections']
  ] as const;
  const params = $derived(page.url.searchParams);
  const folder = $derived(params.get('folder') || '');
  const initial = $derived(params.get('workflow') ?? undefined);
  const tab = $derived(
    initial !== undefined
      ? 'workflows'
      : params.has('run') || params.get('tab') === 'activity'
        ? 'activity'
        : params.get('tab') === 'workflows'
          ? 'workflows'
          : params.get('tab') === 'connections'
            ? 'connections'
            : 'team'
  );
  import { workflowReviews, chats } from '#lib/chats/store.svelte.ts';
  const parents = $derived(new Set(workflowReviews.parents));
  let active = $state(0);
  const waiting = $derived(
    tab === 'activity'
      ? active
      : chats.list.filter(
          (c) => parents.has(c.id) && !c.archived_at && (!folder || folder === c.folder_id)
        ).length
  );
  let library = $state<TeamLibrary>();
  let problem = $state('');
  let request: AbortController;
  async function refresh() {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    problem = '';
    try {
      const data = await get<TeamLibrary>(
        '/api/agents?library&directory&folder=' + encodeURIComponent(folder),
        signal
      );
      if (signal.aborted) return;
      library = data;
    } catch {
      if (!signal.aborted) problem = 'Couldn’t load your team.';
    }
  }
  $effect(() => {
    library = undefined;
    active = 0;
    void refresh();
    return () => request.abort();
  });
</script>

<svelte:head><title>Agents · Uuli</title></svelte:head>
<div class="@container flex h-full min-h-0 flex-col">
  <header
    class="@container flex flex-wrap-reverse items-center justify-between gap-x-5 border-b border-border-subtle px-4 @min-[35rem]:px-8"
  >
    <nav aria-label="Agents" class="flex flex-wrap items-stretch gap-x-4 @min-[35rem]:gap-x-7">
      {#each tabs as [value, icon, label]}
        <a
          href={agentsLink(folder, value)}
          aria-current={tab === value ? 'page' : undefined}
          class="flex shrink-0 items-center gap-2 border-b-2 py-3 @min-[35rem]:py-5 text-small font-semibold hover:text-accent-label {tab ===
          value
            ? 'border-accent text-accent-label'
            : 'border-transparent text-content-secondary'}"
        >
          <span class="hidden @min-[35rem]:inline-flex"><Icon name={icon} /></span>{label}
          {#if value === 'activity' && waiting}<span
              class="rounded-full bg-accent-surface px-2 text-accent-label"
              title="Waiting for you"
            >
              {waiting}
            </span>{/if}
        </a>
      {/each}
    </nav>
    <div class="flex max-w-64 min-w-0 items-center gap-2 py-2">
      <Icon name="folder" /><Dropdown
        label="Team folder"
        value={folder}
        options={[
          { value: '', label: 'All folders' },
          ...folders.list.map((f) => ({ value: f.id, label: f.name }))
        ]}
        onchange={(v) => void goto(agentsLink(v, tab))}
      />
    </div>
  </header>
  {#if problem}<p class="mx-auto p-4 text-status-danger-label" role="alert">
      {problem}
      <Button variant="secondary" size="sm" onclick={refresh}>Reload</Button>
    </p>{/if}
  {#key tab + ':' + folder}
    <div class="min-h-0 flex-1 overflow-auto">
      {#if tab === 'connections'}<Connections />{:else if library}
        {#if tab === 'activity'}
          <MissionControl
            {library}
            {folder}
            startTask={platform.worktreeHandoffs
              ? () => goto(agentsLink(folder, 'workflows', ''))
              : undefined}
            onWaiting={(n) => (active = n)}
          />
        {:else if tab === 'workflows'}
          {#key initial}<WorkflowLibrary
              {library}
              {folder}
              {initial}
              {refresh}
              close={() => goto(agentsLink(folder, 'workflows'))}
              started={() => goto(agentsLink(folder, 'activity'))}
            />{/key}
        {:else}
          {#key params.get('agent')}<MyAgents
              {library}
              {folder}
              {refresh}
              initial={params.get('agent') ?? undefined}
            />{/key}
        {/if}
      {:else if !problem}
        <div class="grid min-h-64 place-items-center" role="status">
          <UuliDraw loop width={96} label="Loading your team" />
        </div>
      {/if}
    </div>
  {/key}
</div>
