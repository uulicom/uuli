<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { api, type WelcomeAgent } from '#lib/api.ts';
  import ProviderSky from './ProviderSky.svelte';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';

  import { connectionQueue, profileName, loginKey, NO_AI, offeredAgents } from './agent-pick.ts';

  import ProviderInstall from './ProviderInstall.svelte';
  import SignInCommand from './SignInCommand.svelte';
  import SignInProgress from '#lib/flow/SignInProgress.svelte';
  import { ProviderConnection } from '#lib/flow/provider-connection.svelte.ts';
  const connection = new ProviderConnection();

  let {
    comparing = false,
    picking = true,
    working = false,
    initialKey,
    findProfiles = api.detectedAgents,
    addConnection = api.connect,
    notice,
    oncontinue,
    actions,
    details,
    onready,
    locked = false
  }: {
    comparing?: boolean;
    picking?: boolean;
    working?: boolean;
    initialKey?: string;
    findProfiles?: typeof api.detectedAgents;
    addConnection?: typeof api.connect;
    notice?: string;
    actions?: Snippet;
    details?: Snippet;
    oncontinue?: (key: string) => void;
    onready?: (key: string | undefined) => void;
    locked?: boolean;
  } = $props();

  let profiles = $state<
    {
      agent: WelcomeAgent;
      dir: string;
      key: string;
      setup?: string;
      issue?: WelcomeAgent['profiles'][number]['issue'];
    }[]
  >([]);
  // A verified login can answer a chat without an MCP registration. Keep
  // these results separate even when the person changes the checkbox.
  let registerApps = $state(false);
  let checked = $state<Record<string, boolean>>({});
  let registered = $state<Record<string, boolean>>({});
  const chatOnly = $derived(platform.linuxDesktop && !registerApps);
  const connections = $derived(chatOnly ? checked : registered);
  const readyLabel = $derived(chatOnly ? 'Ready' : 'Connected');
  let primaryKey = $state(NO_AI);
  let provider = $state<WelcomeAgent>();
  let installing = $state(false);
  let installingKey = $state('');
  let batch = $state(false);
  let stopping = $state(false);
  let busy = $state('');
  let zap = $state('');
  let loading = $state(true);
  let loadFailed = $state(false);
  let message = $state('');
  let footer = $state<HTMLElement>();
  const id = $props.id();
  const pageSize = 6;
  let page = $state(0);
  let search = $state('');
  let requested = false;
  let highlight = $state('');
  let manualKey = $state('');
  function turnPage(step: number) {
    const next = page + step;
    if (!blocked && next >= 0 && next * pageSize < matches.length) page = next;
  }
  const query = $derived(search.trim().toLowerCase());
  const matches = $derived(
    profiles.filter((p) => (p.agent.label + ' ' + p.dir).toLowerCase().includes(query))
  );
  const pageStart = $derived(page * pageSize);
  const visible = $derived(matches.slice(pageStart, pageStart + pageSize));
  const missingCodex = $derived(
    platform.os === 'win32' && !profiles.some((p) => p.agent.cli === 'codex')
  );
  const needsFix = $derived(visible.some((p) => p.issue?.revision));
  const manual = $derived(visible.some((p) => p.issue && !p.issue.revision));
  const blocked = $derived(locked || !!busy || batch || installing || !!provider);
  const queue = $derived(connectionQueue(matches, connections));
  const connectedCount = $derived(profiles.filter((p) => connections[p.key]).length);
  const chosen = $derived(profiles.find((p) => p.key === primaryKey && connections[p.key]));
  function profileLabel(agent: WelcomeAgent, dir: string) {
    if (platform.linuxDesktop && (agent.cli === 'ollama' || agent.cli === 'lmstudio'))
      return 'Local · 127.0.0.1';
    const name = profileName(
      dir,
      agent.profiles.map((p) => p.dir)
    );
    // Only abbreviate paths rooted directly under a recognizable home directory.
    const homePath = dir
      .replaceAll('\\', '/')
      .match(/^(?:[A-Z]:\/Users|\/Users|\/home)\/[^/]+\/(\..+)$/i);
    return homePath ? '~/' + homePath[1] : name;
  }
  $effect(() => {
    if (picking) onready?.(blocked || loading ? undefined : chosen?.key);
  });
  const pause = (duration: number) => new Promise<void>((done) => setTimeout(done, duration));

  async function checkCodex() {
    await discover();
    if (loadFailed) return;
    const index = profiles.findIndex((p) => p.agent.cli === 'codex');
    if (index < 0) {
      message =
        'Codex still wasn’t found. If you installed it in a custom location, restart Uuli after adding it to PATH.';
      return;
    }
    search = '';
    page = Math.floor(index / pageSize);
    message = 'Codex found. Select its profile to connect.';
  }

  async function discover() {
    requested = true;
    loading = true;
    loadFailed = false;
    try {
      message = '';
      const available = await findProfiles();
      const found = [...offeredAgents(available), ...available.filter((a) => a.install)];
      const detected = found.flatMap((agent) =>
        agent.profiles.map(
          ({ dir, setup, issue, connected, primary, transcriptBytes = 0 }, order) => {
            const key = loginKey(agent.cli, dir);
            registered[key] = !issue && !agent.install && (registered[key] || connected);
            checked[key] = !issue && !agent.install && (checked[key] || connected);
            return {
              agent:
                platform.os === 'win32' && agent.cli === 'codex'
                  ? { ...agent, label: 'Codex (ChatGPT)' }
                  : agent,
              dir,
              key,
              setup,
              issue,
              order,
              transcriptBytes,
              primary: connected && primary
            };
          }
        )
      );
      profiles = detected.sort(
        (a, b) => b.transcriptBytes - a.transcriptBytes || a.order - b.order
      );
      if (found.some((a) => a.installing)) {
        message = 'An installation is underway. Select the provider to continue setup.';
      }
      if (primaryKey === NO_AI)
        primaryKey =
          initialKey ??
          detected.find((p) => p.primary)?.key ??
          detected.find((p) => connections[p.key])?.key ??
          NO_AI;
      page = Math.max(0, Math.floor(matches.findIndex((p) => p.key === primaryKey) / pageSize));
    } catch {
      loadFailed = true;
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (picking) {
      // Keep the same cards and in-flight request when someone goes back to compare modes.
      if (!requested) void discover();
    } else {
      if (batch) stopping = true;

      provider = undefined;
      if (profiles.some((p) => p.agent.installing)) requested = false;
    }
  });

  // The installer outlives its card. Rediscover on return even if the progress UI has unmounted.
  $effect(() => {
    if (installing) requested = false;
  });

  $effect(() => {
    if (picking) return connection.cancel;
  });

  function installed(agent: WelcomeAgent) {
    const dir = agent.profiles[0].dir;
    const position = profiles.findIndex(
      (p) => p.agent.cli === agent.cli && p.dir === dir && p.agent.path && !p.issue
    );
    if (loadFailed || position < 0) {
      message = 'Couldn’t find the new profile. Check the installation and try again.';
      loadFailed = true;
      return;
    }
    search = '';
    page = Math.floor(position / pageSize);
    void connect(profiles[position].agent, dir);
  }

  async function fixPermissions(agent: WelcomeAgent, dir: string, revision: string) {
    if (blocked || loading) return;
    busy = loginKey(agent.cli, dir);
    const key = busy;
    message = '';
    try {
      const result = await api.repairProfile(agent.cli, dir, revision).catch(() => null);
      await discover();
      const position = matches.findIndex((p) => p.key === key);
      if (position >= 0) page = Math.floor(position / pageSize);
      if (!loadFailed)
        message =
          result?.ok && position >= 0 && !matches[position].issue
            ? `Permissions fixed. Select ${agent.label} to continue.`
            : 'Uuli couldn’t fix this folder. Check its permissions and try again.';
    } finally {
      busy = '';
    }
  }

  async function connect(agent: WelcomeAgent, dir: string) {
    if (blocked) return;
    const key = loginKey(agent.cli, dir);
    const retry = manualKey === key;
    manualKey = '';
    if (retry) {
      await discover();
      const current = profiles.find((p) => p.key === key);
      if (loadFailed || !current || current.issue || current.agent.install) return;
      if (current.setup) {
        manualKey = key;
        message = 'This profile still needs sign-in.';
        return;
      }
      agent = current.agent;
    }
    if (agent.install) {
      message = '';
      installingKey = key;
      provider = agent;
      return;
    }
    message = '';
    if (connections[key]) {
      primaryKey = key;
      await showResult();
      return;
    }
    const profile = profiles.find((p) => p.key === key);
    if (!platform.interactiveSignIn && profile?.setup) {
      manualKey = key;
      return;
    }
    await link(agent, dir, key, false);
  }

  async function showResult() {
    if (!platform.linuxDesktop || !picking) return;
    await tick();
    footer?.scrollIntoView({ block: 'nearest' });
  }

  async function connectAll() {
    if (blocked || loading || !queue.length) return;
    const pending = queue;
    manualKey = '';
    batch = true;
    stopping = false;
    message = '';
    let failed = 0;
    try {
      for (const [index, profile] of pending.entries()) {
        if (stopping || !picking) break;
        page = Math.floor(matches.indexOf(profile) / pageSize);
        message = `${chatOnly ? 'Checking' : 'Connecting'} ${index + 1} of ${pending.length}…`;
        await link(profile.agent, profile.dir, profile.key, true);
        if (!connections[profile.key]) failed++;
      }
      const signIn = matches.some((p) => p.setup && !p.agent.install && !connections[p.key]);
      message = stopping
        ? chatOnly
          ? 'Stopped checking profiles.'
          : 'Stopped connecting profiles.'
        : failed || signIn
          ? 'Choose a remaining profile to sign in or try again.'
          : '';
    } finally {
      batch = false;
      stopping = false;
      await showResult();
    }
  }

  async function link(agent: WelcomeAgent, dir: string, key: string, together: boolean) {
    busy = key;
    const check = chatOnly;
    const add = check ? api.checkChatProfile : addConnection;
    try {
      const [result] = await Promise.all([
        together
          ? add({ cli: agent.cli, profileDir: dir, interactive: false })
          : connection.connect(agent.cli, dir, add),
        pause(ms(together ? 240 : 520))
      ]);
      if (!picking) return;
      if (!result.ok) {
        if (result.signedOut) {
          const card = profiles.find((p) => p.key === key);
          if (card) card.setup = result.loginCommand || 'Sign in';
          if (!together && !platform.interactiveSignIn) {
            manualKey = key;
            return;
          }
        }
        if (!together)
          message = result.message || `Could not connect to ${agent.label}. Try again.`;
        return;
      }
      zap = key;
      checked[key] = true;
      if (!check) registered[key] = true;
      if (!together || !chosen) primaryKey = key;
      if (!together) message = check ? '' : result.message;
      await pause(ms(500));
    } catch {
      if (!together) message = `Could not connect to ${agent.label}. Try again.`;
    } finally {
      zap = '';
      busy = '';
      if (!together) await showResult();
    }
  }
