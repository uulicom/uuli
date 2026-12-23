<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { api, type WelcomeAgent } from '#lib/api.ts';
  import { MARK_HEIGHT, MARK_WIDTH } from '#lib/brand/mark.ts';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { profileOrbit, wireColor } from './profile-orbit.ts';
  import { connectionQueue, profileName, loginKey, NO_AI, offeredAgents } from './agent-pick.ts';

  import ProviderInstall from './ProviderInstall.svelte';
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
  let width = $state(800);
  let viewport = $state(820);
  const compact = $derived(platform.linuxDesktop && width >= 620 && viewport < 900);
  let footer = $state<HTMLElement>();
  const id = $props.id();
  const pageSize = 6;
  let page = $state(0);
  let search = $state('');
  let welcome: HTMLElement;
  let slot: HTMLDivElement;
  let mark: HTMLDivElement;
  let requested = false;
  let enteredSetup = $state(false);
  const query = $derived(search.trim().toLowerCase());
  const matches = $derived(
    profiles.filter((p) => (p.agent.label + ' ' + p.dir).toLowerCase().includes(query))
  );
  const pageStart = $derived(page * pageSize);
  const visible = $derived(matches.slice(pageStart, pageStart + pageSize));
  const needsFix = $derived(visible.some((p) => p.issue?.revision));
  const manual = $derived(visible.some((p) => p.issue && !p.issue.revision));
  const orbit = $derived(
    profileOrbit(
      visible.length,
      width,
      Math.min(pageSize, matches.length),
      viewport <= 688 || compact
    )
  );
  let phase = $state<'leaving' | 'arriving' | null>(null);
  const blocked = $derived(locked || !!busy || batch || installing || !!provider || !!phase);
  const queue = $derived(connectionQueue(matches, connections));
  const allLinked = $derived(
    matches.some((p) => connections[p.key]) &&
      matches.every((p) => p.agent.install || connections[p.key])
  );
  let direction = $state(1);
  let deck = $state<HTMLDivElement>();
  async function turnPage(step: number) {
    const next = page + step;
    if (blocked || next < 0 || next * pageSize >= matches.length) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      page = next;
      return;
    }
    direction = step;
    for (const part of ['leaving', 'arriving'] as const) {
      if (part === 'arriving') page = next;
      phase = part;
      await tick();
      await deck?.getAnimations()[0]?.finished.catch(() => {});
    }
    phase = null;
  }
  const colors = $derived(new Map(profiles.map((p, i) => [p.key, wireColor(i, profiles.length)])));
  const connectedCount = $derived(profiles.filter((p) => connections[p.key]).length);
  const chosen = $derived(profiles.find((p) => p.key === primaryKey && connections[p.key]));
  function profileLabel(agent: WelcomeAgent, dir: string) {
    if (platform.linuxDesktop) {
      if (agent.cli === 'ollama' || agent.cli === 'lmstudio') return 'Local · 127.0.0.1';
      if (agent.profiles.length === 1) return agent.profiles[0].label || 'Default profile';
    }
    return profileName(
      dir,
      agent.profiles.map((p) => p.dir)
    );
  }
  $effect(() => {
    if (picking) onready?.(blocked || loading ? undefined : chosen?.key);
  });
  const pause = (duration: number) => new Promise<void>((done) => setTimeout(done, duration));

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
              agent,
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
      if (!comparing) enteredSetup = true;
      provider = undefined;
      if (profiles.some((p) => p.agent.installing)) requested = false;
    }
  });

  // The installer outlives its card. Rediscover on return even if the progress UI has unmounted.
  $effect(() => {
    if (installing) requested = false;
  });

  // The layout owns the empty slot. The elephant stays in one coordinate system outside it,
  // so WebKit can reverse its transition from the exact position currently on screen.
  onMount(() => {
    const container = mark.offsetParent as HTMLElement;
    const place = () => {
      const target = slot.getBoundingClientRect();
      if (!target.width) return;
      const top = target.top - container.getBoundingClientRect().top + container.scrollTop;
      mark.style.transform = `translateY(${top}px) scale(${target.width / mark.offsetWidth})`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(slot);
    observer.observe(welcome);
    observer.observe(container);
    // A taller question moves the centred group even when the mark is the same size.
    observer.observe(mark.parentElement!);
    return () => observer.disconnect();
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
          if (card) card.setup = 'Sign in';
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

<svelte:window bind:innerHeight={viewport} />
<section
  bind:this={welcome}
  class="welcome"
  class:comparing
  class:compact={compact && picking}
  class:docked={!picking}
  aria-labelledby={picking ? 'connect-title' : undefined}
>
  {#if picking}
    <header class="text-center" bind:clientWidth={width}>
      <h1 id="connect-title">{chatOnly ? 'Choose your AI' : 'Connect your AI'}</h1>
      <p class="text-small text-content-secondary mt-1">
        {#if chosen}
          <span class="primary-path" title={chosen.dir}>
            Primary · {chosen.agent.label} · {platform.linuxDesktop
              ? profileLabel(chosen.agent, chosen.dir)
              : chosen.dir || 'Default profile'}
          </span>
        {:else if platform.os === 'win32'}
          Choose a profile on this computer. Uuli will help you sign in if needed.
        {:else if chatOnly}
          Choose a profile to check its sign-in for chat in Uuli.
        {:else if platform.linuxDesktop}
          Connect a profile to let its app ask Uuli for context.
        {:else}
          Connect a profile or install an app. Choose a connected profile to make it primary.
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
  {/if}

  <div
    class="sky"
    class:leaving={phase === 'leaving'}
    class:arriving={phase === 'arriving'}
    style:--turn="{direction * 55}deg"
    style:block-size={picking ? orbit.height + 'px' : undefined}
  >
    {#if picking}
      <svg class="traces" viewBox="0 0 {orbit.width} {orbit.height}" aria-hidden="true">
        {#each Array(44) as _, i (i)}
          <circle
            cx="{(i * 61.8034) % 100}%"
            cy="{(i * i * 7.13 + 17) % 100}%"
            r={i % 5 === 0 ? 1.3 : 0.8}
            class="star"
          />
        {/each}
        {#each visible as { key }, i (key)}
          {@const node = orbit.nodes[i]}
          <linearGradient
            id="{id}-wire-{i}"
            gradientUnits="userSpaceOnUse"
            x1={node.sx}
            y1={node.sy}
            x2={node.x}
            y2={node.y}
          >
            <stop stop-color={node.originColor} />
            <stop offset=".72" stop-color={colors.get(key)} />
          </linearGradient>
          {#if connections[key] || zap === key}
            <g
              class="current"
              class:igniting={zap === key}
              fill="url(#{id}-wire-{i})"
              style:--wire-color={colors.get(key)}
            >
              {#each node.dots as dot, j (j)}
                <circle
                  cx={dot.x}
                  cy={dot.y}
                  r={dot.r}
                  style:--arrival="{(j / node.dots.length) * 250}ms"
                  style:--pulse="{(j / node.dots.length) * 1.1 - 2.4}s"
                />
              {/each}
            </g>
          {:else}
            <line x1={node.sx} y1={node.sy} x2={node.x} y2={node.y} class="guide" />
          {/if}
        {/each}
      </svg>
    {/if}

    <div
      class="slot"
      bind:this={slot}
      style:aspect-ratio={MARK_WIDTH / MARK_HEIGHT}
      style:inline-size={picking ? orbit.mark + 'px' : undefined}
      aria-hidden="true"
    ></div>

    {#if picking}
      {#if !loading && !loadFailed && (batch || queue.length || allLinked)}
        <button
          type="button"
          class="connect-all pressable"
          style:inset-block-start={`calc(50% + ${(orbit.mark * MARK_HEIGHT) / MARK_WIDTH / 2 + 12}px)`}
          disabled={batch ? stopping : blocked || allLinked}
          title={batch
            ? 'Finish the current profile and stop'
            : allLinked
              ? chatOnly
                ? 'All profiles ready'
                : 'All profiles connected'
              : `${chatOnly ? 'Check' : 'Connect'} signed-in profiles across all matching pages (${queue.length})`}
          onclick={() => (batch ? (stopping = true) : connectAll())}
        >
          <Icon
            name={allLinked && !batch ? 'check' : 'bolt'}
            size={16}
            stroke={2.2}
            class="text-band-1"
          />
          {batch
            ? stopping
              ? 'Stopping…'
              : 'Stop'
            : allLinked
              ? readyLabel
              : query
                ? chatOnly
                  ? 'Check matches'
                  : 'Connect matches'
                : chatOnly
                  ? 'Check all'
                  : 'Connect all'}
        </button>
      {/if}
      <div class="deck" bind:this={deck}>
        {#each visible as { agent, dir, key, setup, issue }, i (key)}
          {@const node = orbit.nodes[i]}
          {@const adding = installing && key === installingKey}
          {@const linked = connections[key]}
          {@const selected = linked && chosen?.key === key}
          <button
            type="button"
            class="station"
            class:linked
            class:selected
            class:attention={!!issue}
            class:claude={agent.cli === 'claude'}
            style:inset-inline-start="{node.x}px"
            style:inset-block-start="{node.y}px"
            style:inline-size="{orbit.card}px"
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
                  ? 'Sign in'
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
              issue?.revision ? fixPermissions(agent, dir, issue.revision) : connect(agent, dir)}
          >
            {#if selected}
              <span class="primary-tag">
                <Icon name="sparkle" size={15} stroke={2.5} />Primary
              </span>
            {/if}
            <span class="identity">
              <span class="emblem" aria-hidden="true">
                {#if agent.cli === 'agy' && linked}
                  <img src="/agy-mark.svg" alt="" />
                {:else}
                  <span class="glyph" style:--symbol={'url(/' + agent.cli + '-mark.svg)'}></span>
                {/if}
              </span>
              <span class="name">{agent.label}</span>
            </span>
            <span class="folder">
              {agent.install
                ? {
                    claude: 'Anthropic',
                    codex: 'OpenAI',
                    grok: 'xAI',
                    agy: 'Google',
                    lmstudio: `Local on this ${platform.words.computer}`,
                    ollama: `Local on this ${platform.words.computer}`
                  }[agent.cli]
                : issue
                  ? profileName(
                      dir,
                      agent.profiles.map((p) => p.dir)
                    )
                  : profileLabel(agent, dir)}
            </span>
            <span class="card-state">
              <Icon name={issue ? 'alert' : linked ? 'check' : 'plus'} size={13} stroke={2.25} />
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
          </button>
        {/each}
      </div>
    {/if}
  </div>

  {#if picking}
    <ProviderInstall bind:provider bind:busy={installing} refresh={discover} ready={installed} />
    <footer bind:this={footer} class="flex flex-col items-center gap-3 text-center">
      <div class="text-small text-content-secondary max-w-[35rem]" role="status">
        {#if loading}
          Looking for AI profiles on this {platform.words.computer}…
        {:else if loadFailed}
          Uuli couldn’t check for AI profiles. <button class="underline" onclick={discover}>
            Try again
          </button>
        {:else if !profiles.length}
          {#if platform.os === 'linux'}
            No AI found. Install and sign in to Codex, Claude Code, Antigravity or Grok Build, or
            start a local model.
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
              Some profile folders allow group changes. <strong>Fix permissions</strong> removes group
              write access only on the folder you select. Your files and sign-in stay the same.
            </p>
          {/if}
          {#if manual}
            <p>
              For profiles marked “Check folder access”, choose a folder you own that others can’t
              change. <button type="button" class="underline" disabled={blocked} onclick={discover}>
                Check again
              </button>
            </p>
          {/if}
        </div>
      {/if}
      <SignInProgress {connection} />
      {#if notice}<p class="text-small text-content-secondary">{notice}</p>{/if}
      {#if chosen && oncontinue}
        {#if !visible.some((p) => p.key === chosen.key)}
          <p class="text-caption text-content-secondary">Uuli’s primary AI · {chosen.dir}</p>
        {/if}
        <Button size="lg" disabled={blocked} onclick={() => oncontinue?.(primaryKey)}>
          Continue with {chosen.agent.label}<Icon name="arrow-right" size={16} />
        </Button>
      {/if}
    </footer>
  {/if}
</section>

<div
  class="mark"
  bind:this={mark}
  class:pinned={platform.os === 'linux'}
  class:charging={!!busy && !zap}
  class:firing={!!zap}
>
  <UuliDraw playing={!enteredSetup || working} loop={working} class="main-mark" />
  {#if busy}<UuliDraw playing={false} label="" class="charge-light" />{/if}
</div>

<style>
  .welcome {
    inline-size: min(100%, 58rem);
    margin-inline: auto;
    padding-block: 0.25rem;
  }
  /* The cards open around the elephant. The title appears once the mark has passed it. */
  .welcome:not(.docked) .sky {
    animation: welcome-in var(--motion-slow) ease-out both;
  }
  .welcome :is(header, nav, footer, .traces) {
    animation: welcome-in var(--motion-base) var(--ease-out-soft) var(--motion-fast) both;
  }
  @keyframes welcome-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
  header h1 {
    font-size: clamp(1.65rem, 3vw, 2.2rem);
    line-height: 1.04;
    font-weight: 740;
    letter-spacing: -0.05em;
  }
  .profile-nav {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.65rem;
    margin-inline: auto;
    inline-size: fit-content;
    max-inline-size: 100%;
    justify-content: center;
    margin-block-start: 0.5rem;
  }
  .welcome:has(.profile-nav) {
    padding-block: 0.15rem;
  }
  .find {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    color: var(--color-content-secondary);
    border: 1px solid var(--color-border-control);
    border-radius: var(--radius-8);
    padding: 0.35rem 0.55rem;
  }
  .find input {
    font-size: var(--text-small);
    inline-size: 11rem;
  }
  .range {
    font-size: var(--text-caption);
    color: var(--color-content-secondary);
    font-variant-numeric: tabular-nums;
  }
  .sky {
    position: relative;
    isolation: isolate;
    margin-block: 0.55rem 0.1rem;
    background:
      radial-gradient(
        ellipse at 44% 50%,
        color-mix(in srgb, var(--color-band-2) 6%, transparent),
        transparent 50%
      ),
      radial-gradient(
        ellipse at 59% 50%,
        color-mix(in srgb, var(--color-band-4) 5%, transparent),
        transparent 52%
      );
  }
  .connect-all {
    position: absolute;
    z-index: 1;
    inset-inline-start: 50%;
    translate: -50% 0;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    white-space: nowrap;
    padding-inline: 0.8rem;
    min-block-size: 2rem;
    border-radius: 999px;
    background: var(--color-surface-card);
    border: 1px solid var(--color-accent-line);
    color: var(--color-content-primary);
    box-shadow: var(--shadow-1);
    font-size: var(--text-small);
    font-weight: 600;
  }
  .connect-all:enabled:hover {
    background: var(--color-surface-card-hover);
    border-color: var(--color-accent);
  }
  .deck {
    position: absolute;
    inset: 0;
    pointer-events: none;
    transition: scale var(--motion-slow) var(--ease-out-soft);
    scale: 1;
    @starting-style {
      scale: 0.94;
    }
  }
  .deck .station {
    pointer-events: auto;
  }
  .sky:where(.leaving, .arriving) {
    overflow: clip;
  }
  .leaving .deck {
    animation: orbit-out 270ms cubic-bezier(0.45, 0, 0.9, 0.55) both;
  }
  .arriving .deck {
    animation: orbit-in 360ms var(--ease-out-soft) both;
  }
  .leaving .station {
    animation: counter-out 270ms cubic-bezier(0.45, 0, 0.9, 0.55) both;
  }
  .arriving .station {
    animation: counter-in 360ms var(--ease-out-soft) both;
  }
  .leaving :is(.guide, .current) {
    animation: unwire 85ms ease-out both;
  }
  .arriving :is(.guide, .current) {
    animation: unwire 120ms 190ms ease-in reverse both;
  }
  @keyframes orbit-out {
    to {
      transform: rotate(var(--turn)) scale(0.66);
      opacity: 0;
    }
  }
  @keyframes orbit-in {
    from {
      transform: rotate(calc(-1 * var(--turn))) scale(0.66);
      opacity: 0;
    }
  }
  @keyframes counter-out {
    to {
      rotate: calc(-1 * var(--turn));
    }
  }
  @keyframes counter-in {
    from {
      rotate: var(--turn);
    }
  }
  @keyframes unwire {
    to {
      opacity: 0;
    }
  }
  .traces {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    block-size: 100%;
    overflow: visible;
    pointer-events: none;
  }
  .star {
    fill: var(--color-content-secondary);
    opacity: 0.48;
  }
  .guide {
    stroke: var(--color-border-control);
    stroke-dasharray: 1 5;
    stroke-linecap: round;
  }
  .current {
    filter: drop-shadow(0 0 3px var(--wire-color));
  }
  .current circle {
    animation: glow-dot 2.4s ease-in-out var(--pulse) infinite;
  }
  .current.igniting circle {
    animation: light-dot 170ms ease-out var(--arrival) both;
  }
  .slot,
  .station {
    position: absolute;
    translate: -50% -50%;
  }
  .slot {
    inset-inline-start: 50%;
    inset-block-start: 50%;
  }
  .mark {
    position: absolute;
    z-index: 2;
    inset-inline-start: 50%;
    inset-block-start: 0;
    translate: -50% 0;
    inline-size: 180px;
    pointer-events: none;
    transform-origin: center top;
    transition: transform var(--motion-slow) cubic-bezier(0.32, 0, 0.16, 1);
  }
  /* WebKitGTK otherwise moves the logo through Check all when a profile becomes
     ready, and through the next heading when setup gets taller. */
  .mark.pinned {
    transition: none;
  }
  .welcome.docked {
    position: relative;
    z-index: 1;
    pointer-events: none;
    padding: 0;
    flex-shrink: 0;
  }
  .docked .sky {
    margin: 0;
    background: none;
  }
  .docked .slot {
    position: relative;
    inset: auto;
    translate: none;
    inline-size: clamp(4rem, 10vh, 6rem);
    margin-inline: auto;
  }
  .welcome.comparing {
    margin-block-end: 0.6rem;
  }
  .comparing .slot {
    inline-size: 0;
  }
  .welcome.comparing + .mark {
    opacity: 0;
  }
  @media (max-height: 720px) and (min-width: 701px) {
    .welcome.comparing {
      margin-block-end: 0.25rem;
    }
    .comparing .slot {
      inline-size: 4rem;
    }
  }
  .mark :global(svg) {
    inline-size: 100%;
  }
  .mark :global(.charge-light) {
    position: absolute;
    inset: 0;
    filter: brightness(1.9) saturate(0.65);
    mask: linear-gradient(
        105deg,
        transparent 27%,
        var(--color-content-primary) 49%,
        transparent 70%
      )
      100% 0 / 300% 100%;
  }
  .charging :global(.main-mark) {
    animation: gather 0.54s ease-in both;
  }
  .charging :global(.charge-light) {
    animation: sweep 0.76s ease-in-out infinite;
  }
  .firing :global(.main-mark) {
    animation: release 0.5s ease-out both;
  }
  .firing :global(.charge-light) {
    opacity: 0;
  }
  .station {
    display: grid;
    align-content: center;
    gap: 0.25rem;
    min-block-size: 5.6rem;
    min-inline-size: 0;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.55rem 0.8rem;
    text-align: start;
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-control);
    background: linear-gradient(
      135deg,
      var(--color-surface-card-hover),
      var(--color-surface-sunken)
    );
    color: var(--color-content-primary);
    box-shadow: var(--shadow-1);
    cursor: pointer;
    transition:
      border-color var(--motion-base),
      background var(--motion-base),
      scale var(--motion-fast);
  }
  .welcome.compact {
    padding-block: 0.25rem;
  }
  .compact header h1 {
    font-size: clamp(1.6rem, 3.4vw, 2.25rem);
  }
  .compact header p {
    margin-inline: auto;
    margin-block-start: 0.375rem;
    max-inline-size: 42rem;
  }
  .compact .sky {
    margin-block: 0.75rem 0.25rem;
  }
  .compact .station {
    padding: 0.45rem 0.8rem;
    gap: 0.2rem;
    min-block-size: 5.5rem;
  }
  .compact .folder {
    display: block;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .compact footer [role='status']:empty {
    display: none;
  }
  .station:enabled:hover,
  .station:focus-visible {
    border-color: var(--color-accent);
    scale: 1.025;
  }
  .station:enabled:active {
    scale: 0.98;
  }
  .station.linked {
    border-color: color-mix(in srgb, var(--color-accent) 54%, var(--color-surface-card));
    background: linear-gradient(
      135deg,
      color-mix(in srgb, var(--color-accent) 13%, var(--color-surface-card)),
      var(--color-surface-sunken)
    );
  }
  .station.selected {
    border-color: var(--color-accent);
  }
  @media (max-height: 43rem) {
    .station {
      min-block-size: 4.85rem;
      padding-block: 0.35rem;
      gap: 0.12rem;
    }
    .sky {
      margin-block: 0.35rem;
    }
  }
  .identity,
  .card-state {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .name {
    font-size: var(--text-heading);
    font-weight: 650;
  }
  .emblem {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    inline-size: 1.65rem;
    aspect-ratio: 1;
    border-radius: var(--radius-10);
    background: var(--color-surface-inset);
    color: var(--color-content-secondary);
    transition:
      color var(--motion-base),
      background var(--motion-base);
  }
  .emblem img,
  .glyph {
    inline-size: 70%;
    aspect-ratio: 1;
  }
  .glyph {
    background: currentColor;
    mask: var(--symbol) center / contain no-repeat;
  }
  .linked .emblem {
    background: var(--color-provider-codex);
    color: var(--color-content-inverted);
  }
  .linked .emblem:has(img) {
    background: var(--color-surface-inset);
  }
  .linked.claude .emblem {
    background: color-mix(
      in srgb,
      var(--color-provider-claude-mark) 15%,
      var(--color-surface-window)
    );
    color: var(--color-provider-claude-mark);
  }
  .primary-path {
    overflow-wrap: anywhere;
    font-size: var(--text-caption);
    font-weight: 500;
  }
  .folder {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    direction: ltr;
    color: var(--color-content-secondary);
    font: var(--text-caption)/1.35 var(--font-mono);
  }
  .card-state {
    gap: 0.25rem;
    color: var(--color-content-secondary);
    font-size: var(--text-caption);
    font-weight: 550;
  }
  .attention .card-state,
  .linked .card-state {
    color: var(--color-accent-label);
  }
  .primary-tag {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0.8rem;
    translate: 0 -50%;
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.22rem 0.65rem;
    border-radius: var(--radius-16);
    background: var(--color-accent);
    color: var(--color-action-primary-label);
    font: 760 var(--text-caption)/1.3 var(--font-sans);
    white-space: nowrap;
  }
  .primary-action,
  .station[aria-busy='true'] .card-state {
    color: var(--color-accent);
  }
  .primary-action {
    display: none;
  }
  .station:is(:hover, :focus) .connected-label {
    display: none;
  }
  .station:is(:hover, :focus) .primary-action {
    display: inline;
  }
  @media (hover: none) {
    .connected-label {
      display: none;
    }
    .primary-action {
      display: inline;
    }
  }
  @keyframes glow-dot {
    0%,
    42%,
    100% {
      opacity: 0.72;
    }
    65% {
      opacity: 1;
    }
  }
  @keyframes light-dot {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
  @keyframes gather {
    from {
      filter: brightness(1);
    }
    to {
      filter: brightness(1.5) drop-shadow(0 0 8px var(--color-band-2))
        drop-shadow(0 0 18px var(--color-band-3));
    }
  }
  @keyframes sweep {
    from {
      mask-position: 100% 0;
    }
    to {
      mask-position: 0% 0;
    }
  }
  @keyframes release {
    from {
      filter: brightness(1.6) drop-shadow(0 0 12px var(--color-band-1));
    }
    to {
      filter: brightness(1);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .mark :global(.charge-light) {
      display: none;
    }
    .sky .deck,
    .sky .station,
    .sky :is(.guide, .current),
    .current.igniting circle,
    .current circle,
    .mark :global(.main-mark) {
      animation: none;
    }
    .station {
      transition: none;
    }
    .station:enabled:hover,
    .station:enabled:active,
    .station:focus-visible {
      scale: 1;
    }
  }
</style>
