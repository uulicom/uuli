<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { get, send } from '#lib/api.ts';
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
    ['connections', 'key', 'Connections']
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
  let busy = $state(false);
  let limit = $state(3);
  let generation = 0;
  async function refresh() {
    const request = ++generation;
    problem = '';
    try {
      const data = await get<TeamLibrary>(
        '/api/agents?library&folder=' + encodeURIComponent(folder)
      );
      if (request !== generation) return;
      library = data;
      limit = data.maxWorkers;
    } catch {
      if (request === generation) problem = 'Couldn’t load your team.';
    }
  }
  $effect(() => {
    library = undefined;
    active = 0;
    void refresh();
    return () => {
      generation++;
    };
  });
  async function save() {
    busy = true;
    problem = '';
    const next = limit;
    try {
      await send('/api/agents', 'POST', { action: 'worker-limit', limit: next });
      if (library) library.maxWorkers = next;
    } catch {
      problem = 'Choose a worker limit from 1 to 16.';
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>Agents · Uuli</title></svelte:head>
<div class="flex h-full min-h-0 flex-col">
  <header
    class="flex flex-wrap-reverse items-center justify-between gap-x-5 border-b border-border-subtle px-4 sm:px-8"
  >
    <nav aria-label="Agents" class="flex items-stretch gap-4 overflow-auto sm:gap-7">
      {#each tabs as [value, icon, label]}
        <a
          href={agentsLink(folder, value)}
          aria-current={tab === value ? 'page' : undefined}
          class="flex shrink-0 items-center gap-2 border-b-2 py-5 text-small font-semibold hover:text-accent-label {tab ===
          value
            ? 'border-accent text-accent-label'
            : 'border-transparent text-content-secondary'}"
        >
          <span class="hidden sm:inline-flex"><Icon name={icon} /></span>{label}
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
  {#key folder}
    <div class="min-h-0 flex-1 overflow-auto">
      {#if tab === 'connections'}<Connections />{:else if library}
        {#if tab === 'activity'}
          <MissionControl
            {library}
            {folder}
            startTask={() => goto(agentsLink(folder, 'workflows', ''))}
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
        {#if !params.has('run') && initial === undefined}
          <details
            class="mx-auto max-w-[59rem] px-5 pb-8 text-small text-content-secondary sm:px-8"
          >
            <summary class="w-fit cursor-pointer hover:text-content-primary">Team settings</summary>
            <div class="mt-4 flex flex-wrap items-center gap-3">
              <label>
                Simultaneous workers across all folders <input
                  class="ms-2 w-16 rounded-8 border border-border-control p-2"
                  type="number"
                  min="1"
                  max="16"
                  bind:value={limit}
                />
              </label>
              <Button
                size="sm"
                variant="secondary"
                {busy}
                disabled={library.maxWorkers === limit ||
                  !(limit >= 1 && limit <= 16 && Number.isInteger(limit))}
                onclick={save}
              >
                Save limit
              </Button>
              <a href="/settings#profiles" class="text-accent-label hover:underline">
                Manage profiles
              </a>
            </div>
          </details>
        {/if}
      {:else if !problem}
        <div class="grid min-h-64 place-items-center" role="status">
          <UuliDraw loop width={96} label="Loading your team" />
        </div>
      {/if}
    </div>
  {/key}
</div>
