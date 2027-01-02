<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    browsers,
    launchFiles,
    environmentGroups,
    serviceDirectory,
    dependencyCommands,
    examplePath,
    launchScope,
    type PreviewAccess,
    type ProjectOptions,
    type Setup,
    type Launch,
    type PreviewService
  } from './development.ts';
  let {
    id,
    project,
    source = $bindable(),
    checkout = $bindable(),
    globalIsolation,
    developer,
    connected,
    nativeFiles = $bindable([]),
    allowNativeFiles = false,
    development = $bindable(),
    general
  }: {
    id: string;
    project: string;
    source: string;
    checkout: string;
    globalIsolation: boolean | undefined;
    developer: boolean;
    connected: boolean;
    nativeFiles?: string[];
    allowNativeFiles?: boolean;
    development: Setup | undefined;
    general: () => void;
  } = $props();
  let options = $state<ProjectOptions>();
  let suggest = $state(false);
  let attempt = $state(0),
    failed = $state(false);
  const isolated = $derived(checkout === '' ? globalIsolation : checkout === 'new');
  let clearing = $state(false);
  const active = $derived(!!development && project === source && checkout === 'new' && !!project);
  $effect(() => {
    if (!active) return;
    void attempt;
    let current = true;
    options = undefined;
    failed = false;
    void send<ProjectOptions>('/api/chats/folders/' + encodeURIComponent(id), 'POST', {
      project,
      scripts: suggest
    })
      .then((data) => {
        if (current) options = data;
      })
      .catch(() => {
        if (current) failed = true;
      });
    return () => {
      current = false;
    };
  });
  let filter = $state('');
  let selected = $state(0),
    editing = $state(0);
  const service = (name: string): PreviewService => ({
    name,
    command: 'npm run dev',
    files: [],
    credentials: []
  });
  const launch = (name: string): Launch => ({
    name,
    install: '',
    browser: 'Default',
    services: [service('App')]
  });
  function addConfiguration() {
    source = project;
    checkout = 'new';
    selected = editing = 0;
    development = { launches: [launch('Development')] };
  }
  function select(index: number) {
    filter = '';
    selected = index;
    editing = 0;
  }
  const reviewed = new WeakMap<Launch, string>();
  let resetFor = $state('');
  const choices: { value: PreviewAccess; label: string }[] = [
    { value: 'ask', label: 'Ask' },
    { value: 'session', label: 'Allow per session' },
    { value: 'always', label: 'Always allow' }
  ];
  function access(l: Launch, choice: PreviewAccess) {
    l.access = choice;
    reviewed.set(l, launchScope(l));
    resetFor = '';
  }
  $effect(() => {
    for (const l of development?.launches ?? []) {
      const scope = launchScope(l);
      if (!reviewed.has(l)) reviewed.set(l, scope);
      if (l.access && l.access !== 'ask' && reviewed.get(l) !== scope) {
        access(l, 'ask');
        resetFor = l.name;
      }
    }
  });
  const field = 'field text-content-primary h-9 min-w-0 w-full px-2.5';
  const link = 'text-accent-label font-medium hover:underline';
  const card = 'border-border-subtle bg-surface-window flex flex-col rounded-12 border';
  const check = 'accent-(--color-accent) size-4 shrink-0';
</script>

