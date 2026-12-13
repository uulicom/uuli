<script lang="ts">
  import type { AccessChoice, DeepChoice, Guardrail } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { api, saveSwitches, type SourcesAnswer } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { glideFrom, glideTo } from '#lib/ui/motion.ts';
  import { NO_AI, loginKey, offeredAgents, pickedAgent, preselectAgent } from './agent-pick.ts';
  import { ON_BY_DEFAULT } from './read-my-mac.ts';
  import AgentTools from '#lib/settings/AgentTools.svelte';
  import LiveReads from '#lib/settings/LiveReads.svelte';
  import LiveWrites from '#lib/settings/LiveWrites.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { SWITCHES, nextDeep, sourceTile, deepNeeds } from '#lib/switches.ts';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import SourceTiles from '#lib/settings/SourceTiles.svelte';
  import DeepRead from '#lib/settings/DeepRead.svelte';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  let {
    onstart,
    resume = null
  }: {
    onstart: (choice: AccessChoice) => void;
    /** What was picked a moment ago, when the person steps back to this screen. */
    resume?: AccessChoice | null;
  } = $props();

  let data = $state<SourcesAnswer | null>(null);
  let error = $state('');
  let sources = $state<Record<string, boolean>>({});
  let folders = $state<Record<string, boolean>>({});
  /** "cli|profileDir", or "none" to keep layer 4 on this Mac. */
  let agentKey = $state(NO_AI);
  /** Your AI's tools for chats and Change: off unless turned on here or in Settings. */
  let agentTools = $state(false);
  let liveReads = $state(false);
  let liveWrites = $state(false);
  /**
   * The provider tile picked: 'claude', 'codex' or 'none'. Its profiles show under it. A saved
   * login that is gone lights no tile (null), so the screen never shows a pick that is not there.
   */
  const provider = $derived.by(() => {
    if (agentKey === NO_AI) return 'none';
    const cli = agentKey.split('|')[0];
    const offered = offeredAgents(data?.agents ?? []).find((a) => a.cli === cli);
    return offered?.profiles.some((p) => loginKey(cli, p.dir) === agentKey) ? cli : null;
  });
  let iconFailed = $state<Record<string, boolean>>({});

  function pickProvider(cli: string) {
    if (cli === 'none') {
      agentKey = NO_AI;
      return;
    }
    if (provider === cli) return;
    const a = data?.agents.find((x) => x.cli === cli);
    const p = a?.profiles[0];
    if (p) agentKey = loginKey(cli, p.dir);
  }
  let starting = $state(false);

  let deep = $state<Omit<DeepChoice, 'fullDisk'>>({
    documents: false,
    searches: false,
    aiPrompts: false,
    messages: false,
    calendar: false,
    mail: false
  });
  /**
   * The choice this screen opened with. Its deep switches this screen does not show (every
   * message typed to your AI) are saved back as they were.
   */
  let saved = $state.raw<AccessChoice | null>(null);
  /** A deeper read that cannot work here stays off, whatever was saved or is the default. */
  const deepWorks = (key: keyof typeof deep) => {
    const needs = deepNeeds(key);
    return !needs || platform.can(needs);
  };
  const deepFields = [
    'documents',
    'searches',
    'aiPrompts',
    'messages',
    'calendar',
    'mail'
  ] as const;
  let fullDisk = $state<{ granted: boolean; app: boolean } | null>(null);
  let checkingDisk = $state(false);

  // Topics to omit from drafts for others. The stored rules supply the initial selection.
  let guards = $state<Guardrail[]>([]);
  let guardOn = $state<Record<string, boolean>>({});
  const noneKept = $derived(guards.length > 0 && guards.every((g) => !guardOn[g.id]));
  const CATEGORY_WORDS: Record<string, string> = {
    money: 'Money',
    health: 'Health',
    location: 'Where you live',
    'home-security': 'Home security',
    children: 'Children',
    relationships: 'Relationships',
    religion: 'Religion',
    politics: 'Politics',
    sexuality: 'Sexuality',
    'career-move': 'Job searches',
    'other-people': "Other people's HR",
    legal: 'Legal matters',
    body: 'Fitness and body',
    credentials: 'Passwords and keys'
  };

  async function checkDisk() {
    checkingDisk = true;
    try {
      fullDisk = await (await fetch('/api/fulldisk')).json();
    } finally {
      checkingDisk = false;
    }
  }

  /** Coming back from System Settings: look again, so the switch shows On without a click. */
  function checkDiskAgain() {
    if (document.visibilityState === 'visible' && !fullDisk?.granted && !checkingDisk)
      void checkDisk();
  }

  async function openDiskSettings() {
    await fetch('/api/fulldisk', { method: 'POST' });
  }

  function setAllGuards(on: boolean) {
    for (const g of guards) guardOn[g.id] = on;
  }

  onMount(async () => {
    try {
      data = await api.sources();
      saved = resume ?? data.saved;
      // A scanner that cannot work here is shown but never on. A choice saved with no sources or
      // folders (only a switch was saved so far) keeps the defaults for those.
      for (const s of data.sources)
        sources[s.kind] =
          platform.can(s.kind) &&
          (saved?.sources ? !!saved.sources[s.kind] : ON_BY_DEFAULT.includes(s.kind));
      for (const f of data.folders)
        folders[f.path] = saved?.folders ? saved.folders.includes(f.path) : true;
      if (saved?.deep)
        deep = {
          documents: saved.deep.documents,
          searches: saved.deep.searches,
          aiPrompts: saved.deep.aiPrompts,
          messages: !!saved.deep.messages,
          calendar: !!saved.deep.calendar,
          mail: !!saved.deep.mail
        };
      for (const key of Object.keys(deep) as (keyof typeof deep)[])
        if (!deepWorks(key)) deep[key] = false;
      const g = await api.guardrails();
      guards = g.builtins;
      for (const b of g.builtins) guardOn[b.id] = b.enabled;
      void checkDisk();
      agentTools = !!saved?.agentTools;
      liveReads = saved?.liveReads ?? false;
      liveWrites = saved?.liveWrites ?? false;
      agentKey = saved?.privateMode
        ? NO_AI
        : preselectAgent({ saved: data.saved, resume, agents: data.agents });
    } catch (e) {
      error = String(e);
    }
  });

  function choice(): AccessChoice {
    const agent = saved?.privateMode ? undefined : pickedAgent(agentKey, saved?.agent);
    return {
      sources: {
        ...sources,
        messages: !!deep.messages,
        calendar: !!deep.calendar,
        mail: !!deep.mail
      },
      folders: Object.entries(folders)
        .filter(([, on]) => on)
        .map(([p]) => p),
      agent,
      ...(saved?.privateMode ? { privateMode: true } : {}),
      aiReadsText: saved?.aiReadsText,
      aiSaves: saved?.aiSaves,
      liveCalendar: saved?.liveCalendar,
      deep: nextDeep(saved?.deep, { ...deep, fullDisk: !!fullDisk?.granted }),
      agentTools: !!agent && agentTools,
      liveReads,
      liveWrites: liveReads && liveWrites
    };
  }

  const count = $derived(Object.values(sources).filter(Boolean).length);
  const places = $derived(Object.values(folders).filter(Boolean).length);
  const kept = $derived(guards.filter((g) => guardOn[g.id]).length);
  const writer = $derived(
    provider === 'none' || saved?.aiReadsText === false
      ? `Uuli builds your reveal on this ${w.computer}.`
      : `${data?.agents.find((a) => a.cli === provider)?.label ?? 'Your AI'} can use a summary and original passages for your reveal.`
  );

  async function start() {
    starting = true;
    // The guard switches are saved before the run reads them.
    for (const line of await saveSwitches(guards, guardOn)) toast(line);
    onstart(choice());
  }
