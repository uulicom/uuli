<script lang="ts">
  import { reviewURL, reviewNumber } from './forge.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { onDestroy, tick, untrack } from 'svelte';
  import { serviceView } from './app-preview.ts';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import ServerLogSession from './ServerLogSession.svelte';
  import StartupLog from './StartupLog.svelte';
  import { readLog } from './server-output.ts';
  import { toast } from '../ui/toast.svelte.ts';
  import RunningTerminals from './RunningTerminals.svelte';
  import { terminalActivity } from './terminal-activity.svelte.ts';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import { pullLabels, watching } from './pull-status.ts';

  import {
    logId,
    logService,
    serviceLabel,
    serviceId,
    type Preview,
    type PreviewNotice,
    type LinkedPull,
    type PreviewActivity
  } from './resources.ts';
  import Icon from '../ui/Icon.svelte';
  import {
    resources,
    respondToPreview,
    controlPreview,
    stopAllPreviews,
    pulls,
    refresh
  } from './pulls.svelte.ts';
  const tabs = getPreviewTabs();
  onDestroy(() =>
    untrack(() => {
      if (tabs) for (const tab of tabs.tabs) if (tab.log) tabs.close(tab.id);
    })
  );
  let {
    chat,
    owners,
    showTerminals,
    onshow,
    local = true,
    inspectTerminal,
    removed
  }: {
    chat: string;
    owners?: Map<string, string>;
    showTerminals?: boolean;
    onshow?: () => void;
    local?: boolean;
    inspectTerminal?: (id: string) => void;
    removed: (id: string) => void;
  } = $props();
  const links = $derived(local ? (resources.links[chat] ?? []) : []);
  const includes = (id: string) => id === chat || !!owners?.has(id);
  const servers = $derived(local ? resources.servers.filter((s) => includes(s.chat)) : []);
  const sameSession = $derived(
    servers.every((s) => s.chat === servers[0].chat && s.session === servers[0].session)
  );
  const notices = $derived(local ? (resources.notices?.filter((n) => includes(n.chat)) ?? []) : []);
  async function respond(n: PreviewNotice, dismiss = false) {
    if (busy) return;
    busy = dismiss ? 'dismiss' : n.token;
    try {
      await respondToPreview(n, dismiss);
    } finally {
      busy = '';
    }
  }
  const tasks = $derived(
    local ? (resources.activity?.filter((row) => includes(row.chat)) ?? []) : []
  );
  const starting = $derived(tasks.filter((task) => !task.exit));
  const stopped = (task: PreviewActivity) =>
    task.exit === 'Stopped' || task.exit?.startsWith('Server exited with code 0.');
  const failures = $derived(tasks.filter((task) => task.exit && !stopped(task)));
  // Activity is ordered by launch, oldest first.
  const history = $derived(tasks.filter(stopped).reverse());
  const active = $derived(servers.length + starting.length);
  const ready = $derived(servers.filter((s) => s.ready));
  const pending = $derived(servers.filter((s) => !s.ready));
  const restores = $derived(notices.filter((n) => n.reason === 'restore'));
  const issues = $derived(notices.filter((n) => n.reason !== 'restore'));
  let detail = $state('');
  const attention = $derived(failures.length + issues.length);
  const hasPreviews = $derived(!!(active || attention || restores.length || history.length));
  const historyOnly = $derived(!active && !attention);
  const uid = $props.id();
  let viewer = $state<HTMLDialogElement>();
  let selected = $state<PreviewActivity>();
  async function end(s: PreviewActivity) {
    if (busy) return;
    busy = s.token;
    try {
      await readLog(s, s.exit ? 'dismiss' : 'stop');
      if (selected?.token === s.token) viewer?.close();
      if (s.exit) tabs?.close(logId(s));
      await refresh();
    } catch {
      toast('The service list changed. Check the latest status.');
    } finally {
      busy = '';
    }
  }
  function inspect(row: PreviewActivity) {
    expanded = false;
    if (tabs) {
      tabs.show({
        id: logId(row),
        name: [
          owners?.get(row.chat),
          serviceLabel(row) || 'Server' + (row.port ? ' :' + row.port : ''),
          'Logs'
        ]
          .filter(Boolean)
          .join(' · '),
        log: true
      });
      return;
    }
    selected = row;
    void tick().then(() => viewer?.showModal());
  }
  $effect(() => {
    if (selected && !includes(selected.chat)) viewer?.close();
    if (tabs) {
      for (const tab of tabs.tabs) {
        if (!tab.log) continue;
        const row = logService(resources, tab.id);
        if (row && !includes(row.chat)) tabs.close(tab.id);
      }
    }
  });
  let expanded = $state(false);
  let historyOpen = $state(false);
  $effect(() => {
    if (!hasPreviews) expanded = false;
    if (!expanded && !tabs) {
      detail = '';
      historyOpen = false;
    } else if (historyOnly) historyOpen = true;
  });
  let busy = $state('');
  const button =
    'inline-flex items-center gap-1.5 rounded-8 h-7 px-2 bg-surface-card hover:bg-surface-inset whitespace-nowrap';
  const summary = $derived(
    'Previews · ' +
      [
        ready.length && ready.length + ' ready',
        active > ready.length && active - ready.length + ' not ready',
        attention && attention + (attention === 1 ? ' issue' : ' issues'),
        restores.length && restores.length + ' available to restart',
        history.length && history.length + ' stopped'
      ]
        .filter(Boolean)
        .join(', ')
  );
  // An unnamed agent preview takes its title from the assignment, with the owner below.
  function identity(row: PreviewActivity) {
    const owner = owners?.get(row.chat);
    const parts = owner?.split(' · ') ?? [];
    const title = serviceLabel(row) || (parts.length > 1 && parts.pop()) || 'Local app';
    return { title, by: parts.join(' · ') || owner };
  }
  function stateFor(link: LinkedPull) {
    const job = pulls.rows[chat];
    return job?.repo === link.repo && job.number === link.number && job.sha === link.sha
      ? job.state
      : undefined;
  }
  function status(link: LinkedPull) {
    const state = stateFor(link);
    return state ? pullLabels[state] : link.kind === 'checkout' ? 'Checked out' : 'Published';
  }
  function tone(link: LinkedPull) {
    const state = stateFor(link);
    if (!state) return 'text-content-secondary';
    if (state === 'failed' || state === 'ciFailed' || state === 'review')
      return 'text-status-danger-label';
    if (watching(state)) return 'text-status-caution-label';
    if (state === 'green' || state === 'ciPassed' || state === 'draftReady')
      return 'text-status-success-label';
    return 'text-accent-label';
  }
  async function act(s: Preview, action: 'stopPreview' | 'openPreview') {
    if (tabs && action === 'openPreview') {
      expanded = false;
      tabs.openView(serviceView(chat, s));
      return;
    }
    busy = s.token;
    try {
      await controlPreview(s, action);
    } finally {
      busy = '';
    }
  }
  async function stopAll() {
    if (busy || servers.length < 2) return;
    busy = 'all';
    try {
      if (await stopAllPreviews(servers)) expanded = false;
    } finally {
      busy = '';
    }
  }
  const chip =
    'inline-flex items-center gap-1.5 rounded-6 px-1.5 py-0.5 hover:bg-surface-card-hover';