<div class="flex items-center gap-3 mb-5">
  <span
    class="bg-surface-window text-accent-label flex size-9 shrink-0 items-center justify-center rounded-8"
  >
    <Icon name="folder" size={19} />
  </span>
  <div class="min-w-0 flex-1">
    <h2 class="text-content-primary font-semibold">Isolated worktrees</h2>
    <p id="worktree-help" class="text-caption text-content-secondary">
      {#if active}
        Saved preview servers require an isolated worktree for each new chat.
      {:else if developer && !isolated}
        Direct checkout shares files across chats. Saved previews require an isolated worktree.
        Review Developer Mode again when switching checkout.
      {:else if developer}
        Each new chat works on its own Git branch. Switch to direct checkout in General and review
        Developer Mode again to share files.
      {:else if isolated === undefined}
        Choose a work session default in General.
      {:else if isolated}
        Each new chat works on its own Git branch.
      {:else}
        New chats work in the current checkout.
      {/if}
    </p>
    <button
      type="button"
      class="{link} text-caption max-w-full truncate"
      onclick={general}
      title={project}
    >
      {project || 'Choose a project in General'}
    </button>
  </div>
  <Toggle
    label="Isolated worktrees"
    describedBy="worktree-help"
    disabled={active || isolated === undefined}
    checked={isolated === true}
    onchange={(on) => (checkout = on ? 'new' : 'current')}
  />
</div>

<div
  class="flex flex-wrap gap-3 items-center justify-between border-t border-border-subtle pt-5 mb-4"
>
  <div class="min-w-0 flex-1 basis-64 grid gap-1">
    <h2 class="text-content-primary font-semibold text-base">Preview servers</h2>
    <p class="text-small text-content-secondary">
      {#if development}
        Each configuration controls how its servers run and when Uuli asks for approval.
      {:else}
        Ask Uuli in chat to set up a preview, or add a configuration here.
        {#if checkout !== 'new'}Adding one selects isolated worktrees for this folder.{/if}
      {/if}
    </p>
  </div>
  {#if !development}
    <Button variant="secondary" disabled={!project} onclick={addConfiguration}>
      Add configuration
    </Button>
  {:else}
    <button
      type="button"
      class="text-caption hover:text-status-danger-label"
      onclick={() => (clearing = true)}
    >
      {development.launches.length === 1 ? 'Remove configuration' : 'Remove all configurations'}
    </button>
  {/if}
</div>
{#if clearing && development}
  <Confirm
    title={development.launches.length === 1
      ? 'Remove this server configuration?'
      : 'Remove all ' + development.launches.length + ' server configurations?'}
    confirm="Remove"
    oncancel={() => (clearing = false)}
    onconfirm={() => {
      clearing = false;
      development = undefined;
      nativeFiles = [];
      select(0);
      resetFor = '';
    }}
  >
    <p>
      Saving will remove the server commands, variable selections and launch permissions. Worktree
      settings and Keychain values stay in place.
    </p>
  </Confirm>
{/if}
{#if development && !active}
  <p>
    {#if project !== source || !project}
      These servers belong to a different project. <button
        type="button"
        class={link}
        onclick={general}
      >
        Review General
      </button> or remove the configurations before setting up this project.
    {:else}
      <button type="button" class={link} onclick={() => (checkout = 'new')}>
        Use isolated worktrees
      </button> to keep your server configurations.
    {/if}
  </p>
{:else if development}
  {const list = $derived(development.launches)}
  {const chosen = $derived(launchFiles(development))}
  {#if allowNativeFiles && chosen.length}
    <div class="{card} gap-2 p-4">
      <h2 class="text-content-primary font-semibold">Use files without a running preview</h2>
      <p class="text-caption text-content-secondary">
        Select files for tests and scripts during Developer Mode turns in this folder. Native tools
        can read and change the originals, and command output can reach your AI provider. Links
        disappear after each turn unless a preview still needs them.
      </p>
      <div class="grid max-h-40 overflow-y-auto">
        {#each chosen as file (file)}
          <label class="flex items-center gap-2.5 py-1.5">
            <input class={check} type="checkbox" bind:group={nativeFiles} value={file} />
            <span class="text-content-primary break-all font-mono text-caption">{file}</span>
          </label>
        {/each}
      </div>
    </div>
  {/if}
  {const config = $derived(list[selected])}
  {const services = $derived(config.services)}
  {const d = $derived(services[editing])}
  {const online = $derived(!config.trusted && services.some((s) => s.internet))}

  <div class="grid items-start gap-5 @3xl:grid-cols-[14rem_minmax(0,1fr)]">
    <nav
      aria-label="Launch configurations"
      class="grid gap-1 min-w-0 @3xl:sticky @3xl:top-0 @3xl:max-h-[65vh] overflow-y-auto"
    >
      <h2 class="px-3 py-1 font-semibold text-content-primary">Configurations</h2>
      {#each list as item, i}
        <button
          type="button"
          class="text-start rounded-12 min-w-0 px-3 py-3 grid gap-1 {i === selected
            ? 'bg-surface-inset text-accent-label'
            : 'hover:bg-surface-card-hover'}"
          aria-pressed={i === selected}
          onclick={() => select(i)}
        >
          <span class="wrap-anywhere font-medium">{item.name || 'Untitled'}</span>
          <span class="text-caption text-content-muted">
            {i === 0 ? 'Default · ' : ''}{item.services.length}
            {item.services.length === 1 ? 'service' : 'services'}
          </span>
        </button>
      {/each}
      <button
        type="button"
        class="w-full text-start px-3 py-2 rounded-8 hover:bg-surface-card-hover {link}"
        onclick={() => {
          list.push(launch('Setup ' + (list.length + 1)));
          select(list.length - 1);
        }}
      >
        + New configuration
      </button>
    </nav>
    <div class="min-w-0 grid gap-4">
      <section
        class="grid gap-3 p-5 rounded-14 border border-border-subtle bg-surface-card min-w-0"
      >
        <div class="flex flex-wrap gap-3 items-center">
          <h2 class="font-semibold text-base text-content-primary me-auto wrap-anywhere">
            {config.name || 'Untitled configuration'}
          </h2>
          {#if selected !== 0}
            <button
              type="button"
              class="{link} text-caption"
              onclick={() => {
                const [picked] = list.splice(selected, 1);
                list.unshift(picked);
                selected = 0;
              }}
            >
              Make default
            </button>
          {/if}
          {#if list.length > 1}
            <button
              type="button"
              class="text-caption hover:text-status-danger-label"
              aria-label="Remove configuration"
              onclick={() => {
                list.splice(selected, 1);
                select(0);
              }}
            >
              Remove configuration
            </button>
          {/if}
        </div>
        <div class="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 text-caption">
          <label class="grid min-w-0 gap-1">
            Configuration name<input
              class={field}
              maxlength="48"
              bind:value={config.name}
              spellcheck="false"
              autocomplete="off"
            />
          </label>
          <div class="grid min-w-0 gap-1">
            Dependencies<Dropdown
              class="h-9"
              label="Dependencies"
              options={dependencyCommands.map((value) => ({
                value,
                label: value || 'Skip installation'
              }))}
              bind:value={config.install}
            />
          </div>
          <div class="grid min-w-0 gap-1">
            Browser<Dropdown
              class="h-9"
              label="Browser"
              options={browsers.map((value) => ({
                value,
                label: value === 'Default' ? 'System default' : value
              }))}
              bind:value={config.browser}
            />
          </div>
          <label class="grid min-w-0 gap-1">
            Browser port<input
              type="number"
              placeholder="Auto"
              min="1024"
              max="65535"
              class={field}
              bind:value={() => config.target, (value) => (config.target = value ?? undefined)}
            />
          </label>
        </div>
        <p class="text-caption">
          These choices apply to every service in {config.name}. Set a browser port to choose which
          site opens.
        </p>
        <div class="flex items-start justify-between gap-4 rounded-12 bg-surface-inset p-3">
          <div class="grid gap-1">
            <span class="font-semibold text-content-primary">Run servers as my Mac user</span>
            <p id="trusted-launch-help" class="text-caption">
              {#if config.trusted}
                All services in this configuration run outside the sandbox. They and their children
                can change files across your Mac, use credentials, access the internet and expose
                servers to your network.
              {:else}
                These servers run in the sandbox. Turn this on only if they need your Mac account’s
                access.
              {/if}
            </p>
          </div>
          <Toggle
            label="Run servers as my Mac user"
            describedBy="trusted-launch-help"
            checked={config.trusted === true}
            onchange={(on) => (config.trusted = on)}
          />
        </div>
        {#if config.trusted || online || config.services.some((s) => s.files.some((f) => !examplePath(f)) || s.credentials.length)}
          {const accessLabel = $derived(
            config.trusted || online ? 'Launch permissions in Auto' : 'Private access in Auto'
          )}
          <div class="grid gap-2 border-t border-border-subtle pt-3">
            <span class="text-content-primary font-semibold">{accessLabel}</span>
            <div
              class="bg-surface-inset flex flex-wrap gap-1 rounded-12 p-1"
              role="group"
              aria-label={accessLabel}
            >
              {#each choices as choice}
                {const current = $derived((config.access ?? 'ask') === choice.value)}
                <button
                  type="button"
                  aria-pressed={current}
                  class="inline-flex grow items-center justify-center rounded-8 px-2 py-1.5 text-caption font-medium gap-1 {current
                    ? 'bg-surface-card text-accent-label shadow-1'
                    : 'hover:bg-surface-card-hover'}"
                  onclick={() => access(config, choice.value)}
                >
                  {#if choice.value === 'always'}<Icon name="rocket" size={14} />{/if}{choice.label}
                </button>
              {/each}
            </div>
            <p class="text-caption">
              {#if resetFor === config.name}Your changes reset access to Ask.
              {/if}
              {#if online && services.length > 1}Internet access applies to {services
                  .filter((s) => s.internet)
                  .map((s) => s.name)
                  .join(', ')}.
              {/if}
              {#if config.access === 'always'}Allow these settings when you request this
                configuration in any chat in this folder.
              {:else if config.access === 'session'}Approve the first start in each work session to
                allow restarts for that session.
              {:else}Review each start of this configuration.{/if}
              External or unverified pull requests always ask. {#if config.trusted}Local edits also
                require review. Ignored files and dependencies can still run.{/if}
            </p>
          </div>
        {/if}
      </section>
      <section
        class="grid gap-3 p-5 rounded-14 border border-border-subtle bg-surface-card min-w-0"
      >
        <div class="flex items-center justify-between">
          <span class="font-semibold text-base text-content-primary">
            Services <span class="text-content-muted font-normal">{services.length}</span>
          </span>
          <button
            type="button"
            class="{link} text-caption"
            onclick={() => {
              services.push(service('Service ' + (services.length + 1)));
              editing = services.length - 1;
            }}
          >
            + Add service
          </button>
        </div>
        {#if services.length > 1}
          <div class="flex items-center gap-2">
            <div class="flex gap-1 flex-wrap flex-1">
              {#each services as item, i}
                <button
                  type="button"
                  class="px-3 py-2 rounded-8 font-medium wrap-anywhere {editing === i
                    ? 'bg-surface-inset text-accent-label'
                    : 'hover:bg-surface-card-hover'}"
                  aria-pressed={editing === i}
                  onclick={() => {
                    editing = i;
                    filter = '';
                  }}
                >
                  {item.name || 'Untitled'} · {item.port || 'Auto'}
                </button>
              {/each}
            </div>
            <button
              type="button"
              class="text-caption hover:text-status-danger-label"
              aria-label="Remove service"
              onclick={() => {
                services.splice(editing, 1);
                editing = 0;
              }}
            >
              Remove service
            </button>
          </div>
        {/if}
        <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_7rem] gap-x-3 gap-y-2 text-caption">
          <label class="grid min-w-0 gap-1">
            Service name<input
              class={field}
              maxlength="48"
              bind:value={d.name}
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <label class="grid min-w-0 gap-1">
            Local port<input
              class={field}
              type="number"
              min="1024"
              max="65535"
              placeholder="Auto"
              bind:value={() => d.port, (value) => (d.port = value ?? undefined)}
            />
          </label>
          <label class="col-span-2 grid gap-1">
            Start command<input
              class="{field} font-mono"
              maxlength="300"
              bind:value={d.command}
              autocomplete="off"
              spellcheck="false"
            />
          </label>
        </div>
        {#if !suggest}
          <button
            type="button"
            class="{link} justify-self-start text-caption"
            onclick={() => (suggest = true)}
          >
            Find scripts in package.json
          </button>
        {:else if options?.scripts?.length}
          <Dropdown
            label="Project scripts"
            value=""
            options={[
              { value: '', label: 'Choose a project script…' },
              ...options.scripts.map((value) => ({ value, label: value }))
            ]}
            onchange={(value) => {
              if (value) d.command = value;
            }}
          />
        {:else if options}
          <p class="text-caption">
            No supported dev scripts found in this project or its declared workspaces.
          </p>
        {/if}
        <p class="text-caption">
          All services in {config.name} start together. Leave the port blank to discover it.
        </p>
        <details class="text-caption">
          <summary class="cursor-pointer font-medium text-content-primary">
            Readiness and browser address
          </summary>
          <div class="grid gap-3 pt-3">
            <label class="grid gap-1">
              Readiness path
              <input
                class={field}
                placeholder="/"
                maxlength="512"
                autocomplete="off"
                bind:value={() => d.readinessPath ?? '', (v) => (d.readinessPath = v || undefined)}
              />
            </label>
            <label class="grid gap-1">
              Accepted HTTP statuses
              <input
                class={field}
                placeholder="Any 2xx response"
                autocomplete="off"
                value={d.acceptedStatuses?.join(', ') ?? ''}
                onchange={(e) => {
                  const v = e.currentTarget.value.trim();
                  d.acceptedStatuses = v ? v.split(',').map(Number) : undefined;
                }}
              />
            </label>
            <label class="grid gap-1">
              Launch URL or path
              <input
                class={field}
                placeholder="/"
                maxlength="550"
                autocomplete="off"
                bind:value={() => d.launchUrl ?? '', (v) => (d.launchUrl = v || undefined)}
              />
            </label>
            <p>
              Uuli checks the path with HEAD and skips redirects. For apps with sign-in, try 200,
              303, 401. Open a path on this service without a query or sign-in key.
            </p>
          </div>
        </details>
        {#if !config.trusted}
          <div class="border-border-subtle flex items-center justify-between gap-4 border-t pt-3">
            <div class="grid gap-1">
              <span class="font-semibold text-content-primary">Internet access</span>
              <p id="service-internet-help" class="text-caption">
                {#if d.internet}
                  This command and its child processes can connect to the internet and local
                  network. They can send project data and any credentials they can read.
                {:else}
                  This service can connect only to local apps in this worktree.
                {/if}
              </p>
            </div>
            <Toggle
              label="Internet access"
              describedBy="service-internet-help"
              checked={d.internet === true}
              onchange={(on) => (d.internet = on)}
            />
          </div>
        {/if}
        {#key d}
          <div class="border-border-subtle flex items-center justify-between border-t pt-3">
            <span class="text-content-primary font-semibold">
              Server variables · {d.name}
              <span class="text-content-muted font-normal">
                {d.files.length + d.credentials.length}
              </span>
            </span>
            <button type="button" class="{link} text-caption" onclick={() => attempt++}>
              Refresh
            </button>
          </div>
          <p class="text-caption">
            A preview links these files at their original project paths while this service runs. Its
            child processes can read them and share its Keychain variables.
          </p>
          {#if failed}<p role="alert">
              Choose an accessible Git project in General and enable file access in Settings.
            </p>
          {:else if !options}<p role="status">Finding environment files…</p>
          {:else}
            {const files = $derived([...new Set([...options.files, ...d.files])])}
            {const directory = $derived(serviceDirectory(d.command))}
            {#if directory && d.files.some((f) => f.includes('/') && !f.startsWith(directory))}
              <p class="text-caption text-content-secondary" role="status">
                This service runs in {directory}. Files selected from other folders may be missing
                on older branches.
              </p>
            {/if}
            {#if files.length > 6}
              <input
                type="search"
                class={field}
                placeholder="Filter environment files"
                aria-label="Filter environment files"
                bind:value={filter}
              />
            {/if}
            <div class={card + ' max-h-72 overflow-y-auto'}>
              {#each environmentGroups( d.command, files.filter((f) => files.length <= 6 || f
                      .toLowerCase()
                      .includes(filter.trim().toLowerCase())) ) as group (group.label)}
                {#if group.label}<p class="bg-surface-inset px-3 py-1.5 text-caption font-medium">
                    {group.label}
                  </p>{/if}
                {#each group.files as file (file)}
                  <label
                    class="border-border-subtle flex items-center gap-2.5 border-b px-3 py-2 last:border-b-0"
                  >
                    <input class={check} type="checkbox" bind:group={d.files} value={file} />
                    <span class="text-content-primary flex-1 break-all font-mono text-caption">
                      {file}
                    </span>
                    <span class="text-caption">
                      {!options.files.includes(file)
                        ? 'Unavailable'
                        : examplePath(file)
                          ? 'Example'
                          : 'Private'}
                    </span>
                  </label>
                {/each}
              {:else}<p class="p-3 text-caption">
                  {filter ? 'No matching files.' : 'No .env or .dev.vars files found.'}
                </p>{/each}
              {#if options.truncated}<p class="p-2 text-caption">
                  Showing a limited list from this project.
                </p>{/if}
            </div>
            <div class="flex items-center gap-1.5 font-medium">
              <Icon name="lock" size={15} />Mac Keychain
            </div>
            {#if options.credentials.length || d.credentials.length}
              <div class={card}>
                {#each [...new Set( [...options.credentials.map((c) => c.id), ...d.credentials] )] as key}
                  {const row = $derived(options.credentials.find((c) => c.id === key))}
                  <label
                    class="border-border-subtle flex items-center gap-2.5 border-b px-3 py-2 last:border-b-0"
                  >
                    <input
                      class={check}
                      type="checkbox"
                      bind:group={d.credentials}
                      value={key}
                      disabled={!d.credentials.includes(key) && !connected}
                    />
                    <span class="text-content-primary break-all text-caption">
                      {row ? row.label + ' · ' + row.variable : 'Unavailable credential'}
                    </span>
                  </label>
                {/each}
              </div>
            {:else}<p class="text-caption">
                Add a Development server credential for this folder in Settings → Credentials.
              </p>{/if}
            {#if !connected}<p class="text-caption">
                Enable connected tools in General to use Keychain variables.
              </p>{/if}
          {/if}
        {/key}
      </section>
    </div>
  </div>
{/if}
