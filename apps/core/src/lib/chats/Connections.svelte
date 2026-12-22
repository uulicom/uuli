<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send, Refused } from '../api.ts';
  import {
    directory,
    slugFor,
    importServer,
    keys,
    type Account,
    type Draft
  } from '../connections.ts';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  let { folder = '' }: { folder?: string } = $props();
  type Folder = {
    id: string;
    name: string;
    parent_id: string | null;
    mcp?: Record<string, string>;
    resolved?: Record<string, string>;
  };
  const api = '/api/connections';
  let data = $state<{ accounts: Account[]; folders: Folder[] }>({ accounts: [], folders: [] });
  let busy = $state(false),
    problem = $state(''),
    link = $state(''),
    filter = $state(''),
    question = $state(''),
    raw = $state('');
  let adding = $state(false),
    custom = $state(false),
    review = $state<Draft>(),
    slug = $state(''),
    reconnect = $state(''),
    active = $state('');
  let secrets = $state<Record<string, string>>({}),
    args = $state(''),
    names = $state(''),
    env = $state('');
  const field = 'field w-full px-3 py-2';
  async function load() {
    try {
      data = await get(api);
      if (link && data.accounts.some((a) => a.id === active && a.status === 'connected')) link = '';
    } catch {
      problem = 'Couldn’t load accounts.';
    }
  }
  onMount(() => {
    void load();
    const refresh = () => {
      if (link) void load();
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  });
  function edit(d: Draft, id = '', values: Record<string, string> = {}) {
    const { kind, label, description, config } = d;
    review = { kind, label, description, config: $state.snapshot(config) };
    reconnect = id;
    slug = slugFor(label);
    secrets = values;
    names = ('url' in config ? config.headerNames : config.secretEnvKeys)?.join(', ') ?? '';
    env = ('command' in config ? config.envKeys : [])?.join(', ') ?? '';
    args = 'command' in config ? JSON.stringify(config.args) : '[]';
    adding = true;
    problem = link = '';
  }
  function reset() {
    review = undefined;
    adding = false;
    raw = link = problem = '';
    secrets = {};
    custom = false;
  }
  async function act(action: string, body: object) {
    busy = true;
    problem = link = '';
    try {
      const result = await send<{ id: string; link?: string }>(api, 'POST', { action, ...body });
      if (action === 'create' || action === 'auth') reset();
      active = result.id;
      link = result.link ?? '';
    } catch (cause) {
      const status = cause instanceof Refused ? cause.status : 0;
      problem =
        status === 403
          ? 'Open Uuli for Mac or daily Dev to manage connections.'
          : status === 409
            ? 'Another account uses that slug. Choose a different slug.'
            : status === 502
              ? 'The connection test failed. Check the server and sign-in details, then try again.'
              : status === 400
                ? 'Check the account details and required fields.'
                : 'Couldn’t reach Uuli. Try again.';
    } finally {
      await load();
      busy = false;
    }
  }
  async function build() {
    busy = true;
    try {
      edit(await send<Draft>(api + '/assist', 'POST', { question }));
    } catch {
      problem = 'No verified setup found. Try the directory or enter the details yourself.';
    } finally {
      busy = false;
    }
  }
  function paste() {
    try {
      const p = importServer(raw);
      edit(p.draft, '', p.secrets);
      raw = '';
    } catch {
      problem =
        'Paste one server with a lowercase name. Keep secrets out of URLs and command arguments.';
    }
  }
  function connect() {
    if (!review) return;
    try {
      if ('command' in review.config) review.config.args = JSON.parse(args);
      const values = Object.fromEntries(keys(review.config).map((k) => [k, secrets[k]]));
      void (reconnect
        ? act('auth', { id: reconnect, values })
        : act('create', { account: { ...review, slug, secrets: values } }));
    } catch {
      problem = 'Enter arguments as a JSON array.';
    }
  }
  const split = (s: string) =>
    s
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
</script>

{#snippet binding(a: Account, f: Folder)}
  <label class="flex flex-wrap items-center justify-between gap-2 py-2">
    <span>{folder ? a.label : f.name} <small>{folder ? a.slug : ''}</small></span>
    <select
      disabled={busy}
      value={f.mcp?.[a.id] ?? (f.parent_id ? 'inherit' : 'off')}
      onchange={(e) => act('bind', { id: a.id, folder: f.id, access: e.currentTarget.value })}
    >
      {#if f.parent_id}<option value="inherit">
          Inherit ({f.resolved?.[a.id] === 'write'
            ? 'Read & write'
            : f.resolved?.[a.id] === 'read'
              ? 'Read only'
              : 'Off'})
        </option>{/if}
      <option value="off">Off</option><option value="read">Read only</option><option value="write">
        Read &amp; write
      </option>
    </select>
  </label>
{/snippet}
<div class={folder ? '' : 'mx-auto max-w-[59rem] space-y-5 p-5 sm:p-8'}>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h2 class="font-semibold">Connections</h2>
    {#if folder}<a class="text-accent-label" href="/agents?tab=connections">Manage accounts</a>
    {:else if !adding}<Button onclick={() => (adding = true)}>+ Add connection</Button>{/if}
  </div>
  {#if folder}
    <p>
      Changes save immediately. Read &amp; write allows automatic changes in Developer Mode Auto.
    </p>
    {#each data.folders.filter((f) => f.id === folder) as f}
      {#each data.accounts as a, i}
        {#if a.kind !== data.accounts[i - 1]?.kind}<h3 class="font-semibold mt-3">{a.kind}</h3>{/if}
        {@render binding(a, f)}
      {/each}
    {/each}
  {:else}
    <p>Connect apps and tools once (via MCP) so any model or agent you choose can use them.</p>
    {#if adding}
      <section class="grid gap-4 rounded-xl border border-border-subtle p-5">
        <div class="flex gap-4 text-small">
          <button
            onclick={() => {
              reset();
              adding = true;
            }}
          >
            Directory
          </button><button
            onclick={() => {
              reset();
              adding = custom = true;
            }}
          >
            Custom MCP / Paste JSON
          </button><button class="ms-auto" onclick={reset}>Cancel</button>
        </div>
        {#if review}
          {@const c = review.config}
          <p>
            Check the publisher and destination before connecting. AI suggestions may be unofficial.
            {#if c.docsUrl}<a
                class="text-accent-label"
                href={c.docsUrl}
                target="_blank"
                rel="noreferrer"
              >
                Check documentation · {new URL(c.docsUrl).hostname}
              </a>{/if}
          </p>
          <fieldset disabled={!!reconnect} class="grid gap-3 sm:grid-cols-2">
            <label>
              Account label<input
                class={field}
                bind:value={review.label}
                oninput={(e) => (slug = slugFor(e.currentTarget.value))}
              />
            </label>
            <label>Slug<input class={field} bind:value={slug} /></label>
            <label>Service kind<input class={field} bind:value={review.kind} /></label>
            <label>Description<input class={field} bind:value={review.description} /></label>
            {#if 'url' in c}
              <label>Remote HTTPS URL<input class={field} bind:value={c.url} /></label>
              <label>
                Authentication <select class={field} bind:value={c.auth}>
                  <option value="oauth">OAuth sign-in</option><option value="bearer">
                    Bearer token
                  </option><option value="headers">Custom headers</option><option value="none">
                    None
                  </option>
                </select>
              </label>
              {#if c.auth === 'headers'}<label>
                  Header names, comma separated<input
                    class={field}
                    bind:value={names}
                    oninput={(e) => (c.headerNames = split(e.currentTarget.value))}
                  />
                </label>{/if}
            {:else}
              <p class="sm:col-span-2">
                Local commands run as you with Mac and network access. They can install software.
                Only use a publisher you trust. Keep secrets out of arguments.
              </p>
              <label>Command<input class={field} bind:value={c.command} /></label>
              <label>Arguments as JSON<input class={field} bind:value={args} /></label>
              <label>
                Environment names<input
                  class={field}
                  bind:value={env}
                  oninput={(e) => (c.envKeys = split(e.currentTarget.value))}
                />
              </label>
              <label>
                Secret names<input
                  class={field}
                  bind:value={names}
                  oninput={(e) => (c.secretEnvKeys = split(e.currentTarget.value))}
                />
              </label>
            {/if}
          </fieldset>
          {#if 'url' in c && c.auth === 'oauth' && keys(c).length}
            <p>
              Register an OAuth app with this service. Add <code>
                {window.location.origin}/api/connections/callback
              </code> as its redirect URL. Enter its client ID and secret below.
            </p>
          {/if}
          {#each keys(c) as k}<label>
              {k} · Keychain<input
                class={field}
                type="password"
                autocomplete="off"
                bind:value={secrets[k]}
              />
            </label>{/each}
          {#if keys(c).length}<p>
              Get credentials from the service’s developer settings. Use only the permissions you
              need.
            </p>{/if}
          <Button disabled={busy} onclick={connect}>Connect &amp; test</Button>
        {:else if custom}
          <button
            onclick={() =>
              edit({
                label: 'Custom',
                kind: 'custom',
                description: 'Remote tools',
                config: { url: '', auth: 'none' }
              })}
          >
            Remote HTTP / SSE
          </button>
          <button
            onclick={() =>
              edit({
                label: 'Custom',
                kind: 'custom',
                description: 'Local tools',
                config: { command: '', args: [] }
              })}
          >
            Local Stdio
          </button>
          <textarea class={field} placeholder="Paste MCP JSON" bind:value={raw}></textarea><Button
            onclick={paste}
          >
            Review import
          </Button>
        {:else}
          <h3>Set up with AI</h3>
          <p class="text-small text-content-secondary">
            Your primary AI may search the web for this description. Leave out account details and
            keys.
          </p>
          <input
            class={field}
            placeholder="Describe what you want to connect, like my second Linear workspace"
            bind:value={question}
          />
          <Button disabled={busy || !question.trim()} onclick={build}>Build with AI</Button>
          <div class="grid gap-3 sm:grid-cols-3">
            {#each directory as d}
              <button
                class="rounded-xl border border-border-subtle p-4 text-start hover:text-accent-label"
                onclick={() => edit(d)}
              >
                <strong>{d.label.split(' ·')[0]}</strong><span
                  class="block text-small text-content-secondary"
                >
                  {d.description}
                </span>
              </button>
            {/each}
          </div>
        {/if}
      </section>
    {/if}
    {#if link}<a class="text-accent-label" href={link} target="_blank" rel="noreferrer">
        Continue sign-in at {new URL(link).hostname}
      </a>{/if}
    <div class="flex gap-4">
      <input class={field} placeholder="Filter by service or account" bind:value={filter} /><button
        onclick={load}
      >
        Refresh
      </button>
    </div>
    {#each data.accounts.filter((a) => (a.kind + ' ' + a.label + ' ' + a.slug)
        .toLowerCase()
        .includes(filter.toLowerCase())) as a (a.id)}
      {@const reads = a.tools.filter((t) => (t.accessOverride ?? t.access) === 'read').length}
      <section class="grid gap-3 border-t border-border-subtle py-4">
        <h3 class="flex items-center gap-2 font-semibold">
          <Icon name="key" />{a.label}
          <span class="rounded-full bg-accent-surface px-2 text-small">
            {'url' in a.config ? 'Remote' : 'Local'}
          </span>
        </h3>
        <p class="text-small">
          {a.slug} · ● {a.status === 'connected'
            ? 'Connected'
            : a.status === 'needs_auth'
              ? 'Sign in needed'
              : a.status} · {a.tools.length} tools · {reads} read, {a.tools.length - reads} write
        </p>
        <p>
          {data.folders
            .filter((f) => ['read', 'write'].includes(f.resolved?.[a.id] ?? ''))
            .map((f) => f.name)
            .join(', ') || 'Off in all folders'}
        </p>
        <div class="flex flex-wrap gap-4 text-small text-accent-label">
          <button disabled={busy} onclick={() => act('sync', { id: a.id })}>
            Test &amp; refresh tools
          </button>
          <button onclick={() => edit(a, a.id)}>Reconnect / Sign in</button>
          <button onclick={() => edit({ ...a, label: a.label + ' 2' })}>
            Duplicate for another account
          </button>
        </div>
        <details open={active === a.id && a.status === 'connected'}>
          <summary>Where should this be available?</summary>
          <p class="text-small text-content-secondary">
            New accounts start off. Read &amp; write permits automatic changes in Developer Mode
            Auto. Changes save immediately.
          </p>
          {#if !data.folders.length}<p>
              Create a chat folder to enable this account.
            </p>{/if}{#each data.folders as f}{@render binding(a, f)}{/each}
        </details>
        <details>
          <summary>Inspect tools</summary>
          <p class="text-small text-content-secondary">
            Only mark a tool as Read if you trust it to leave the account unchanged. Read tools can
            run without asking, even in Plan.
          </p>
          {#each a.tools as t}
            <label class="block py-2">
              {t.name} · {t.description}
              <select
                disabled={busy}
                value={t.accessOverride ?? ''}
                onchange={(e) =>
                  act('override', { id: a.id, tool: t.name, access: e.currentTarget.value })}
              >
                <option value="">Default ({t.access})</option><option value="read">
                  Read
                </option><option value="write">Write</option>
              </select>
            </label>
          {/each}
        </details>
        <details>
          <summary>Edit or remove</summary>
          <label>Account label<input class={field} bind:value={a.label} /></label><label>
            Slug<input class={field} bind:value={a.slug} />
          </label>
          <button
            disabled={busy}
            onclick={() => act('rename', { id: a.id, label: a.label, slug: a.slug })}
          >
            Save name
          </button>
          <button
            class="ms-5"
            disabled={busy}
            onclick={() => {
              if (confirm('Remove this account, credentials, local state and folder access?'))
                void act('remove', { id: a.id });
            }}
          >
            Remove
          </button>
        </details>
      </section>
    {/each}
  {/if}
  {#if problem}<p role="alert">{problem}</p>{/if}
  {#if busy}<p role="status">Checking connection…</p>{/if}
</div>