</script>

{#if !tabs}
  <dialog
    bind:this={viewer}
    aria-labelledby={uid + '-title'}
    onclose={() => (selected = undefined)}
    class="m-auto w-[calc(100%-2rem)] max-w-4xl rounded-16 border border-border-control bg-surface-card text-content-primary shadow-3 backdrop:bg-surface-window/70"
  >
    {#if selected}
      <div class="flex h-[min(80dvh,42rem)] flex-col">
        <header class="flex items-center justify-between border-b border-border-subtle px-4 py-2">
          <h2 id={uid + '-title'} class="text-small font-semibold">Server logs</h2>
          <button
            type="button"
            class={chip}
            aria-label="Close logs"
            onclick={() => viewer?.close()}
          >
            <Icon name="x" size={16} />
          </button>
        </header>
        <ServerLogSession id={logId(selected)} active modal />
      </div>
    {/if}
  </dialog>
{/if}
{#snippet owner(id: string, label = owners?.get(id))}
  {#if owners?.has(id)}
    <a
      class="block truncate text-caption text-content-secondary hover:text-accent-label hover:underline"
      href={'/chats/' + encodeURIComponent(id)}
      title={owners.get(id)}
      aria-label={owners.get(id)}
    >
      {label}
    </a>
  {/if}
{/snippet}
{#snippet previewRow(row: Preview | PreviewActivity)}
  {@const server = 'ready' in row ? row : undefined}
  {@const { title, by } = identity(row)}
  {@const shown = detail === row.token}
  {@const ended = 'exit' in row && !!row.exit}
  {@const trusted =
    server?.trusted &&
    (platform.os === 'linux' ? 'Your account' : platform.words.computer + ' user')}
  <div class="rounded-10 {shown ? 'bg-surface-inset' : 'hover:bg-surface-card-hover'}">
    <div class="flex items-center gap-2 px-2 py-2.5">
      <span
        class="flex size-6 shrink-0 items-center justify-center rounded-full {server?.ready
          ? 'bg-status-success-surface text-status-success-label'
          : 'bg-surface-inset text-content-secondary'}"
      >
        {#if ended}
          <Icon name="clock" size={15} />
        {:else if server?.ready}
          <Icon name="check" size={16} /><span class="sr-only">Ready</span>
        {:else if server?.httpStatus}
          <Icon name="alert" size={15} class="text-status-caution-label" />
        {:else}
          <span
            class="size-3.5 rounded-full border-2 border-accent-line border-t-accent motion-safe:animate-spin"
          ></span>
        {/if}
      </span>
      <div class="min-w-0 flex-1">
        <div class="text-small font-semibold wrap-anywhere">{title}</div>
        {#if by}
          {@render owner(row.chat, by)}
        {:else}
          <div class="text-caption text-content-secondary">
            {row.port && !serviceLabel(row) ? 'Port ' + row.port : 'This chat'}
          </div>
        {/if}
        {#if trusted}<span class="text-caption text-content-secondary">{trusted}</span>{/if}
      </div>
      {#if tabs}
        <button
          class="{chip} text-small text-accent-label"
          onclick={() => inspect(server ? { ...server, token: serviceId(server) } : row)}
        >
          Logs
        </button>
      {/if}
      {#if server?.ready}
        <button
          type="button"
          class="inline-flex h-7 shrink-0 items-center gap-1 rounded-8 bg-accent-surface px-2.5 text-caption font-semibold text-accent-label hover:underline disabled:opacity-60"
          title={tabs
            ? 'Open in workbench'
            : 'Open 127.0.0.1:' +
              server.port +
              ' in ' +
              (server.browser && server.browser !== 'Default' ? server.browser : 'default browser')}
          aria-label={'Open ' + title + ' on port ' + server.port}
          disabled={!!busy}
          onclick={() => act(server, 'openPreview')}
        >
          Open <Icon name={tabs ? 'dock-right' : 'external'} size={14} />
        </button>
      {:else if !ended}
        <span class="text-caption text-content-secondary shrink-0">
          {server?.httpStatus ? 'HTTP ' + server.httpStatus : 'Starting…'}
        </span>
      {/if}
      <button
        type="button"
        class="grid size-7 shrink-0 place-items-center rounded-6 text-content-secondary hover:bg-surface-inset hover:text-content-primary"
        title="Preview details and logs"
        aria-label={'Details for ' + title + (row.port ? ' on port ' + row.port : '')}
        aria-expanded={shown}
        onclick={() => (detail = shown ? '' : row.token)}
      >
        <Icon name="chevron-down" size={16} class={shown ? 'rotate-180' : ''} />
      </button>
    </div>
    {#if shown}
      <div class="px-3 pb-2.5 text-caption text-content-secondary">
        <div class="flex flex-wrap items-center gap-1 border-t border-border-subtle pt-2">
          <span class="me-auto font-mono">
            {row.port ? '127.0.0.1:' + row.port : 'No address yet'}
          </span>
          {#if !tabs}<button
              type="button"
              class="{chip} text-accent-label"
              onclick={() => inspect(server ? { ...server, token: serviceId(server) } : row)}
            >
              Logs
            </button>{/if}
          {#if server}
            <button
              type="button"
              disabled={!!busy}
              class="{chip} text-status-danger-label"
              aria-label={server.dynamic
                ? 'Stop command and all ports including ' + server.port
                : 'Stop server on port ' + server.port}
              onclick={() => act(server, 'stopPreview')}
            >
              {server.dynamic ? 'Stop group' : 'Stop'}
            </button>
          {:else}
            <button
              type="button"
              disabled={!!busy}
              class="{chip} {ended ? '' : 'text-status-danger-label'}"
              title={(ended ? 'Dismiss ' : 'Stop ') + title}
              onclick={() => end(row)}
            >
              {ended ? 'Dismiss' : 'Stop'}
            </button>
          {/if}
        </div>
        {#if server?.endpoints?.length}
          {@const sites = server.endpoints.filter((p) => p.ready)}
          {#each sites as port (port.token)}
            <button
              type="button"
              class="block text-accent-label py-1 hover:underline"
              disabled={!!busy}
              onclick={() => act(port, 'openPreview')}
            >
              Open 127.0.0.1:{port.port}{tabs ? '' : ' ↗'}
            </button>
          {/each}
          {#if server.endpoints.length > sites.length}
            <p class="pt-1">
              {server.endpoints.length - sites.length} other ports without a ready page
            </p>
          {/if}
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet notice(n: PreviewNotice)}
  <div class="px-2 py-2">
    <div class="flex items-start gap-2">
      <div class="min-w-0 flex-1">
        <p class="font-medium wrap-anywhere">{n.configuration}</p>
        {@render owner(n.chat)}
        <p role="status" class="mt-1 text-content-secondary wrap-anywhere">{n.message}</p>
      </div>
      <button
        type="button"
        class="grid size-7 place-items-center rounded-6 text-content-secondary shrink-0 hover:bg-surface-inset disabled:opacity-60"
        aria-label={'Dismiss notice for ' + n.configuration}
        disabled={!!busy}
        onclick={() => respond(n, true)}
      >
        <Icon name="x" size={15} />
      </button>
    </div>
    <div class="flex flex-wrap items-center gap-2 mt-2 text-caption font-medium">
      <button
        type="button"
        class="py-1 px-2 rounded-6 bg-accent-surface text-accent-label text-start wrap-anywhere enabled:hover:underline disabled:opacity-60"
        disabled={!!busy}
        onclick={() => respond(n)}
        title={n.omit ? 'Skip only for this launch. Folder Settings stay unchanged.' : undefined}
      >
        {busy === n.token
          ? 'Starting…'
          : n.omit
            ? 'Start without ' + n.omit.join(', ')
            : n.reason === 'restore'
              ? 'Restart preview'
              : 'Restart'}
      </button>
      <a
        class="py-1 text-accent-label hover:underline"
        href={'/folders/' + encodeURIComponent(n.folder) + '?tab=development'}
      >
        Open Folder Settings
      </a>
    </div>
  </div>
{/snippet}

{#snippet pull(link: LinkedPull, detailed: boolean)}
  {@const label =
    link.repo + ' #' + link.number + ' · ' + status(link) + ' · ' + link.sha.slice(0, 8)}
  <a
    href={reviewURL(link.repo, link.number)}
    target="_blank"
    rel="noreferrer"
    title={label}
    aria-label={label}
    class={detailed
      ? 'flex items-center gap-2 px-2.5 py-2 hover:bg-surface-inset rounded-8'
      : button}
  >
    <Icon name="pull" class={tone(link)} size={16} />
    {#if detailed}
      <span class="min-w-0">
        <span class="block truncate">{link.repo} #{link.number}</span>
        <span class="text-caption text-content-muted">{status(link)}</span>
      </span>
      <Icon name="external" class="ms-auto text-content-muted" size={14} />
    {:else}{reviewNumber(link.repo, link.number)}{/if}
  </a>
{/snippet}
{#snippet serviceRows()}
  {#each [...ready, ...pending, ...starting] as row (row.token)}
    {@render previewRow(row)}
  {/each}
  {#if attention}
    <div class={active ? 'border-t border-border-subtle mt-1 pt-1' : ''}>
      {#each failures as task (task.token)}
        {@const { title, by } = identity(task)}
        <StartupLog
          {task}
          name={title}
          disabled={!!busy}
          dismiss={() => end(task)}
          inspect={() => inspect(task)}
        >
          {@render owner(task.chat, by)}
        </StartupLog>
      {/each}
      {#each issues as n (n.token)}
        {@render notice(n)}
      {/each}
    </div>
  {/if}
  {#if servers.length > 1 && sameSession}
    <hr class="my-1 border-border-subtle" />
    <button
      type="button"
      class="flex w-full items-center gap-2 rounded-8 px-2 py-2 text-status-danger-label hover:bg-status-danger-surface disabled:opacity-60"
      disabled={!!busy}
      onclick={stopAll}
    >
      <Icon name="stop" size={16} />{busy === 'all' ? 'Stopping…' : 'Stop all servers'}
    </button>
  {/if}
  {#if history.length || restores.length}
    <details bind:open={historyOpen} class="mt-1 border-t border-border-subtle">
      <summary
        class="px-2 py-2 text-caption text-content-secondary font-medium cursor-pointer rounded-8 hover:text-content-primary"
      >
        Stopped previews ({history.length + restores.length})
      </summary>
      {#each restores as n (n.token)}
        {@render notice(n)}
      {/each}
      {#each history as task (task.token)}
        {@render previewRow(task)}
      {/each}
    </details>
  {/if}
{/snippet}

{#if links.length || hasPreviews || terminalActivity.rows.some((row) => includes(row.chat))}
  <div class="resource-chips flex items-center gap-1.5 text-caption font-medium">
    <RunningTerminals
      {chat}
      {owners}
      {showTerminals}
      onshow={() => {
        if (tabs) {
          tabs.log = '';
          tabs.showBottom('servers');
        }
        onshow?.();
      }}
      inspect={inspectTerminal}
      {removed}
    />
    {#if links.length === 1}
      {@render pull(links[0], false)}
    {:else if links.length > 1}
      <ToolbarMenu
        label={links.length + ' pull requests'}
        class={button}
        align="start"
        width="w-72"
      >
        {#snippet trigger()}<Icon name="pull" size={16} />{links.length} PRs{/snippet}
        <p class="px-2.5 py-1.5 text-caption text-content-muted font-semibold">Pull requests</p>
        {#each links as link (link.repo + '#' + link.number)}
          {@render pull(link, true)}
        {/each}
      </ToolbarMenu>
    {/if}
    {#if !tabs && hasPreviews}
      <ToolbarMenu
        label={summary}
        bind:open={expanded}
        class="{button} {historyOnly ? 'text-content-muted' : ''}"
        align="start"
        width="w-96"
      >
        {#snippet trigger()}
          <Icon name="server" size={16} />
          <span class="preview-label">Previews</span>
          {#if attention}
            <Icon name="alert" size={15} class="text-status-caution-label" />
          {:else if active}
            <span
              class="size-1.5 rounded-full {ready.length
                ? 'bg-status-success'
                : 'bg-status-caution'}"
            ></span>
          {/if}
        {/snippet}
        <h2 class="mx-2 border-b border-border-subtle pb-2 pt-1.5 text-body font-semibold">
          Local previews
        </h2>
        {@render serviceRows()}
      </ToolbarMenu>
    {/if}
  </div>
{/if}
{#if tabs && local}
  {#if hasPreviews}
    {@render serviceRows()}
  {:else}
    <p class="p-2 text-content-secondary">No servers running for this chat.</p>
  {/if}
{/if}

<style>
  @container chat-header (max-width: 38rem) {
    .preview-label {
      display: none;
    }
  }
</style>