</script>

<svelte:window onfocus={checkDiskAgain} />
<svelte:document onvisibilitychange={checkDiskAgain} />

<!--
  One screen, two columns. Each choice is a short label with its full reading in a tooltip; the
  sentence over the button says what the person has agreed to.
-->
<div class="mx-auto flex w-full max-w-[72rem] flex-col gap-4">
  <header class="flex flex-col items-center gap-1 text-center">
    <h1 class="text-level-2 font-bold">What may Uuli look at?</h1>
    <p class="text-content-secondary text-body">
      Uuli stores memory on this {w.computer}. {saved?.privateMode
        ? 'Private mode keeps external AI off.'
        : 'Review what you share before scanning.'}
    </p>
  </header>

  {#if error}
    <p class="text-status-danger-label text-body text-center" role="alert">
      Uuli could not look around: {error}
    </p>
  {:else if !data}
    <p class="text-content-muted text-body flex items-center justify-center gap-2" role="status">
      <span class="flex gap-0.5" aria-hidden="true">
        {#each [0, 1, 2] as d (d)}
          <span
            class="think-dot bg-accent size-1.5 rounded-full"
            style:animation-delay="{d * 160}ms"
          ></span>
        {/each}
      </span>
      Looking around
    </p>
  {:else}
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <!-- Left: who writes it, where to look, how deep. -->
      <div class="flex flex-col gap-4">
        {#if saved?.privateMode}
          <section class="card p-4">
            <h2 class="text-body font-semibold">Private mode</h2>
            <p class="text-small text-content-secondary">
              AI connections and chat are off. Uuli builds your reveal locally.
            </p>
          </section>
        {:else}
          <section class="card in-turn p-4" style:--i="0">
            <h2 class="text-content-secondary text-small mb-2 font-sans font-semibold">
              Uuli’s primary AI
            </h2>
            <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Uuli’s primary AI">
              {#each offeredAgents(data.agents) as a (a.cli)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={provider === a.cli}
                  onclick={() => pickProvider(a.cli)}
                  class="pressable border-border-control relative flex items-center gap-2 rounded-12 border px-3 py-2 {provider ===
                  a.cli
                    ? ''
                    : 'hover:bg-surface-card-hover hover:border-border-strong'}"
                >
                  {#if provider === a.cli}
                    <span
                      class="bg-accent-surface border-accent-line pointer-events-none absolute -inset-px rounded-12 border"
                      in:glideTo={{ key: 'access-ai' }}
                      out:glideFrom={{ key: 'access-ai' }}
                    ></span>
                  {/if}
                  {#if iconFailed[a.cli]}
                    <span
                      class="bg-surface-inset text-caption relative grid size-6 place-items-center rounded-4 font-bold"
                    >
                      {a.label[0]}
                    </span>
                  {:else}
                    <img
                      src={`/api/agent-icon?cli=${a.cli}`}
                      alt=""
                      class="relative size-6 rounded-4"
                      onerror={() => (iconFailed[a.cli] = true)}
                    />
                  {/if}
                  <span class="text-body relative font-semibold">{a.label}</span>
                  {#if a.profiles.length > 1}
                    <span
                      class="text-content-muted text-caption relative"
                      title="{a.profiles.length} logins"
                    >
                      {a.profiles.length}
                    </span>
                  {/if}
                </button>
              {/each}
              <button
                type="button"
                role="radio"
                aria-checked={provider === 'none'}
                onclick={() => pickProvider('none')}
                title="Uuli writes a plainer reveal itself, and nothing leaves this {w.computer}"
                class="pressable border-border-control relative flex items-center gap-2 rounded-12 border px-3 py-2 {provider ===
                'none'
                  ? ''
                  : 'hover:bg-surface-card-hover hover:border-border-strong'}"
              >
                {#if provider === 'none'}
                  <span
                    class="bg-accent-surface border-accent-line pointer-events-none absolute -inset-px rounded-12 border"
                    in:glideTo={{ key: 'access-ai' }}
                    out:glideFrom={{ key: 'access-ai' }}
                  ></span>
                {/if}
                <span
                  class="bg-surface-inset text-content-secondary relative grid size-6 place-items-center rounded-4"
                >
                  <Icon name="lock" size={14} />
                </span>
                <span class="text-body relative font-semibold">No AI</span>
              </button>
            </div>
            {#each data.agents.filter((a) => a.cli === provider && a.profiles.length > 1) as a (a.cli)}
              <div
                class="settle-in mt-2 flex flex-wrap gap-1.5"
                role="radiogroup"
                aria-label="{a.label} login"
              >
                {#each a.profiles as p (p.dir)}
                  {@const on = agentKey === loginKey(a.cli, p.dir)}
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    title={p.account ?? 'Not signed in'}
                    onclick={() => (agentKey = loginKey(a.cli, p.dir))}
                    class="text-small pressable border-border-subtle relative flex h-7 items-center rounded-full border px-3 font-medium {on
                      ? 'text-content-primary'
                      : 'text-content-secondary hover:text-content-primary hover:border-border-control'}"
                  >
                    {#if on}
                      <span
                        class="bg-surface-inset border-border-strong pointer-events-none absolute -inset-px rounded-full border"
                        in:glideTo={{ key: 'access-login' }}
                        out:glideFrom={{ key: 'access-login' }}
                      ></span>
                    {/if}
                    <span class="relative">{p.label}</span>
                  </button>
                {/each}
              </div>
            {/each}
            {#if agentKey !== NO_AI}
              <div class="mt-2">
                <AgentTools
                  compact
                  cli={agentKey.split('|')[0]}
                  dir={pickedAgent(agentKey)?.profileDir}
                  bind:checked={agentTools}
                />
              </div>
              <div class="mt-2">
                <LiveReads compact bind:checked={liveReads} />
              </div>
              {#if liveReads}
                <div class="mt-2">
                  <LiveWrites compact bind:checked={liveWrites} />
                </div>
              {/if}
            {/if}
          </section>
        {/if}
        <section class="card in-turn p-4" style:--i="1">
          <h2 class="text-content-secondary text-small mb-2 font-sans font-semibold">Places</h2>
          <div class="flex flex-wrap gap-2">
            {#each data.folders as f (f.path)}
              {@const on = folders[f.path]}
              <button
                type="button"
                aria-pressed={on}
                onclick={() => (folders[f.path] = !folders[f.path])}
                title={f.kind === 'code'
                  ? `${f.path}: where ${f.repos} of your code projects live`
                  : `${f.path}: file names, where downloads came from, and with documents on, what is inside`}
                class="text-body pressable flex h-8.5 items-center gap-1.5 rounded-full border ps-2.5 pe-3.5 font-medium {on
                  ? 'bg-surface-inset border-border-strong text-content-primary'
                  : 'border-border-subtle text-content-muted hover:text-content-secondary hover:border-border-control'}"
              >
                <span class="flex size-4 items-center justify-center">
                  {#if on}
                    <Icon name="check" size={14} stroke={2.6} class="text-accent-label pop-in" />
                  {:else}
                    <Icon name="plus" size={13} />
                  {/if}
                </span>
                {f.name}{#if f.repos}<span class="text-content-muted font-normal">
                    {f.repos}
                    {f.repos === 1 ? 'project' : 'projects'}
                  </span>{/if}
              </button>
            {/each}
          </div>
        </section>

        <section class="card in-turn p-4" style:--i="2">
          <h2 class="text-content-secondary text-small mb-1 font-sans font-semibold">Go deeper</h2>
          <!-- Plain facts with a switch each: rows on the one surface, not boxes in a box. -->
          <div class="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            {#each deepFields as key (key)}
              <DeepRead field={key} bind:checked={deep[key]} />
            {/each}
            <div
              class="border-border-subtle flex min-h-10 items-center justify-between gap-2 border-b"
              title={platform.why('full-disk-access') ?? SWITCHES.fullDisk.reads}
            >
              <span class="flex min-w-0 flex-col">
                <span
                  class="text-small font-medium {platform.can('full-disk-access')
                    ? ''
                    : 'text-content-secondary'}"
                >
                  {SWITCHES.fullDisk.label}
                </span>
                <Unavailable feature="full-disk-access" />
              </span>
              {#if fullDisk?.granted}
                <span class="text-status-success-label text-small flex items-center gap-1">
                  <Icon name="check" size={14} stroke={2.6} class="pop-in" /> On
                </span>
              {:else}
                <span class="flex gap-1">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!platform.can('full-disk-access')}
                    onclick={openDiskSettings}
                  >
                    Settings
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    busy={checkingDisk}
                    disabled={!platform.can('full-disk-access')}
                    onclick={checkDisk}
                  >
                    Check
                  </Button>
                </span>
              {/if}
            </div>
          </div>
        </section>
      </div>

      <!-- Right: what it reads, and what it keeps to itself. -->
      <div class="flex flex-col gap-4">
        <section class="card in-turn p-4" style:--i="1">
          <h2 class="text-content-secondary text-small mb-2 font-sans font-semibold">
            What Uuli reads
          </h2>
          <SourceTiles
            options={data.sources.filter(sourceTile)}
            selected={sources}
            onchange={(kind, on) => (sources[kind] = on)}
          />
        </section>

        <section class="card in-turn p-4" style:--i="2">
          <div class="mb-2 flex items-center justify-between gap-3">
            <h2 class="text-content-secondary text-small font-sans font-semibold">
              Topics to leave out when writing to others
            </h2>
            <span class="text-small flex gap-1">
              <button
                type="button"
                class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
                onclick={() => setAllGuards(true)}
              >
                Select all
              </button>
              <button
                type="button"
                class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
                onclick={() => setAllGuards(false)}
              >
                Clear selection
              </button>
            </span>
          </div>
          <div class="flex flex-wrap gap-1.5" title="Mark a topic only if it worries you">
            {#each guards as g (g.id)}
              {@const marked = guardOn[g.id]}
              <button
                type="button"
                aria-pressed={marked}
                onclick={() => (guardOn[g.id] = !guardOn[g.id])}
                class="text-small pressable flex h-7 items-center gap-1.5 rounded-full border px-3 font-medium {marked
                  ? 'bg-surface-inset border-border-control text-content-primary'
                  : 'border-border-subtle text-content-muted'}"
              >
                {CATEGORY_WORDS[g.category ?? ''] ?? g.phrase}
                {#if marked}
                  <Icon name="check" size={12} stroke={2.6} class="text-accent-label pop-in" />
                {/if}
              </button>
            {/each}
          </div>
          <p class="text-content-muted text-caption mt-2">
            Your AI leaves these topics out of drafts for anyone you write to. Uuli can still find
            them on this {w.computer} and use them to answer you privately. Change these choices in Settings,
            Private topics.
          </p>
        </section>
      </div>
    </div>

    <div class="flex flex-col items-center gap-2.5 pt-1 pb-3">
      <!-- What you have agreed to, in a sentence, before the one button that starts it. -->
      <p class="text-content-secondary text-small max-w-[60rem] text-center" aria-live="polite">
        {#if count === 0}
          Pick at least one thing for Uuli to read.
        {:else}
          Uuli will read
          {#key count}<span class="bump text-content-primary font-semibold tabular-nums">
              {count}
            </span>{/key}
          {count === 1 ? 'kind of thing' : 'kinds of things'}
          in
          {#key places}<span class="bump text-content-primary font-semibold tabular-nums">
              {places}
            </span>{/key}
          {places === 1 ? 'place' : 'places'}.
          {#if noneKept}
            No topics selected for outgoing drafts.
          {:else}
            {#key kept}<span class="bump text-content-primary font-semibold tabular-nums">
                {kept}
              </span>{/key}
            {kept === 1 ? 'topic' : 'topics'} left out of drafts for others.
          {/if}
          {writer}
        {/if}
      </p>
      <Button size="lg" busy={starting} disabled={count === 0} onclick={start}>
        Get to know me
      </Button>
    </div>
  {/if}
</div>
