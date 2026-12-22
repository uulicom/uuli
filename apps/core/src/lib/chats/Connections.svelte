<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send, Refused } from '../api.ts';
  import {
    directory,
    slugFor,
    importServer,
    serverNames,
    serviceName,
    keys,
    type Account,
    type Draft
  } from '../connections.ts';
  import Button from '../ui/Button.svelte';
  import Confirm from '../ui/Confirm.svelte';
  import Dropdown from '../ui/Dropdown.svelte';
  import Icon, { type IconName } from '../ui/Icon.svelte';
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
    assisted = $state(false),
    review = $state<Draft>(),
    slug = $state(''),
    reconnect = $state(''),
    active = $state('');
  let secrets = $state<Record<string, string>>({}),
    args = $state(''),
    names = $state(''),
    env = $state('');
  const field = 'field w-full px-3 py-2 text-body font-normal';
  const icons = new Map<string, IconName>([
    ['linear', 'list'],
    ['github', 'pull'],
    ['notion', 'book'],
    ['cloudflare', 'globe'],
    ['neon', 'server'],
    ['sentry', 'alert'],
    ['figma', 'layers'],
    ['stripe', 'money'],
    ['posthog', 'usage'],
    ['slack', 'chat'],
    ['gmail', 'mail']
  ]);
  const accessOptions = [
    { value: 'off', label: 'Off' },
    { value: 'read', label: 'Read only' },
    { value: 'write', label: 'Read & write' }
  ];
  const authOptions = [
    { value: 'oauth', label: 'OAuth sign-in' },
    { value: 'bearer', label: 'Bearer token' },
    { value: 'headers', label: 'Custom headers' },
    { value: 'none', label: 'None' }
  ] as const;
  let removing = $state<Account>();
  let choices = $state<string[]>([]);
  let selected = $state('');
  function statusText(status: string) {
    switch (status) {
      case 'connected':
        return 'This account is connected.';
      case 'needs_auth':
        return 'Sign in again to use this account.';
      case 'disabled':
        return 'This account is turned off. Reconnect to use it again.';
      default:
        return 'Uuli couldn’t reach this account. Check the server and reconnect.';
    }
  }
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
    assisted = false;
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
    choices = [];
    selected = '';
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
      if (action === 'create') filter = '';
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
      assisted = true;
    } catch {
      problem = 'No verified setup found. Try the directory or enter the details yourself.';
    } finally {
      busy = false;
    }
  }
  function paste() {
    try {
      problem = '';
      if (!choices.length) {
        const names = serverNames(raw);
        if (names.length > 1) {
          choices = names;
          selected = names[0];
          return;
        }
      }
      const p = importServer(raw, choices.length ? selected : undefined);
      choices = [];
      edit(p.draft, '', p.secrets);
      raw = '';
    } catch {
      problem =
        'Check the selected server’s URL or command in the MCP JSON. Keep secrets out of URLs and command arguments.';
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
  {@const name = folder ? a.label : f.name}
  {@const inherited = accessOptions.find((o) => o.value === f.resolved?.[a.id])?.label ?? 'Off'}
  <div class="row flex flex-wrap items-center justify-between gap-2 p-2 text-body">
    <span>
      {name}
      {#if folder}<span class="text-small text-content-secondary">{a.slug}</span>{/if}
    </span>
    <Dropdown
      size="sm"
      label={`Access for ${a.label} in ${f.name}`}
      disabled={busy}
      value={f.mcp?.[a.id] ?? (f.parent_id ? 'inherit' : 'off')}
      options={f.parent_id
        ? [
            { value: 'inherit', label: f.mcp?.[a.id] ? 'Inherit' : `Inherit (${inherited})` },
            ...accessOptions
          ]
        : accessOptions}
      onchange={(access) => act('bind', { id: a.id, folder: f.id, access })}
    />
  </div>
{/snippet}
<div
  class={folder ? 'space-y-2 text-body' : 'mx-auto max-w-[60rem] space-y-3 p-6 text-body sm:p-9'}
>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h2 class={folder ? 'text-heading font-semibold' : 'text-title font-semibold'}>Connections</h2>
    {#if folder}<a class="text-accent-label" href="/agents?tab=connections">Manage accounts</a>
    {:else if !adding}<Button onclick={() => (adding = true)}>+ Add connection</Button>{/if}
  </div>
  {#if folder}
    <p>
      Changes save immediately. Read &amp; write allows automatic changes in Developer Mode Auto.
    </p>
    {#each data.folders.filter((f) => f.id === folder) as f}
      {#each data.accounts as a, i}
        {#if a.kind !== data.accounts[i - 1]?.kind}<h3
            class="mt-3 flex items-center gap-2 text-small font-semibold"
          >
            <Icon name={icons.get(a.kind) ?? 'app'} />{serviceName(a.kind)}
          </h3>{/if}
        {@render binding(a, f)}
      {/each}
    {/each}
  {:else}
    <p>Connect apps and tools once (via MCP) so any model or agent you choose can use them.</p>
    {#if adding}
      <section class="card grid gap-4 p-4">
        <div class="flex flex-wrap gap-2 text-small">
          <Button
            variant="secondary"
            size="sm"
            onclick={() => {
              reset();
              adding = true;
            }}
          >
            Directory
          </Button><Button
            variant="secondary"
            size="sm"
            onclick={() => {
              reset();
              adding = custom = true;
            }}
          >
            Custom MCP / Paste JSON
          </Button><Button variant="quiet" size="sm" class="ms-auto" onclick={reset}>Cancel</Button>
        </div>
        {#if review}
          {@const c = review.config}
          <p>
            Check the publisher and destination before connecting.
            {#if assisted}AI suggestions may be unofficial.{/if}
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
            <label class="grid gap-1 text-small font-medium">
              Account label<input
                class={field}
                bind:value={review.label}
                oninput={(e) => (slug = slugFor(e.currentTarget.value))}
              />
            </label>
            <label class="grid gap-1 text-small font-medium">
              Slug<input class={field} bind:value={slug} />
            </label>
            <label class="grid gap-1 text-small font-medium">
              Service kind<input class={field} bind:value={review.kind} />
            </label>
            <label class="grid gap-1 text-small font-medium">
              Description<input class={field} bind:value={review.description} />
            </label>
            {#if 'url' in c}
              <label class="grid gap-1 text-small font-medium">
                Remote HTTPS URL<input class={field} bind:value={c.url} />
              </label>
              <div class="grid gap-1 text-small font-medium">
                Authentication
                <Dropdown
                  label="Authentication"
                  disabled={!!reconnect}
                  bind:value={c.auth}
                  options={authOptions}
                />
              </div>
              {#if c.auth === 'headers'}<label class="grid gap-1 text-small font-medium">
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
              <label class="grid gap-1 text-small font-medium">
                Command<input class={field} bind:value={c.command} />
              </label>
              <label class="grid gap-1 text-small font-medium">
                Arguments as JSON<input class={field} bind:value={args} />
              </label>
              <label class="grid gap-1 text-small font-medium">
                Environment names<input
                  class={field}
                  bind:value={env}
                  oninput={(e) => (c.envKeys = split(e.currentTarget.value))}
                />
              </label>
              <label class="grid gap-1 text-small font-medium">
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
          {#each keys(c) as k}<label class="grid gap-1 text-small font-medium">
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
          <Button
            variant="secondary"
            size="sm"
            onclick={() =>
              edit({
                label: 'Custom',
                kind: 'custom',
                description: 'Remote tools',
                config: { url: '', auth: 'none' }
              })}
          >
            Remote HTTP / SSE
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onclick={() =>
              edit({
                label: 'Custom',
                kind: 'custom',
                description: 'Local tools',
                config: { command: '', args: [] }
              })}
          >
            Local Stdio
          </Button>
          <label class="grid gap-1 text-small font-medium">
            Paste MCP JSON<textarea
              class={field}
              rows="5"
              spellcheck="false"
              bind:value={raw}
              oninput={() => {
                choices = [];
                problem = '';
              }}></textarea>
          </label>
          {#if choices.length}
            <div class="grid gap-1 text-small font-medium">
              Choose a server to import
              <Dropdown
                label="Server to import"
                bind:value={selected}
                options={choices.map((name) => ({ label: name, value: name }))}
              />
            </div>
          {/if}<Button onclick={paste}>Review import</Button>
        {:else}
          <h3 class="text-heading font-semibold">Set up with AI</h3>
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
                type="button"
                class="card liftable grid gap-1 p-4 text-start hover:text-accent-label"
                onclick={() => edit(d)}
              >
                <strong class="flex items-center gap-2 text-body">
                  <Icon name={icons.get(d.kind) ?? 'app'} />{serviceName(d.kind)}
                </strong><span class="block text-small text-content-secondary">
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
      <input class={field} placeholder="Filter by service or account" bind:value={filter} /><Button
        variant="secondary"
        size="sm"
        onclick={load}
      >
        Refresh
      </Button>
    </div>
    {#each data.accounts.filter((a) => (a.kind + ' ' + a.label + ' ' + a.slug)
        .toLowerCase()
        .includes(filter.toLowerCase())) as a (a.id)}
      {@const reads = a.tools.filter((t) => (t.accessOverride ?? t.access) === 'read').length}
      <section class="card grid gap-3 p-4 wrap-anywhere">
        <h3 class="flex items-center gap-2 text-heading font-semibold">
          <Icon name={icons.get(a.kind) ?? 'app'} />{a.label}
          <span class="rounded-full bg-accent-surface px-2 text-small">
            {'url' in a.config ? 'Remote' : 'Local'}
          </span>
        </h3>
        <p class="text-small text-content-secondary">
          {a.slug} · {a.tools.length} tools · {reads} read, {a.tools.length - reads} write
        </p>
        <p class="flex items-center gap-2 text-body">
          <span
            class={`size-2 shrink-0 rounded-full ${a.status === 'connected' ? 'bg-status-success' : 'bg-status-caution'}`}
          ></span>{statusText(a.status)}
        </p>
        <p>
          {data.folders
            .filter((f) => ['read', 'write'].includes(f.resolved?.[a.id] ?? ''))
            .map((f) => f.name)
            .join(', ') || 'Off in all folders'}
        </p>
        <div class="flex flex-wrap gap-2 text-small">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onclick={() => act('sync', { id: a.id })}
          >
            Test &amp; refresh tools
          </Button>
          <Button variant="secondary" size="sm" onclick={() => edit(a, a.id)}>
            {a.status === 'needs_auth' ? 'Sign in again' : 'Reconnect'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onclick={() => edit({ ...a, label: a.label + ' 2' })}
          >
            Duplicate for another account
          </Button>
        </div>
        <details open={active === a.id && a.status === 'connected'}>
          <summary class="row cursor-pointer p-2 text-small font-semibold">
            Where should this be available?
          </summary>
          <p class="text-small text-content-secondary">
            New accounts start off. Read &amp; write permits automatic changes in Developer Mode
            Auto. Changes save immediately.
          </p>
          {#if !data.folders.length}<p>
              Create a chat folder to enable this account.
            </p>{/if}{#each data.folders as f}{@render binding(a, f)}{/each}
        </details>
        <details class="space-y-2">
          <summary class="row cursor-pointer p-2 text-small font-semibold">Inspect tools</summary>
          <p class="text-small text-content-secondary">
            Only mark a tool as Read if you trust it to leave the account unchanged. Read tools can
            run without asking, even in Plan.
          </p>
          {#each a.tools as t}
            <div class="row flex flex-wrap items-center justify-between gap-2 p-2">
              <div class="min-w-0 flex-1 basis-48">
                <span class="font-medium">{t.name}</span>
                <span class="rounded-6 bg-accent-surface px-2 text-caption">
                  {(t.accessOverride ?? t.access) === 'read' ? 'Read' : 'Write'}
                </span>
                <p class="text-small text-content-secondary">{t.description}</p>
              </div>
              <Dropdown
                label={`Access for ${t.name}`}
                size="sm"
                disabled={busy}
                value={t.accessOverride ?? ''}
                options={[
                  { value: '', label: `Default (${t.access === 'read' ? 'Read' : 'Write'})` },
                  { value: 'read', label: 'Read' },
                  { value: 'write', label: 'Write' }
                ]}
                onchange={(access) => act('override', { id: a.id, tool: t.name, access })}
              />
            </div>
          {/each}
        </details>
        <details class="space-y-2">
          <summary class="row cursor-pointer p-2 text-small font-semibold">Edit or remove</summary>
          <label class="grid gap-1 text-small font-medium">
            Account label<input class={field} bind:value={a.label} />
          </label><label class="grid gap-1 text-small font-medium">
            Slug<input class={field} bind:value={a.slug} />
          </label>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onclick={() => act('rename', { id: a.id, label: a.label, slug: a.slug })}
          >
            Save name
          </Button>
          <Button variant="danger" size="sm" disabled={busy} onclick={() => (removing = a)}>
            Remove
          </Button>
        </details>
      </section>
    {/each}
  {/if}
  {#if problem}<p class="text-small text-status-danger-label" role="alert">{problem}</p>{/if}
  {#if busy}<p role="status">Checking connection…</p>{/if}
</div>

{#if removing}
  {@const account = removing}
  <Confirm
    title={`Remove ${account.label} (${account.slug})?`}
    confirm="Remove account"
    {busy}
    oncancel={() => (removing = undefined)}
    onconfirm={async () => {
      await act('remove', { id: account.id });
      removing = undefined;
    }}
  >
    This deletes this account’s credentials and local data from this Mac and removes access in every
    folder. You can’t undo this.
  </Confirm>
{/if}
