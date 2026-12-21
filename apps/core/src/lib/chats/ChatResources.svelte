<script lang="ts">
  import Icon from '../ui/Icon.svelte';
  import { resources, respondToPreview, controlPreview, stopAllPreviews } from './pulls.svelte.ts';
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
  let expanded = $state(false);
  let busy = $state('');
  let region = $state<HTMLElement>();
  const uid = $props.id();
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

<svelte:window
  onpointerdown={(e) => {
    if (expanded && !region?.contains(e.target as Node)) expanded = false;
  }}
  onkeydown={(e) => {
    if (e.key === 'Escape') expanded = false;
  }}
/>
{#each notices as n (n.token)}
  <div class="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-content-secondary">
    <Icon name="server" size={14} />
    <span role="status" class="min-w-0 break-words">{n.message}</span>
    <button
      type="button"
      class="{chip} bg-surface-inset text-accent-label break-all disabled:opacity-60"
      disabled={!!busy}
      onclick={() => respond(n)}
      title={n.omit ? 'Skip only for this launch. Folder Settings stay unchanged.' : undefined}
    >
      {busy === n.token ? 'Starting…' : n.omit ? 'Start without ' + n.omit.join(', ') : 'Restart'}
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
{#if links.length || servers.length}
  <div
    bind:this={region}
    class="relative text-caption text-content-secondary mt-1 flex flex-wrap items-center gap-1 font-medium"
  >
    {#each links.slice(0, 2) as link (link.repo + '#' + link.number)}
      <a
        class="{chip} text-accent-label bg-surface-inset"
        href={'https://github.com/' + link.repo + '/pull/' + link.number}
        target="_blank"
        rel="noreferrer"
        title={link.repo +
          ' · ' +
          (link.kind === 'checkout' ? 'Checked out' : 'Published') +
          ' · ' +
          link.sha.slice(0, 8)}
      >
        <Icon name="pull" size={14} />PR #{link.number}<Icon name="external" size={11} />
      </a>
    {/each}
    {#if servers.length || links.length > 2}
      <button
        type="button"
        class="{chip} bg-surface-inset"
        aria-expanded={expanded}
        aria-controls={uid}
        onclick={() => (expanded = !expanded)}
      >
        {#if servers.length}<Icon name="server" size={14} />{servers.length}
          {servers.length === 1 ? 'service' : 'services'}{:else}+{links.length - 2} more{/if}
        <Icon name="chevron-down" size={13} class={expanded ? 'rotate-180' : ''} />
      </button>
      {#if expanded}
        <div
          id={uid}
          class="absolute start-0 top-full mt-1 z-30 w-80 max-w-[75vw] max-h-[50vh] overflow-auto rounded-12 border border-border-subtle bg-surface-card shadow-lg p-2"
        >
          {#if servers.length}
            <div class="flex items-center justify-between gap-2 px-2 py-1 text-content-muted">
              Running services
              {#if servers.length > 1}
                <button
                  type="button"
                  class="shrink-0 rounded-6 px-2 py-1 font-medium text-status-danger-label hover:bg-surface-card-hover disabled:opacity-60"
                  title="Stop all running services in this chat"
                  disabled={!!busy}
                  onclick={stopAll}
                >
                  {busy === 'all' ? 'Stopping…' : 'Stop all'}
                </button>
              {/if}
            </div>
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
                  class="ms-auto shrink-0 rounded-6 border border-border-subtle px-2 py-1 hover:text-status-danger-label"
                  disabled={!!busy}
                  title={s.dynamic ? 'Stop this command and all its ports' : 'Stop server'}
                  aria-label={s.dynamic
                    ? 'Stop command and all ports including ' + s.port
                    : 'Stop server on port ' + s.port}
                  onclick={() => act(s, 'stopPreview')}
                >
                  {s.dynamic ? 'Stop group' : 'Stop'}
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
          {/if}
          {#if links.length > 2}
            <div class="px-2 py-1 text-content-muted">Pull requests</div>
            {#each links as link}
              <a
                href={'https://github.com/' + link.repo + '/pull/' + link.number}
                target="_blank"
                rel="noreferrer"
                class="{chip} w-full text-accent-label"
              >
                <Icon name="pull" size={14} /><span class="truncate">
                  {link.repo} #{link.number}
                </span>
              </a>
            {/each}
          {/if}
        </div>
      {/if}
    {/if}
  </div>
{/if}
