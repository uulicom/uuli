<script lang="ts">
  import { watch } from '#lib/shell/watch.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { onMount, tick } from 'svelte';
  import { folders as chatFolders } from './folders.svelte.ts';
  import { get, send, Refused } from '../api.ts';
  import {
    directory,
    credentialStoreError,
    folderTree,
    directoryMatch,
    registeredClient,
    connectionClient,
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
  const windows = $derived(platform.os === 'win32');
  const storageHint = $derived(
    platform.os === 'linux'
      ? 'Uuli couldn’t use your keyring. Make sure the desktop Secret Service is running and your keyring is unlocked, then try again.'
      : `Uuli couldn’t use your ${platform.words.keychain}. Check that it’s available and unlocked, then try again.`
  );
  const needsStore = (a: Account) => a.status === 'error' && a.last_error === credentialStoreError;
  const accessOpen = $state<Record<string, boolean>>({});
  const accessHint = $derived(
    windows
      ? ''
      : platform.os === 'linux'
        ? 'Uuli asks before changes unless you’ve already approved the tool for this session or folder.'
        : 'Read & write allows automatic changes in Developer Mode Auto.'
  );
  let data = $state<{ redirectUrl?: string; accounts: Account[]; folders: Folder[] }>({
    accounts: [],
    folders: []
  });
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
    clientId = $state(''),
    clientSecret = $state(''),
    reconnect = $state(''),
    active = $state('');
  let secrets = $state<Record<string, string>>({}),
    args = $state(''),
    names = $state(''),
    env = $state('');
  const tree = $derived(folderTree(data.folders));
  let preset = $state(false);
  let copied = $state('');
  let signIn = $state<HTMLAnchorElement>();
  async function copyRedirect() {
    if (!data.redirectUrl) return;
    try {
      await navigator.clipboard.writeText(data.redirectUrl);
      copied = 'Copied';
    } catch {
      copied = 'Select the URL to copy it';
    }
  }
  function reconnectAccount(a: Account) {
    const match = directoryMatch(a);
    if (match?.config.auth === 'oauth' && !registeredClient(a.kind))
      void act('auth', { id: a.id, values: {} });
    else edit(a, a.id);
  }
  const field = 'field min-w-0 w-full px-3 py-2 text-body font-normal';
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
  let loaded = $state(false);
  let loadFailed = $state(false);
  let heading: HTMLElement;
  const connected = $derived(data.accounts.filter((a) => a.status === 'connected').length);
  const matches = $derived(
    data.accounts.filter((a) =>
      [serviceName(a.kind), a.kind, a.label, a.slug]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase())
    )
  );

  function folderNames(folders: Folder[]) {
    const names = folders
      .slice(0, 3)
      .map((f) => f.name)
      .join(', ');
    return folders.length > 3 ? names + ' and ' + (folders.length - 3) + ' more' : names;
  }

  async function focusHeading() {
    await tick();
    heading?.focus();
  }
  let revision = 0;
  async function load() {
    const version = ++revision;
    try {
      const latest = await get<typeof data>(api);
      if (version !== revision) return;
      data = latest;
      loaded = true;
      loadFailed = false;
      if (link && data.accounts.some((a) => a.id === active && a.status === 'connected')) link = '';
    } catch {
      if (version === revision) loadFailed = true;
    } finally {
      // A failed test can change connection status too.
      if (version === revision) chatFolders.accessRevision++;
    }
  }
  // A folder created, moved or renamed from the sidebar must immediately
  // have its actual permissions here, including access inherited from a parent.
  $effect(() => {
    void chatFolders.list;
    void load();
  });
  onMount(() => {
    const refresh = () => {
      if (link) void load();
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  });
  function edit(d: Draft & { slug?: string }, id = '', values: Record<string, string> = {}) {
    const { kind, label, description, config } = d;
    if (windows && 'command' in config) {
      problem = 'Choose a remote HTTPS address. Local MCP commands are unavailable on Windows.';
      return;
    }
    review = { kind, label, description, config: $state.snapshot(config) };
    preset = directory.some((item) => item === d) || (!!id && !!directoryMatch(d));
    copied = '';
    assisted = false;
    reconnect = id;
    slug = id && d.slug ? d.slug : slugFor(label);
    clientId = clientSecret = '';
    secrets = values;
    names = ('url' in config ? config.headerNames : config.secretEnvKeys)?.join(', ') ?? '';
    env = ('command' in config ? config.envKeys : [])?.join(', ') ?? '';
    args = 'command' in config ? JSON.stringify(config.args) : '[]';
    adding = true;
    void focusHeading();
    problem = link = '';
  }
  function reset() {
    reconnect = '';
    preset = false;
    review = undefined;
    adding = false;
    choices = [];
    selected = '';
    raw = link = problem = '';
    secrets = {};
    clientId = clientSecret = '';
    custom = false;
    void focusHeading();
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
      if (link) {
        await tick();
        signIn?.focus();
      }
    } catch (cause) {
      const status = cause instanceof Refused ? cause.status : 0;
      problem =
        status === 403
          ? 'Open the installed Uuli app to manage connections.'
          : status === 413
            ? 'This sign-in is too large for Uuli to save on Windows. Try another sign-in method.'
            : status === 409
              ? 'That name is taken. Change the account name or its slug in Advanced settings.'
              : status === 503
                ? action === 'sync'
                  ? `Couldn’t refresh tools. Check your ${platform.words.keychain}.`
                  : storageHint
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
  const canBuild = $derived(platform.os !== 'linux' || (!!watch.view && !watch.view.chatSetup));
  async function build() {
    if (!canBuild) return;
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
      problem = windows
        ? 'Check the selected server’s HTTPS address in the MCP JSON. Keep secrets out of URLs.'
        : 'Check the selected server’s URL or command in the MCP JSON. Keep secrets out of URLs and command arguments.';
    }
  }
  function connect() {
    if (!review) return;
    try {
      if ('command' in review.config) review.config.args = JSON.parse(args);
      const values = Object.fromEntries(keys(review.config).map((k) => [k, secrets[k]]));
      const oauth = 'auth' in review.config && review.config.auth === 'oauth';
      if (oauth && clientSecret && !clientId.trim()) {
        problem = 'Enter the client ID that goes with this secret.';
        return;
      }
      if (
        oauth &&
        preset &&
        !reconnect &&
        registeredClient(review.kind) &&
        (!clientId.trim() || !clientSecret)
      ) {
        problem = 'Enter the client ID and secret from your app settings.';
        return;
      }
      const client = oauth ? connectionClient(clientId, clientSecret) : undefined;
      void (reconnect
        ? act('auth', { id: reconnect, values, client })
        : act('create', { account: { ...review, slug, client, secrets: values } }));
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

{#snippet status(a: Account)}
  {const ok = $derived(a.status === 'connected')}
  {const off = $derived(a.status === 'disabled')}
  <span
    class="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-caption font-medium {ok
      ? 'bg-status-success-surface text-status-success-label'
      : off
        ? 'bg-surface-inset text-content-secondary'
        : 'bg-status-caution-surface text-status-caution-label'}"
  >
    <span class="size-1.5 rounded-full bg-current"></span>
    {ok
      ? 'Connected'
      : off
        ? 'Turned off'
        : a.status === 'needs_auth'
          ? 'Sign-in required'
          : needsStore(a)
            ? 'Check ' + platform.words.keychain
            : 'Unreachable'}
  </span>
{/snippet}

{#snippet binding(a: Account, f: Folder, depth = 0)}
  {const name = $derived(folder ? a.label : f.name)}
  {const inherited = $derived(
    accessOptions.find((o) => o.value === f.resolved?.[a.id])?.label ?? 'Off'
  )}
  {const enabled = $derived(inherited !== 'Off')}
  <div
    class={[
      'row flex flex-wrap items-center justify-between gap-2 p-2 text-body',
      { branch: depth > 0 }
    ]}
    style:margin-inline-start={depth ? Math.min(depth, 5) * 1.15 + 'rem' : undefined}
  >
    <span class="min-w-0 flex-1 basis-32">
      {#if folder}
        <span class="flex flex-wrap items-center gap-2">
          <span class="font-medium">{name}</span>
          {@render status(a)}
        </span>
        <span class="copyable block text-small text-content-secondary">{a.slug}</span>
      {:else}<span
          class="flex items-center gap-2 {enabled ? 'text-accent-label' : 'text-content-secondary'}"
        >
          <Icon name="folder" size={16} /><span
            class="{depth ? 'font-medium' : 'font-semibold'} {enabled
              ? 'text-content-primary'
              : ''}"
          >
            {name}
          </span>
        </span>{/if}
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
  class={folder
    ? 'space-y-3 text-body wrap-anywhere'
    : '@container mx-auto max-w-[60rem] space-y-5 p-6 text-body wrap-anywhere sm:p-9'}
>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0">
      <h2
        bind:this={heading}
        tabindex="-1"
        class={folder ? 'text-heading font-semibold' : 'text-title font-bold'}
      >
        {folder || !adding
          ? 'Connections'
          : review
            ? reconnect
              ? 'Reconnect account'
              : 'Review connection'
            : 'Add connection'}
      </h2>
      {#if !folder && !adding && loaded}
        <p class="mt-1 text-content-secondary">
          {#if platform.sample}
            Open regular Uuli to connect an account. The garden sample uses fictional data.
          {:else if data.accounts.length}
            <span class="font-semibold text-accent-label">
              {connected} of {data.accounts.length}
            </span>
            {data.accounts.length === 1 ? 'account connected.' : 'accounts connected.'}
          {:else}
            Connect an app via MCP, then choose which folders can use it.
          {/if}
        </p>
      {/if}
    </div>
    {#if folder}<a class="text-accent-label hover:underline" href="/agents?tab=connections">
        Manage accounts
      </a>
    {:else if !adding}<Button
        disabled={busy || platform.sample}
        onclick={() => {
          adding = true;
          void focusHeading();
        }}
      >
        <Icon name="plus" size={16} /> Add connection
      </Button>
    {:else}
      <Button variant="quiet" size="sm" onclick={reset}>Cancel</Button>
    {/if}
  </div>
  {#if windows && !folder && !review}
    <p class="text-small text-content-secondary">
      Windows connects to remote MCP servers over HTTPS. Local commands are unavailable. Sign-in
      details stay in Windows Credential Manager.
    </p>
  {/if}
  {#if loadFailed}
    <div class="flex flex-wrap items-center gap-2 text-status-caution-label" role="alert">
      {loaded
        ? 'Couldn’t refresh accounts. Details may be out of date.'
        : 'Couldn’t load accounts.'}
      <Button variant="secondary" size="sm" onclick={load}>Try again</Button>
    </div>
  {:else if !loaded}
    <p role="status" class="text-content-secondary">Loading accounts…</p>
  {/if}
  {#if folder}
    {#if loaded && !data.accounts.length}
      <p class="text-content-secondary">
        Add an account in Manage accounts to give this folder access.
      </p>
    {:else if data.accounts.length}
      <p class="text-small text-content-secondary">
        Changes save immediately. {accessHint}
      </p>
    {/if}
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
    {#if adding}
      <section class="card grid gap-4 p-5 {preset && review ? 'mx-auto max-w-[38rem]' : ''}">
        {#if !review}<div class="flex flex-wrap gap-2 text-small">
            <Button
              aria-pressed={!custom && !review}
              class={!custom && !review ? 'bg-accent-surface text-accent-label' : ''}
              variant="quiet"
              size="sm"
              onclick={() => {
                reset();
                adding = true;
              }}
            >
              Directory
            </Button><Button
              aria-pressed={custom && !review}
              class={custom && !review ? 'bg-accent-surface text-accent-label' : ''}
              variant="quiet"
              size="sm"
              onclick={() => {
                reset();
                adding = custom = true;
              }}
            >
              Custom MCP or JSON
            </Button>
          </div>{/if}
        {#if review}
          {const c = $derived(review.config)}
          {const known = $derived(preset && directoryMatch(review))}
          {const registered = $derived(registeredClient(review.kind))}
          {const oauth = $derived('auth' in c && c.auth === 'oauth')}
          {#if known}
            <div class="flex flex-wrap items-center gap-3">
              <span
                class="grid size-11 place-items-center rounded-12 bg-accent-surface text-accent-label"
              >
                <Icon name={icons.get(review.kind) ?? 'app'} size={23} />
              </span>
              <div class="min-w-0 flex-1">
                <h3 class="text-heading font-semibold">{serviceName(review.kind)}</h3>
                <p class="text-small text-content-secondary">{review.description}</p>
              </div>
              <a
                class="inline-flex items-center gap-1 text-small text-accent-label hover:underline"
                href={known.config.docsUrl}
                target="_blank"
                rel="noreferrer"
              >
                Publisher docs <Icon name="external" size={14} />
              </a>
            </div>
          {:else}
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
          {/if}
          <label class="grid gap-1 text-small font-medium">
            Account name<input
              disabled={!!reconnect}
              class={field}
              bind:value={review.label}
              oninput={(e) => (slug = slugFor(e.currentTarget.value))}
            />
          </label>
          {#snippet technical(item: Draft)}
            <fieldset disabled={!!reconnect} class="grid min-w-0 gap-3 @lg:grid-cols-2">
              <label class="grid gap-1 text-small font-medium">
                Slug<input class={field} bind:value={slug} />
              </label>
              <label class="grid gap-1 text-small font-medium">
                Service kind<input class={field} bind:value={item.kind} />
              </label>
              <label class="grid gap-1 text-small font-medium">
                Description<input class={field} bind:value={item.description} />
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
                <p class="@lg:col-span-2">
                  Local commands run as you with access to this {platform.words.computer} and the network.
                  They can install software. Only use a publisher you trust. Keep secrets out of arguments.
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
          {/snippet}
          {#snippet credentials()}
            <div class="grid gap-3 rounded-12 bg-surface-inset p-4 text-small">
              <p>
                {#if reconnect}Leave both fields blank to reuse your saved client.
                {:else if review?.kind === 'gmail'}In Google Cloud Console, open Google Auth
                  Platform, then Clients. Create a Web application client.
                {:else if review?.kind === 'slack'}Open Basic Information in your Slack app and find
                  App Credentials.
                {:else}Only enter credentials if your service requires a registered OAuth client.{/if}
                Credentials are stored in {platform.words.keychain}.
              </p>
              {#if data.redirectUrl}
                <div>Register this redirect URL</div>
                <div class="flex flex-wrap items-center gap-2">
                  <code class="copyable min-w-0 flex-1 break-all">{data.redirectUrl}</code><Button
                    variant="secondary"
                    size="sm"
                    onclick={copyRedirect}
                  >
                    <Icon name="copy" size={14} />{copied || 'Copy URL'}
                  </Button>
                </div>
              {/if}
              <label class="grid gap-1 font-medium">
                OAuth client ID<input class={field} autocomplete="off" bind:value={clientId} />
              </label>
              <label class="grid gap-1 font-medium">
                Client secret{registered ? '' : ' (if issued)'}<input
                  class={field}
                  type="password"
                  autocomplete="off"
                  bind:value={clientSecret}
                />
              </label>
            </div>
          {/snippet}
          {#if !preset}{@render technical(review)}{/if}
          {#if oauth && (!preset || registered)}{@render credentials()}{/if}
          {#each keys(c) as k}<label class="grid gap-1 text-small font-medium">
              {known && review.kind === 'github' ? 'Personal access token' : k} · {platform.words
                .keychain}<input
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
          {#if preset && (!reconnect || (oauth && !registered))}
            <details class="open:space-y-3">
              <summary>
                <Icon name="settings" size={16} />{reconnect && oauth && !registered
                  ? 'Custom OAuth client'
                  : 'Advanced settings'}<Icon name="chevron-right" size={15} />
              </summary>
              {#if !reconnect}{@render technical(review)}{/if}
              {#if oauth && !registered}{@render credentials()}{/if}
            </details>
          {/if}
          {#if known && oauth}<p class="text-small text-content-secondary">
              Sign in through your browser. Folder access stays {reconnect
                ? 'unchanged'
                : 'off until you choose which folders to allow'}.
            </p>{/if}
          <div class="flex flex-wrap items-center gap-2">
            <Button disabled={busy} onclick={connect}>
              {known
                ? (reconnect ? 'Reconnect ' : 'Connect ') + serviceName(review.kind)
                : 'Connect & test'}
            </Button>
            {#if !reconnect}<Button
                variant="quiet"
                onclick={() => {
                  reset();
                  adding = true;
                }}
              >
                Back to directory
              </Button>{/if}
          </div>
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
            Remote HTTPS / SSE
          </Button>
          {#if !windows}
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
          {/if}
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
          {#if canBuild}
            <h3 class="text-heading font-semibold">Set up with AI</h3>
            <p class="text-small text-content-secondary">
              Your primary AI may search the web for this description. Leave out account details and
              keys.
            </p>
            <input
              class={field}
              aria-label="Describe what you want to connect"
              placeholder="My second Linear workspace"
              bind:value={question}
            />
            <Button
              variant="secondary"
              class="justify-self-start"
              disabled={busy || !question.trim()}
              onclick={build}
            >
              Build with AI
            </Button>
          {/if}
          <h3 class="text-heading font-semibold">Choose an app</h3>
          <div class="grid gap-3 @md:grid-cols-2 @2xl:grid-cols-3">
            {#each directory as d}
              <button
                type="button"
                class="row grid content-start gap-1 border border-border-subtle p-3 text-start hover:text-accent-label"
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
    {:else}
      {#if link}
        <div
          class="flex flex-wrap items-center gap-3 rounded-12 border border-accent-line bg-accent-surface p-4"
        >
          <div class="min-w-0 flex-1 basis-56" role="status">
            <strong>Finish signing in at {new URL(link).hostname}</strong>
            <p class="text-small text-content-secondary">
              Return here when you’re done. Uuli refreshes automatically.
            </p>
          </div>
          <a
            bind:this={signIn}
            class="inline-flex items-center gap-2 rounded-10 bg-action-primary px-4 py-2 font-semibold text-action-primary-label"
            href={link}
            target="_blank"
            rel="noreferrer"
          >
            Continue sign-in in browser <Icon name="external" size={15} />
          </a>
        </div>
      {/if}
      {#if loaded && !data.accounts.length}
        <div class="card grid justify-items-center gap-2 px-4 py-9 text-center">
          <Icon name="app" size={28} />
          <h3 class="text-heading font-semibold">No accounts yet</h3>
          <p class="max-w-sm text-content-secondary">
            {#if platform.sample}
              Connected accounts stay off in this sample.
            {:else}
              Choose an app from the directory or add a custom MCP server. Folder access starts off.
            {/if}
          </p>
        </div>
      {:else if data.accounts.length}
        <div class="flex items-center gap-2">
          <label
            class="field flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-content-secondary"
          >
            <Icon name="search" size={16} />
            <input
              class="min-w-0 flex-1 bg-transparent text-content-primary"
              type="search"
              aria-label="Filter by service or account"
              placeholder="Filter accounts"
              bind:value={filter}
            />
          </label>
          <Button variant="quiet" size="sm" onclick={load} disabled={busy}>
            <Icon name="refresh" size={15} /> Refresh
          </Button>
        </div>
        <div class="space-y-3">
          {#each matches as a (a.id)}
            {const reads = $derived(
              a.tools.filter((t) => (t.accessOverride ?? t.access) === 'read').length
            )}
            {const readFolders = $derived(
              data.folders.filter((f) => f.resolved?.[a.id] === 'read')
            )}
            {const writeFolders = $derived(
              data.folders.filter((f) => f.resolved?.[a.id] === 'write')
            )}
            {const ok = $derived(a.status === 'connected')}
            <section class="card px-4 pt-4 pb-2" aria-label={a.label}>
              <div class="flex flex-wrap items-center gap-3">
                <div class="flex min-w-0 flex-1 basis-56 items-center gap-3">
                  <span
                    class="grid size-10 shrink-0 place-items-center rounded-10 bg-surface-inset"
                  >
                    <Icon name={icons.get(a.kind) ?? 'app'} size={21} />
                  </span>
                  <div class="min-w-0">
                    <h3 class="text-heading font-semibold">{a.label}</h3>
                    <p class="text-small text-content-secondary">
                      {#if a.label !== serviceName(a.kind)}{serviceName(a.kind)} ·
                      {/if}
                      <span class="copyable">{a.slug}</span> · {'url' in a.config
                        ? 'Remote'
                        : 'Local'}
                    </p>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  {@render status(a)}
                  {#if !ok && !(link && active === a.id)}
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onclick={() =>
                        needsStore(a) ? act('sync', { id: a.id }) : reconnectAccount(a)}
                    >
                      {needsStore(a)
                        ? 'Try again'
                        : a.status === 'needs_auth'
                          ? 'Sign in again'
                          : 'Reconnect'}
                    </Button>
                  {/if}
                </div>
              </div>
              {#if !ok && !['needs_auth', 'disabled'].includes(a.status)}
                <p class="mt-2 text-small text-status-caution-label">
                  {needsStore(a) ? storageHint : 'Check the server and reconnect to try again.'}
                </p>
              {/if}
              <div class="mt-3 border-bs border-border-subtle pt-1">
                <details
                  open={accessOpen[a.id] ?? (active === a.id && ok)}
                  ontoggle={(e) => (accessOpen[a.id] = e.currentTarget.open)}
                >
                  <summary>
                    <Icon name="folder" size={16} /> Folder access
                    <span class="detail">
                      {#if !readFolders.length && !writeFolders.length}Off in all folders{/if}
                      {#if writeFolders.length}<span>
                          Read &amp; write · {folderNames(writeFolders)}
                        </span>{/if}
                      {#if readFolders.length}<span>
                          Read only · {folderNames(readFolders)}
                        </span>{/if}
                    </span>
                    <Icon name="chevron-right" size={15} />
                  </summary>
                  <p class="text-small text-content-secondary">
                    New accounts start off. {accessHint} Changes save immediately.
                  </p>
                  {#if !data.folders.length}<p>
                      Create a chat folder to enable this account.
                    </p>{/if}{#each tree as row (row.folder.id)}{@render binding(
                      a,
                      row.folder,
                      row.depth
                    )}{/each}
                </details>
                <details class="open:space-y-2">
                  <summary>
                    <Icon name="layers" size={16} /> Tools
                    <span class="detail">{reads} read · {a.tools.length - reads} write</span><Icon
                      name="chevron-right"
                      size={15}
                    />
                  </summary>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onclick={() => act('sync', { id: a.id })}
                  >
                    Test &amp; refresh tools
                  </Button>
                  <p class="text-small text-content-secondary">
                    Only mark a tool as Read if you trust it to leave the account unchanged. Read
                    tools can run without asking, even in Plan.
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
                          {
                            value: '',
                            label: `Default (${t.access === 'read' ? 'Read' : 'Write'})`
                          },
                          { value: 'read', label: 'Read' },
                          { value: 'write', label: 'Write' }
                        ]}
                        onchange={(access) => act('override', { id: a.id, tool: t.name, access })}
                      />
                    </div>
                  {/each}
                </details>
                <details class="open:space-y-2">
                  <summary>
                    <Icon name="settings" size={16} /> Account settings
                    <span class="detail">Edit or remove</span><Icon
                      name="chevron-right"
                      size={15}
                    />
                  </summary>
                  <div class="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onclick={() => reconnectAccount(a)}
                    >
                      Reconnect
                    </Button>
                    {#if directoryMatch(a)?.config.auth === 'oauth' && !registeredClient(a.kind)}
                      <Button
                        variant="quiet"
                        size="sm"
                        disabled={busy}
                        onclick={() => edit(a, a.id)}
                      >
                        Custom OAuth client
                      </Button>
                    {/if}
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onclick={() => edit({ ...a, label: a.label + ' 2' })}
                    >
                      Duplicate account
                    </Button>
                  </div>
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
              </div>
            </section>
          {:else}
            <div class="flex flex-wrap items-center justify-center gap-2 py-6">
              <p role="status">No matching accounts.</p>
              <Button variant="secondary" size="sm" onclick={() => (filter = '')}>
                Clear filter
              </Button>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  {/if}
  {#if problem || busy}
    <div
      class="sticky inset-be-2 flex items-center justify-between gap-2 rounded-10 border border-border-control bg-surface-card px-3 py-2 text-small"
    >
      {#if problem}<p class="text-status-caution-label" role="alert">{problem}</p>
        <Button variant="quiet" size="sm" onclick={() => (problem = '')}>Dismiss</Button>
      {:else}<p role="status">Checking connection…</p>{/if}
    </div>
  {/if}
</div>

{#if removing}
  {const account = $derived(removing)}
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
    This deletes this account’s credentials and local data from this {platform.words.computer} and removes
    access in every folder. You can’t undo this.
  </Confirm>
{/if}

<style>
  .branch {
    border-inline-start: 1px solid var(--color-border-subtle);
    padding-inline-start: 1rem;
  }
  summary {
    display: grid;
    grid-template-columns: 1rem auto 1fr 1rem;
    align-items: center;
    gap: 0.5rem;
    margin-inline: -0.5rem;
    padding: 0.5rem;
    border-radius: var(--radius-10);
    font-size: var(--text-small);
    font-weight: 500;
    cursor: pointer;
    list-style: none;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary:hover,
  details[open] > summary {
    background: var(--color-surface-card-hover);
  }
  summary > :global(svg:last-child) {
    grid-column: 4;
    grid-row: 1;
  }
  details[open] > summary > :global(svg:last-child) {
    transform: rotate(90deg);
  }
  details[open] {
    padding-block-end: 0.75rem;
  }
  details[open] > summary {
    margin-block-end: 0.75rem;
  }
  .detail {
    display: grid;
    text-align: end;
    color: var(--color-content-secondary);
    font-weight: 400;
  }
  @container (inline-size < 32rem) {
    .detail {
      grid-column: 2 / -1;
      text-align: start;
    }
  }
</style>
