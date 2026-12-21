<script lang="ts">
  import { tick } from 'svelte';
  import { send } from '../api.ts';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import { pullLabels, watching } from './pull-status.ts';

  import { serviceId, type LinkedPull, type PreviewActivity } from './resources.ts';
  import Icon from '../ui/Icon.svelte';
  import {
    resources,
    respondToPreview,
    controlPreview,
    stopAllPreviews,
    pulls,
    refresh
  } from './pulls.svelte.ts';
  import { serviceLabel, type PreviewNotice, type Preview } from './resources.ts';
  let { chat }: { chat: string } = $props();
  const links = $derived(resources.links[chat] ?? []);
  const servers = $derived(resources.servers.filter((s) => s.chat === chat));
  const notices = $derived(resources.notices?.filter((n) => n.chat === chat) ?? []);
  async function respond(n: PreviewNotice, dismiss = false) {
    if (busy) return;
    busy = dismiss ? 'dismiss' : n.token;
    try {
      await respondToPreview(n, dismiss);
    } finally {
      busy = '';
    }
  }
  const tasks = $derived(resources.activity?.filter((row) => row.chat === chat) ?? []);
  const uid = $props.id();
  let viewer = $state<HTMLDialogElement>();
  let selected = $state<PreviewActivity>();
  let output = $state('');
  let follow = $state(true);
  let pane = $state<HTMLElement>();
  const readLog = (s: PreviewActivity, action?: 'stop' | 'dismiss') =>
    send<{ text?: string; exit?: string }>(
      '/api/chats/' + encodeURIComponent(s.chat) + '/work',
      'POST',
      { session: s.session, previewOutput: s.token, action }
    );
  async function end(s: PreviewActivity) {
    if (busy) return;
    busy = s.token;
    try {
      await readLog(s, s.exit ? 'dismiss' : 'stop');
      if (selected?.token === s.token) viewer?.close();
      await refresh();
    } catch {
      output = 'The service list changed. Check the latest status.';
    } finally {
      busy = '';
    }
  }
  function inspect(row: PreviewActivity) {
    expanded = false;
    output = '';
    follow = true;
    selected = row;
    void tick().then(() => viewer?.showModal());
  }
  $effect(() => {
    const row = selected;
    if (!row) return;
    if (chat !== row.chat) {
      viewer?.close();
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function loadLog(target: PreviewActivity) {
      try {
        const result = await readLog(target);
        if (stopped) return;
        if (result.text === undefined) {
          output = 'This service has stopped.';
          return;
        }
        output = result.text;
        await tick();
        if (stopped) return;
        if (follow && pane) pane.scrollTop = pane.scrollHeight;
        if (result.exit) {
          if (!target.exit) selected = { ...target, exit: result.exit };
          return;
        }
      } catch {
        if (!stopped) output = 'Waiting for the service…';
      }
      if (!stopped) timer = setTimeout(() => void loadLog(target), 600);
    }
    void loadLog(row);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });
  let expanded = $state(false);
  $effect(() => {
    if (!servers.length) expanded = false;
  });
  let busy = $state('');
  const button =
    'inline-flex items-center gap-1.5 rounded-8 h-7 px-2 bg-surface-card hover:bg-surface-inset whitespace-nowrap';
  const summary = $derived(servers.length + (servers.length === 1 ? ' service' : ' services'));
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

<dialog
  bind:this={viewer}
  aria-labelledby={uid + '-title'}
  onclose={() => {
    selected = undefined;
    output = '';
  }}
  class="m-auto w-[calc(100%-2rem)] max-w-3xl rounded-16 border border-border-control bg-surface-card text-content-primary shadow-3 backdrop:bg-surface-window/70"
>
  {#if selected}
    <header class="flex items-center gap-3 px-4 py-3">
      <Icon name="server" size={16} />
      <h2 id={uid + '-title'} class="min-w-0 flex-1 truncate text-body font-semibold">
        {serviceLabel(selected) || 'Development server'} · Logs
      </h2>
      <button type="button" class={chip} aria-label="Close logs" onclick={() => viewer?.close()}>
        <Icon name="x" size={16} />
      </button>
    </header>
    <pre
      bind:this={pane}
      role="region"
      aria-label="Server output"
      class="copyable h-[min(54dvh,34rem)] overflow-auto bg-surface-inset p-4 font-mono text-caption whitespace-pre-wrap break-all"
      onscroll={() => {
        if (pane) follow = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 8;
      }}>{output || 'Waiting for output…'}</pre>
    <footer class="flex items-center gap-3 px-4 py-3 text-caption text-content-secondary">
      <span class="flex-1">{selected.exit || 'Live · Last 300 lines'}</span>
      {#if !follow}
        <button
          type="button"
          class="{chip} text-accent-label"
          onclick={() => {
            follow = true;
            if (pane) pane.scrollTop = pane.scrollHeight;
          }}
        >
          Jump to latest
        </button>
      {/if}
      {#if !selected.exit}<button
          type="button"
          disabled={!!busy}
          class="{chip} text-status-danger-label"
          onclick={() => selected && end(selected)}
        >
          Stop
        </button>{/if}
    </footer>
  {/if}
</dialog>
{#each tasks as task (task.token)}
  <div
    data-development-row
    class="mt-1 flex items-center gap-2 text-caption text-content-secondary"
  >
    <Icon name="server" size={14} />
    <span class="min-w-0 truncate">
      {serviceLabel(task) || 'Development server'} · {task.exit || 'Starting…'}
    </span>
    <button type="button" class="{chip} text-accent-label" onclick={() => inspect(task)}>
      Logs
    </button>
    <button type="button" class={chip} disabled={!!busy} onclick={() => end(task)}>
      {task.exit ? 'Dismiss' : 'Stop'}
    </button>
  </div>
{/each}
{#each notices as n (n.token)}
  <div
    data-development-row
    class="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-content-secondary"
  >
    <Icon name="server" size={14} />
    <span role="status" class="min-w-0 break-words">{n.message}</span>
    <button
      type="button"
      class="{chip} bg-surface-inset text-accent-label break-all disabled:opacity-60"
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
      class="{chip} text-accent-label"
      href={'/folders/' + encodeURIComponent(n.folder) + '?tab=development'}
    >
      Open Folder Settings
    </a>
    <button
      type="button"
      class={chip}
      aria-label={'Dismiss notice for ' + n.configuration}
      disabled={!!busy}
      onclick={() => respond(n, true)}
    >
      <Icon name="x" size={13} />
    </button>
  </div>
{/each}

{#snippet pull(link: LinkedPull, detailed: boolean)}
  {@const label =
    link.repo + ' #' + link.number + ' · ' + status(link) + ' · ' + link.sha.slice(0, 8)}
  <a
    href={'https://github.com/' + link.repo + '/pull/' + link.number}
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
    {:else}#{link.number}{/if}
  </a>
{/snippet}
{#if links.length || servers.length}
  <div class="resource-chips flex items-center gap-1.5 text-caption font-medium">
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
    {#if servers.length}
      {@const ready = servers.filter((s) => s.ready).length}
      <ToolbarMenu
        label={summary + ', ' + ready + ' ready'}
        bind:open={expanded}
        class={button}
        align="start"
        width="w-80"
      >
        {#snippet trigger()}
          <Icon name="server" size={16} />{servers.length}
          <span
            class="size-1.5 rounded-full {ready === servers.length
              ? 'bg-status-success'
              : 'bg-status-caution'}"
          ></span>
        {/snippet}
        <p class="px-2 py-1.5 text-caption font-semibold text-content-muted">Running servers</p>
        {#each servers as s (s.token)}
          {@const label = serviceLabel(s)}
          <div class="flex items-center gap-2 rounded-8 px-2 py-2 hover:bg-surface-card-hover">
            <span
              class="size-2 shrink-0 rounded-full {s.ready
                ? 'bg-status-success'
                : 'bg-content-muted'}"
            ></span>
            <button
              type="button"
              class="min-w-0 text-start text-small {s.ready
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
                  {#if label}<span class="truncate">{label}</span>{/if}
                  {#if s.trusted}<span class="shrink-0">{label ? '· ' : ''}Mac user</span>{/if}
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

        {#if servers.length > 1}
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
      </ToolbarMenu>
    {/if}
  </div>
{/if}
