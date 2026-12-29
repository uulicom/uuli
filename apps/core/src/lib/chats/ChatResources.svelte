<script lang="ts">
  import { reviewURL, reviewNumber } from './forge.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { onDestroy, tick, untrack } from 'svelte';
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
  const ready = $derived(servers.filter((s) => s.ready).length);
  const attention = $derived(failures.length + notices.length);
  const hasPreviews = $derived(!!(active || attention || history.length));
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
  $effect(() => {
    if (!hasPreviews) expanded = false;
  });
  let busy = $state('');
  const button =
    'inline-flex items-center gap-1.5 rounded-8 h-7 px-2 bg-surface-card hover:bg-surface-inset whitespace-nowrap';
  const summary = $derived(
    [
      active && active + (active === 1 ? ' service' : ' services') + ', ' + ready + ' ready',
      attention &&
        attention + (attention === 1 ? ' server needs attention' : ' servers need attention'),
      history.length &&
        history.length + (history.length === 1 ? ' stopped server' : ' stopped servers')
    ]
      .filter(Boolean)
      .join(', ')
  );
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
{#snippet owner(id: string)}
  {#if owners?.has(id)}
    <a
      class="block truncate text-caption text-accent-label hover:underline"
      href={'/chats/' + encodeURIComponent(id)}
      title={owners.get(id)}
    >
      {owners.get(id)}
    </a>
  {/if}
{/snippet}
{#snippet activityRow(task: PreviewActivity)}
  {@const label = serviceLabel(task) || 'Development server'}
  <div class="flex items-center gap-2 px-2 py-2 rounded-8 hover:bg-surface-card-hover">
    {#if task.exit}
      <Icon name="clock" size={15} class="shrink-0 text-content-muted" />
    {:else}
      <span
        class="size-3 shrink-0 rounded-full border-2 border-accent-line border-t-accent motion-safe:animate-spin"
      ></span>
    {/if}
    <div class="min-w-0 flex-1">
      <div class="font-medium wrap-anywhere">{label}</div>
      <div class="text-caption text-content-secondary wrap-anywhere" title={task.exit}>
        {task.exit === 'Server exited with code 0.'
          ? 'Exit code 0'
          : task.exit || 'Starting…'}{task.port ? ' · Port ' + task.port : ''}
      </div>
      {@render owner(task.chat)}
    </div>
    <button type="button" class="{chip} shrink-0 text-accent-label" onclick={() => inspect(task)}>
      Logs
    </button>
    <button
      type="button"
      class="{chip} shrink-0 text-content-secondary disabled:opacity-60"
      title={(task.exit ? 'Dismiss ' : 'Stop ') + label}
      disabled={!!busy}
      onclick={() => end(task)}
    >
      {task.exit ? 'Dismiss' : 'Stop'}
    </button>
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
              ? 'Restart previous servers'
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
{#if links.length || hasPreviews || terminalActivity.rows.some((row) => includes(row.chat))}
  <div class="resource-chips flex items-center gap-1.5 text-caption font-medium">
    <RunningTerminals
      {chat}
      {owners}
      {showTerminals}
      {onshow}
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
    {#if hasPreviews}
      <ToolbarMenu
        label={summary}
        bind:open={expanded}
        class="{button} {historyOnly ? 'text-content-muted' : ''}"
        align="start"
        width="w-96"
      >
        {#snippet trigger()}
          <Icon name="server" size={16} />
          {#if active}<span class="tabular-nums">{active}</span>{/if}
          {#if attention}
            <Icon name="alert" size={15} class="text-status-caution-label" />
          {:else if active}
            <span
              class="size-1.5 rounded-full {ready === active
                ? 'bg-status-success'
                : 'bg-status-caution'}"
            ></span>
          {/if}
        {/snippet}
        <div class="px-2 py-2 flex items-baseline justify-between flex-wrap gap-1">
          <h2 class="text-body font-semibold">Preview servers</h2>
          {#if active}<span class="text-caption text-content-secondary">
              {ready} of {active} ready
            </span>{/if}
        </div>
        {#if attention}
          <div class="border-t border-border-subtle pt-2 pb-1">
            <h3
              class="px-2 inline-flex items-center gap-1.5 text-caption font-semibold text-status-caution-label"
            >
              <Icon name="alert" size={14} /> Needs attention · {attention}
            </h3>
            {#each failures as task (task.token)}
              <div class="startup my-1">
                {#if owners?.has(task.chat)}
                  <div class="px-2 pt-1">{@render owner(task.chat)}</div>
                {/if}
                <StartupLog
                  {task}
                  disabled={!!busy}
                  dismiss={() => end(task)}
                  inspect={() => inspect(task)}
                />
              </div>
            {/each}
            {#each notices as n (n.token)}
              {@render notice(n)}
            {/each}
          </div>
        {/if}
        {#if active}
          <h3
            class="px-2 pt-2 pb-1 border-t border-border-subtle text-caption font-semibold text-content-secondary"
          >
            Active
          </h3>
        {/if}
        {#each starting as task (task.token)}
          {@render activityRow(task)}
        {/each}
        {#each servers as s (s.token)}
          {@const label = serviceLabel(s)}
          <div class="flex items-center gap-2 rounded-8 px-2 py-2 hover:bg-surface-card-hover">
            <span
              class="size-2 shrink-0 rounded-full {s.ready
                ? 'bg-status-success'
                : 'bg-content-muted'}"
            ></span>
            <div class="min-w-0 flex-1">
              <button
                type="button"
                class="max-w-full text-start text-small {s.ready
                  ? 'text-accent-label'
                  : 'text-content-secondary'}"
                disabled={!s.ready || !!busy}
                onclick={() => act(s, 'openPreview')}
                title={s.ready
                  ? s.browser && s.browser !== 'Default'
                    ? 'Open in ' + s.browser
                    : 'Open in default browser'
                  : s.httpStatus
                    ? 'Server running. HEAD / returned HTTP ' + s.httpStatus
                    : 'Waiting for the server'}
              >
                {#if label || s.trusted}
                  <span class="flex items-center gap-1 text-caption text-content-secondary">
                    {#if label}<span class="truncate text-small font-medium text-content-primary">
                        {label}
                      </span>{/if}
                    {#if s.trusted}<span class="shrink-0">
                        {label ? '· ' : ''}{platform.os === 'linux'
                          ? 'Your account'
                          : platform.words.computer + ' user'}
                      </span>{/if}
                  </span>
                {/if}
                <span class="flex items-center gap-1.5 {s.ready ? 'hover:underline' : ''}">
                  <span class="truncate">127.0.0.1:{s.port}</span>
                  {#if s.ready}
                    <Icon name="external" size={13} />
                  {:else}
                    <span class="shrink-0 text-caption text-content-muted">
                      {s.httpStatus ? 'HTTP ' + s.httpStatus : 'Starting'}
                    </span>
                  {/if}
                </span>
              </button>
              {@render owner(s.chat)}
            </div>
            <button
              type="button"
              class="{chip} ms-auto text-accent-label"
              onclick={() => inspect({ ...s, token: serviceId(s) })}
            >
              Logs
            </button>
            <button
              type="button"
              class="shrink-0 rounded-6 p-1.5 hover:bg-status-danger-surface hover:text-status-danger-label"
              disabled={!!busy}
              title={s.dynamic ? 'Stop this command and all its ports' : 'Stop server'}
              aria-label={s.dynamic
                ? 'Stop command and all ports including ' + s.port
                : 'Stop server on port ' + s.port}
              onclick={() => act(s, 'stopPreview')}
            >
              {#if s.dynamic}Stop group{:else}<Icon name="stop" size={16} />{/if}
            </button>
          </div>
          {#if s.endpoints?.length}
            {@const sites = s.endpoints.filter((p) => p.ready)}
            {#if sites.length}
              <details class="ps-6 pe-2 pb-1">
                <summary class="cursor-pointer text-content-secondary">
                  {sites.length} more {sites.length === 1 ? 'address' : 'addresses'}
                </summary>
                {#each sites as port (port.token)}
                  <button
                    type="button"
                    class="block text-accent-label py-1 hover:underline"
                    disabled={!!busy}
                    onclick={() => act(port, 'openPreview')}
                  >
                    127.0.0.1:{port.port}
                  </button>
                {/each}
              </details>
            {/if}
            {#if s.endpoints.length > sites.length}
              <p class="ps-6 pe-2 pb-1 text-caption text-content-muted">
                {s.endpoints.length - sites.length} other ports without a ready page
              </p>
            {/if}
          {/if}
        {/each}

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
        {#if history.length}
          <details open={historyOnly} class="mt-1 border-t border-border-subtle">
            <summary
              class="px-2 py-2 text-caption text-content-secondary font-semibold cursor-pointer rounded-8 hover:text-content-primary"
            >
              Stopped · {history.length}
            </summary>
            {#each history as task (task.token)}
              {@render activityRow(task)}
            {/each}
          </details>
        {/if}
      </ToolbarMenu>
    {/if}
  </div>
{/if}