</script>

{#snippet badge(agent: WelcomeAgent, linked: boolean)}
  <span class={['emblem', { claude: agent.cli === 'claude', linked: linked }]} aria-hidden="true">
    {#if agent.cli === 'agy' && linked}
      <img src="/agy-mark.png" alt="" />
    {:else}
      {const mark = $derived(agent.cli === 'agy' ? '/agy-mark.png' : '/' + agent.cli + '-mark.svg')}
      <span class="glyph" style:--symbol={'url(' + mark + ')'}></span>
    {/if}
  </span>
{/snippet}
{#if picking}
  <section class="welcome" aria-labelledby="connect-title">
    <ProviderSky {visible} {connections} {primaryKey} {highlight} {busy} {zap} emblem={badge} />
    <div class="pane">
      <div class="content">
        <header>
          <h1 id="connect-title">{chatOnly ? 'Choose your AI' : 'Connect your AI'}</h1>
          <p class="text-content-secondary text-body mt-2">
            {#if chosen}
              {#if visible.some((p) => p.key === chosen.key)}
                Select a {chatOnly ? 'ready' : 'connected'} profile to make it primary.
              {:else}
                Primary · {chosen.agent.label} · {profileLabel(chosen.agent, chosen.dir)}
              {/if}
            {:else if chatOnly}
              Choose a profile to check its sign-in for chat in Uuli.
            {:else if platform.linuxDesktop}
              Connect a profile to let its app ask Uuli for context.
            {:else}
              Choose the profile Uuli should use by default.
            {/if}
          </p>
          {#if platform.linuxDesktop && profiles.length}
            <details class="text-small text-content-secondary mt-1">
              <summary class="cursor-pointer text-accent-label">
                {registerApps ? 'AI app access · Connect for context' : 'AI app access'}
              </summary>
              <label class="mt-2 inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  class="size-4 accent-(--color-accent)"
                  disabled={blocked || loading}
                  bind:checked={registerApps}
                  onchange={() => (message = '')}
                />
                Also let these apps ask Uuli for context
              </label>
            </details>
          {/if}
        </header>

        {#if profiles.length > pageSize}
          <nav class="profile-nav" aria-label="Find an AI profile">
            <label class="find">
              <Icon name="search" size={15} />
              <input
                type="search"
                aria-label="Find a profile"
                placeholder="Find a profile or folder"
                value={search}
                disabled={blocked}
                oninput={(e) => {
                  search = e.currentTarget.value;
                  page = 0;
                }}
              />
            </label>
            <span class="range" role="status">
              {matches.length
                ? `${pageStart + 1}–${pageStart + visible.length} of ${matches.length}`
                : '0 matches'} · {connectedCount}
              {chatOnly ? 'ready' : 'connected'}
            </span>
            <div class="flex gap-1">
              <Button
                size="sm"
                variant="secondary"
                aria-label="Previous profiles"
                disabled={blocked || page === 0}
                onclick={() => turnPage(-1)}
              >
                <Icon name="chevron-right" size={14} class="rotate-180" />
              </Button>
              <Button
                size="sm"
                variant="secondary"
                aria-label="Next profiles"
                disabled={blocked || pageStart + pageSize >= matches.length}
                onclick={() => turnPage(1)}
              >
                <Icon name="chevron-right" size={14} />
              </Button>
            </div>
          </nav>
        {/if}

        <div class="deck">
          {#if query && !matches.length}
            <p class="text-small text-content-secondary py-4">No profiles match this search.</p>
          {/if}
          {#each visible as { agent, dir, key, setup, issue } (key)}
            {const adding = $derived(installing && key === installingKey)}
            {const linked = $derived(connections[key])}
            {const selected = $derived(linked && chosen?.key === key)}
            {const showHelp = $derived(
              manualKey === key && setup && !linked && !issue && !platform.interactiveSignIn
            )}
            <div class="profile-row">
              <button
                type="button"
                class={['station', { linked: linked, selected: selected, attention: !!issue }]}
                onpointerenter={() => (highlight = key)}
                onpointerleave={() => (highlight = '')}
                onfocus={() => (highlight = key)}
                onblur={() => (highlight = '')}
                disabled={blocked || loading || (!!issue && !issue.revision)}
                aria-describedby={issue ? id + '-permissions' : undefined}
                aria-busy={adding || busy === key}
                title={agent.install ? 'Install ' + agent.label : dir || 'Default profile'}
                aria-label="{issue
                  ? issue.revision
                    ? 'Fix folder permissions'
                    : 'Check folder access'
                  : agent.install
                    ? 'Install'
                    : setup && !linked
                      ? showHelp
                        ? 'Check again'
                        : 'Sign in'
                      : linked
                        ? selected
                          ? 'Uuli’s primary AI'
                          : 'Set as Uuli’s primary AI'
                        : chatOnly
                          ? 'Choose'
                          : 'Connect'}: {agent.label}{agent.install
                  ? ''
                  : ', ' + (dir || 'Default profile')}"
                onclick={() =>
                  issue?.revision
                    ? fixPermissions(agent, dir, issue.revision)
                    : connect(agent, dir)}
              >
                {@render badge(agent, !!linked)}
                <span class="copy">
                  <span class="name">{agent.label}</span>
                  <span class="folder">
                    {agent.install ? 'Not installed' : profileLabel(agent, dir)}
                  </span>
                </span>
                {#if showHelp}<span class="card-state">Check again</span>
                {:else if selected}
                  <span class="primary-tag"><Icon name="sparkle" size={15} /> Primary</span>
                {:else}
                  <span class="card-state">
                    <Icon
                      name={issue ? 'lock' : linked ? 'check' : 'plus'}
                      size={13}
                      stroke={2.25}
                    />
                    {#if issue}{busy === key
                        ? 'Fixing…'
                        : issue.revision
                          ? 'Fix permissions'
                          : 'Check folder access'}{:else if adding}Installing…{:else if agent.install}{agent.installing
                        ? 'Continue setup'
                        : 'Install'}{:else if busy === key && connection.waiting}Signing in…{:else if setup && !linked && busy !== key}Sign
                      in{:else if linked && !selected}
                      <span class="connected-label">{readyLabel}</span><span class="primary-action">
                        Make primary
                      </span>
                    {:else}
                      {busy === key && !linked
                        ? chatOnly
                          ? 'Checking…'
                          : 'Connecting…'
                        : linked
                          ? readyLabel
                          : chatOnly
                            ? 'Choose'
                            : 'Connect'}
                    {/if}
                  </span>
                {/if}
              </button>
              {#if showHelp && setup}<div class="profile-help">
                  {#if setup === 'Sign in'}<p class="text-small text-content-secondary my-2">
                      Sign in to this profile in your AI app, then try again.
                    </p>
                  {:else}<SignInCommand command={setup} />{/if}
                </div>
              {/if}
            </div>
          {/each}
        </div>
        {#if !loading && !loadFailed && missingCodex}
          <div class="mb-4 rounded-12 border border-border-subtle p-4 text-small">
            <p class="font-semibold">Use ChatGPT with Codex</p>
            <p class="mt-1 text-content-secondary">
              Uuli couldn’t find the Codex CLI. Install it for Windows, then run <code>codex</code> in
              PowerShell and choose Sign in with ChatGPT.
            </p>
            <div class="mt-3 flex flex-wrap items-center gap-3">
              <a
                href="https://developers.openai.com/codex/cli/"
                target="_blank"
                rel="noopener noreferrer"
                class="text-content-link underline underline-offset-2"
              >
                Windows setup guide
              </a>
              <Button size="sm" variant="secondary" disabled={blocked} onclick={checkCodex}>
                Check again
              </Button>
            </div>
          </div>
        {/if}
        <div class="actions">
          {#if !loading && !loadFailed && (batch || queue.length > 0)}
            <button
              type="button"
              class="connect-all pressable"
              disabled={batch ? stopping : blocked}
              title={batch
                ? 'Finish the current profile and stop'
                : `${chatOnly ? 'Check' : 'Connect'} signed-in profiles across all matching pages (${queue.length})`}
              onclick={() => (batch ? (stopping = true) : connectAll())}
            >
              <Icon name="bolt" size={16} stroke={2.2} class="text-band-1" />
              {batch
                ? stopping
                  ? 'Stopping…'
                  : 'Stop'
                : query
                  ? chatOnly
                    ? 'Check matches'
                    : 'Connect matches'
                  : chatOnly
                    ? 'Check all'
                    : 'Connect all'}
              {#if !batch}
                ({queue.length}){/if}
            </button>
          {/if}
          {#if chosen && oncontinue}
            {#if !visible.some((p) => p.key === chosen.key)}
              <p class="text-caption text-content-secondary">Uuli’s primary AI · {chosen.dir}</p>
            {/if}
            <Button size="lg" disabled={blocked} onclick={() => oncontinue?.(primaryKey)}>
              Continue with {chosen.agent.label}<Icon name="arrow-right" size={16} />
            </Button>
          {/if}

          {@render actions?.()}
        </div>
        <ProviderInstall
          bind:provider
          bind:busy={installing}
          refresh={discover}
          ready={installed}
        />
        <div bind:this={footer} class="notes flex flex-col items-center gap-2 text-center">
          <div class="text-small text-content-secondary max-w-[35rem]" role="status">
            {#if loading}
              Looking for AI profiles on this {platform.words.computer}…
            {:else if loadFailed}
              Uuli couldn’t check for AI profiles. <button class="underline" onclick={discover}>
                Try again
              </button>
            {:else if !profiles.length && !message}
              {#if platform.os === 'linux'}
                No AI found. Install and sign in to Codex, Claude Code, Antigravity or Grok Build,
                or start a local model.
                <button class="underline" onclick={discover}>Check again</button>
                <p class="mt-2">To use Uuli without AI, go back and choose Private.</p>
              {:else}
                No supported AI apps found. Go back to choose Private to use Uuli without AI.
              {/if}
            {:else if message}
              {message}
            {/if}
          </div>
          {#if !loading && !loadFailed && (needsFix || manual)}
            <div id={id + '-permissions'} class="text-small text-content-secondary max-w-[35rem]">
              {#if needsFix}
                <p>
                  <strong>Fix permissions</strong> removes group write access only on the selected folder.
                  Your files and sign-in stay the same.
                </p>
              {/if}
              {#if manual}
                <p>
                  For profiles marked “Check folder access”, choose a folder you own that others
                  can’t change. <button
                    type="button"
                    class="underline"
                    disabled={blocked}
                    onclick={discover}
                  >
                    Check again
                  </button>
                </p>
              {/if}
            </div>
          {/if}
          <SignInProgress {connection} />
          {#if notice}<p class="text-small text-content-secondary">{notice}</p>{/if}

          {@render details?.()}
        </div>
      </div>
    </div>
  </section>
{:else if !comparing}
  <div class="docked"><UuliDraw playing={working} loop={working} /></div>
{/if}

<style>
  .welcome {
    inline-size: 100%;
    block-size: 100%;
    min-block-size: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(31rem, 54%);
    grid-template-rows: minmax(0, 1fr);
  }
  .pane {
    display: flex;
    flex-direction: column;
    overflow: auto;
    min-inline-size: 0;
    background: var(--color-surface-page);
    border-inline-start: 1px solid var(--color-border-subtle);
    padding: clamp(3.2rem, 7vh, 5rem) clamp(1.5rem, 5vw, 5.5rem) 2rem;
    scroll-padding-block: 2rem;
  }
  .content {
    inline-size: 100%;
    max-inline-size: 33rem;
    min-inline-size: 0;
    margin: auto;
    flex-shrink: 0;
  }
  h1 {
    font: 720 clamp(1.8rem, 3.1vw, 2.35rem)/1.22 var(--font-display);
    letter-spacing: -0.035em;
  }
  header p {
    overflow-wrap: anywhere;
  }
  .profile-nav,
  .find,
  .actions,
  .card-state,
  .primary-tag,
  .connect-all {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }
  .profile-nav,
  .actions {
    justify-content: space-between;
    gap: 0.65rem;
    flex-wrap: wrap;
  }
  .profile-nav {
    margin-block-start: 1rem;
  }
  .range {
    color: var(--color-content-secondary);
    font-size: var(--text-caption);
  }
  .find {
    background: var(--color-surface-window);
    border: 1px solid var(--color-border-control);
    border-radius: var(--radius-10);
    padding: 0.5rem;
    color: var(--color-content-secondary);
    flex: 1;
    min-inline-size: 9rem;
  }
  .find input {
    inline-size: 100%;
    min-inline-size: 0;
    font-size: var(--text-small);
  }
  .deck {
    margin-block: clamp(0.9rem, 3vh, 2rem) clamp(1.15rem, 4vh, 2.75rem);
  }
  .profile-nav + .deck {
    margin-block-start: 0.5rem;
  }
  .profile-row {
    --row-icon: 2.65rem;
    --row-gap: 0.875rem;
    border-block-end: 1px solid var(--color-border-subtle);
  }
  .profile-help {
    padding-inline-start: calc(var(--row-icon) + var(--row-gap));
    padding-block-end: 0.45rem;
    display: flow-root;
  }
  .profile-row:has(.profile-help) .station {
    padding-block-end: 0;
  }
  .station {
    display: flex;
    gap: var(--row-gap);
    inline-size: 100%;
    min-inline-size: 0;
    align-items: center;
    text-align: start;
    padding-block: clamp(0.58rem, 1.9vh, 1.2rem);
    cursor: pointer;
  }
  .station:disabled,
  .connect-all:disabled {
    cursor: default;
  }
  .station:focus-visible {
    outline-offset: 3px;
    border-radius: var(--radius-10);
  }
  .copy {
    display: grid;
    flex: 1;
    min-inline-size: 0;
    gap: 0.2rem;
  }
  .folder,
  .name {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .folder {
    color: var(--color-content-muted);
    font: var(--text-caption)/1.5 var(--font-mono);
    direction: ltr;
  }
  .name {
    color: var(--color-content-primary);
    font-size: var(--text-reading);
    font-weight: 620;
  }
  .emblem {
    display: grid;
    place-items: center;
    border-radius: var(--radius-12);
    inline-size: var(--badge-size, var(--row-icon));
    aspect-ratio: 1;
    flex-shrink: 0;
    color: var(--color-content-secondary);
  }
  .station .emblem {
    background: var(--color-surface-well);
  }
  .emblem img,
  .glyph {
    inline-size: 62%;
    aspect-ratio: 1;
  }
  .glyph {
    background: currentColor;
    mask: var(--symbol) center / contain no-repeat;
  }
  .emblem.linked {
    color: var(--color-content-primary);
  }
  .emblem.claude.linked {
    color: var(--color-provider-claude-mark);
  }
  .station .emblem.claude.linked {
    background: color-mix(
      in srgb,
      var(--color-provider-claude-mark) 12%,
      var(--color-surface-window)
    );
  }

  .card-state,
  .connect-all,
  .primary-tag {
    font-size: var(--text-small);
    font-weight: 560;
    color: var(--color-accent-label);
    padding: 0.45rem 0.78rem;
    border: 1px solid var(--color-border-control);
    border-radius: var(--radius-10);
    flex-shrink: 0;
  }
  .primary-tag {
    border-color: transparent;
    background: var(--color-accent-surface);
    border-radius: 999px;
    font-size: var(--text-caption);
  }
  .linked .card-state {
    border-color: transparent;
    color: var(--color-status-success-label);
  }
  .station:enabled:is(:hover, :focus-visible) .card-state,
  .connect-all:enabled:hover {
    background: var(--color-accent-surface);
    border-color: var(--color-accent-line);
    color: var(--color-accent-label);
  }
  .primary-action,
  .station:enabled:is(:hover, :focus-visible) .connected-label {
    display: none;
  }
  .station:enabled:is(:hover, :focus-visible) .primary-action {
    display: inline;
  }
  .connect-all {
    margin-inline-end: auto;
    min-block-size: 2.65rem;
    color: var(--color-content-primary);
    padding-inline: 1rem;
    cursor: pointer;
  }
  .actions {
    justify-content: flex-end;
  }

  .notes {
    margin-block-start: 0.9rem;
  }
  .notes [role='status']:empty {
    display: none;
  }
  .docked {
    inline-size: clamp(4rem, 10vh, 6rem);
    margin-inline: auto;
  }
  .docked :global(svg) {
    inline-size: 100%;
  }
  @media (max-height: 760px) {
    .pane {
      padding-block: 2.85rem 1rem;
    }
    .station {
      padding-block: 0.54rem;
    }
    .profile-row {
      --row-icon: 2.25rem;
    }
    .deck {
      margin-block: 0.7rem 1rem;
    }
    .notes {
      margin-block-start: 0.6rem;
    }
  }
  @media (max-width: 760px) {
    .welcome {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: clamp(8rem, 27vh, 14rem) auto;
      overflow: auto;
    }
    .pane {
      overflow: visible;
      padding: 1.25rem;
      border-inline-start: none;
      border-block-start: 1px solid var(--color-border-subtle);
    }
    .content {
      margin-block-start: 0;
    }
    .profile-row {
      --row-gap: 0.55rem;
      --row-icon: 2rem;
    }
    .card-state {
      padding: 0.38rem 0.5rem;
    }
    .name {
      font-size: var(--text-body);
    }
    .actions {
      justify-content: center;
    }
    .connect-all {
      margin-inline-end: 0;
    }
  }
</style>
