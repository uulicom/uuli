<script lang="ts">
  import WindowInk from '#lib/settings/WindowInk.svelte';
  import { restoreHud } from '#lib/settings/hud.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import type { AccessChoice, Guardrail, Reveal, RunEvent } from '@uuli/contract';
  import { goto } from '$app/navigation';
  import { onMount, tick, untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import { openFullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import { resumeScreen, type SetupDraft } from '#lib/flow/setup-draft.ts';
  import { setupProgress } from '#lib/flow/setup-progress.ts';
  import ProjectDiscovery from '#lib/chats/ProjectDiscovery.svelte';
  import TelemetryConsent from '#lib/flow/TelemetryConsent.svelte';
  import { api, send, get, followRun, saveSwitches, type RevealPosition } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { narrate } from '#lib/flow/setup-voice.ts';
  import type { SetupStep } from '#lib/flow/setup-script.ts';
  import ExperienceGrid from '#lib/flow/ExperienceGrid.svelte';
  import Access from '#lib/flow/Access.svelte';
  import AskFolders from '#lib/flow/AskFolders.svelte';
  import ConnectWelcome from '#lib/flow/ConnectWelcome.svelte';
  import { loginKey, NO_AI, pickedAgent } from '#lib/flow/agent-pick.ts';
  import { nextDeep } from '#lib/switches.ts';
  import { folderAccess, requiresPermission } from '#lib/flow/folder-access.ts';

  import { AI_NAME } from '#lib/settings/words.ts';
  import ReadMyMac from '#lib/flow/ReadMyMac.svelte';
  import {
    PRIVACY_MODES,
    firstChoice,
    quickChoice,
    setupDisclosure,
    setupFooter,
    canStart,
    connectedPicks,
    withConnected,
    type ConnectedPicks,
    type PrivacyMode,
    type ReadsAnswer
  } from '#lib/flow/read-my-mac.ts';
  import RevealScreen from '#lib/flow/RevealScreen.svelte';
  import RunScreen from '#lib/flow/RunScreen.svelte';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Toasts from '#lib/ui/Toasts.svelte';
  import { ms, settle } from '#lib/ui/motion.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  type Screen = 'landing' | 'folders' | 'ready' | 'access' | 'run' | 'reveal';
  // Source and sharing choices stay local until Go. See docs/decisions/2026-12-22_fast-onboarding-presets.md
  let pending = $state<AccessChoice | null>(null);
  // Draft exclusions travel with the scan choices until the user starts the run.
  let guards = $state<Guardrail[]>([]);
  let guardOn = $state<Record<string, boolean>>({});
  let pickedOn = $state<'ready' | 'access'>('ready');
  /** The answer about messages and the calendar; null on a run again, which keeps what was saved. */
  import { mayNote } from '#lib/flow/day-choice.ts';
  let noteDay = $state(false);
  let answer = $state<ReadsAnswer>(null);
  let screen = $state<Screen>('landing');
  let onboarding = $state<HTMLElement>();
  /** Whether a reveal exists is not known yet: nothing shows, so a returning user sees no flash. */
  let checked = $state(false);
  let loadFailed = $state(false);
  let events = $state<RunEvent[]>([]);
  /** The latest heartbeat: what is happening now and for how long. */
  let activity = $state<Extract<RunEvent, { type: 'activity' }> | null>(null);
  let reveal = $state<Reveal | null>(null);
  let position = $state<RevealPosition | null>(null);
  let interrupted = $state(false);
  let stopFollowing: (() => void) | undefined;
  onMount(() => () => stopFollowing?.());
  let fresh = $state(false);
  /** A getting-to-know-you question is on the run screen. */
  let asking = $state(false);
  /** The run finished while a question was showing: the reveal waits for its answer or a skip. */
  let held = $state(false);
  let hasReveal = $state(false);
  let runId = $state('');
  let leaving = $state(false);
  let findingProjects = $state(false);
  let addedProjects = $state(0);

  async function bringProjects(paths: string[]) {
    const { importProjects } = await import('#lib/chats/projects.svelte.ts');
    await importProjects(paths);
    addedProjects += paths.length;
  }
  const homeReady = $derived(
    screen === 'run' &&
      !hasReveal &&
      !!runId &&
      (held || events.some((e) => e.type === 'stage' && e.stage === 'think'))
  );

  async function goHome() {
    if (leaving || !homeReady) return;
    leaving = true;
    try {
      await api.revealChoice(runId, 'home');
      await goto('/home', { replaceState: true });
    } catch {
      toast('Uuli couldn’t open Home. Try again.');
      leaving = false;
    }
  }
  /** When the core swap cleared an older memory; set only while there is no reveal. */
  let rebuilt = $state<string | null>(null);
  // Shown on the welcome screen after a memory update.
  const REBUILT_LINE =
    'Uuli remembers in a new way now. Continue to rebuild what it knows. Your list, chats and days are kept.';
  let error = $state('');
  let daily = $state<boolean>();
  let localCount = $state(false);
  let telemetry = $state<boolean>();
  let consent = $state<{ choice: AccessChoice; from: 'access' | 'ready' }>();
  let savingConsent = $state(false);
  async function answerConsent(enabled: boolean) {
    if (!consent || savingConsent) return;
    savingConsent = true;
    const { choice, from } = consent;
    try {
      await send('/api/telemetry', 'POST', { enabled, performance: false });
      telemetry = enabled;
    } catch {
      telemetry = false;
      toast('Couldn’t save that choice. Check Diagnostics in Settings.');
    } finally {
      savingConsent = false;
    }
    consent = undefined;
    await go(choice, from);
  }
  let muted = $state(false);
  const soundLabel = $derived(
    platform.audioIssue ?? (muted ? 'Unmute onboarding voice' : 'Mute onboarding voice')
  );

  let allowing = $state(false);

  /** Whether this visit is a first run, which asks about messages and the calendar, or a run again. */
  let mode = $state<PrivacyMode>();
  let preview = $state<PrivacyMode>();
  let firstRun = $state(false);
  // Check the current OS grant only after Go.
  let checking = $state(false);
  let readyKey = $state<string>();
  let preparing = $state(false);
  let revision = 0;
  let agentKey = $state<string>();
  let picks = $state<SetupDraft['picks']>();
  const progress = setupProgress();
  let canResume = $state(false);

  // Save the last review step during a run. Reopening must never start a scan or replay a prompt.
  $effect(() => {
    if (
      !checked ||
      !canResume ||
      resetting ||
      hasReveal ||
      screen === 'reveal' ||
      (screen === 'run' && !firstRun)
    )
      return;
    if (screen === 'landing' && !mode && !preview && !muted && daily !== false) {
      void progress.save(null);
      return;
    }
    void progress.save({
      version: 1,
      screen:
        screen === 'run'
          ? pending?.agent
            ? 'connect'
            : pickedOn
          : screen === 'folders'
            ? 'ready'
            : screen,
      scanning: screen === 'run',
      mode,
      preview,
      agentKey,
      muted,
      daily,
      telemetry,
      askDetail: null,
      allowing: false,
      answer,
      asksFolders: false,
      noteDay,
      pending: screen === 'landing' ? null : pending,
      guardOn,
      pickedOn,
      picks
    });
  });

  async function settings() {
    await tick();
    if ((firstRun && !canResume) || !(await progress.flush())) {
      toast('Uuli couldn’t save your place. Choose Later to keep going without restarting.');
    }
    openFullDisk();
  }

  async function resumeSetup() {
    const draft = await get<SetupDraft | null>('/api/onboarding');
    canResume = true;
    if (!draft) return;
    if (daily !== undefined) daily = draft.daily ?? false;
    telemetry = draft.telemetry;
    muted = draft.muted;
    previousMode = mode = draft.mode;
    preview = draft.preview;
    agentKey = draft.agentKey;
    if (draft.screen === 'landing') {
      firstRun = !!mode;
      return;
    }
    // Never fall back to another login if the selected profile disappeared during a restart.
    if (agentKey !== NO_AI) {
      const agents = await api.detectedAgents();
      if (
        !agents.some(
          (a) =>
            a.path &&
            !a.install &&
            a.profiles.some((p) => !p.issue && loginKey(a.cli, p.dir) === agentKey)
        )
      ) {
        firstRun = true;
        toast('Choose an AI profile again. Uuli couldn’t find the one you picked.');
        return;
      }
    }
    firstRun = true;
    answer = draft.answer;
    noteDay = draft.noteDay;
    pending = draft.pending;
    guardOn = draft.guardOn;
    pickedOn = draft.pickedOn;
    picks = draft.picks;
    if (pending?.agent && !picks) picks = connectedPicks(pending, false, false);
    interrupted = !!draft.scanning;
    // Old permission and connection steps reopen for review, never for automatic action.
    screen = resumeScreen(draft);
    if (!interrupted && !pending && agentKey) void prepare(agentKey);
  }

  const PATH = $derived<Screen[]>(
    !firstRun
      ? ['ready', 'run']
      : platform.can('full-disk-access')
        ? ['landing', 'ready', 'folders', 'run']
        : ['landing', 'ready', 'run']
  );
  const PATH_WORDS: Record<string, string> = {
    landing: 'Choose a mode',
    folders: 'Folder permissions',
    ready: 'Review',
    access: 'Your choices',
    run: 'Getting to know you'
  };
  const at = $derived(PATH.indexOf(screen === 'access' ? 'ready' : screen));
  const pickingAI = $derived(
    (screen === 'landing' || (firstRun && screen === 'ready')) &&
      (!hasReveal || (import.meta.env.DEV && import.meta.env.VITE_UULI_ONBOARDING === '1'))
  );
  const comparing = $derived(pickingAI && !mode);
  const choosingAI = $derived(pickingAI && !!mode);
  const step = $derived(comparing ? 'compare' : screen);
  $effect(() => {
    if (step !== 'reveal') onboarding?.scrollTo(0, 0);
  });

  const narration = $derived.by((): SetupStep | null => {
    if (!checked || homeReady || screen === 'reveal' || interrupted) return null;
    if (comparing) return 'compare';
    if (choosingAI) return mode === 'private' || platform.os === 'win32' ? 'ready' : 'profiles';
    if (screen === 'landing') return null;
    if (screen === 'folders') return allowing ? 'files' : 'disk';
    return screen;
  });

  $effect(() => {
    if (!platform.audioIssue && !muted && narration) return narrate(narration);
  });

  function back() {
    if (checking) return;
    revision++;
    preparing = false;
    error = '';
    readyKey = undefined;
    allowing = false;
    if (screen === 'access' || screen === 'folders') screen = 'ready';
    else {
      screen = 'landing';
      mode = undefined;
    }
  }

  function choosePrivacy(next: PrivacyMode) {
    if (previousMode !== next) {
      pending = null;
      picks = undefined;
      agentKey = undefined;
      noteDay = false;
      guards = [];
      guardOn = {};
      answer = null;
    }
    preview = mode = previousMode = next;
    firstRun = true;
    screen = next === 'private' || pending ? 'ready' : 'landing';
    if (next === 'private') void prepare(NO_AI);
  }
  let previousMode = $state<PrivacyMode>();

  async function prepare(key: string) {
    if (!mode) return;
    const current = ++revision;
    agentKey = key;
    screen = 'ready';
    if (pending) {
      pending = { ...pending, agent: pickedAgent(key, pending.agent) };
      return;
    }
    preparing = true;
    error = '';
    try {
      const data = await api.sources();
      if (current !== revision) return;
      pending = firstChoice({
        data,
        can: (id) => platform.can(id),
        agentKey: key,
        mode,
        os: platform.os
      });
      if (answer)
        pending = quickChoice({
          data,
          can: (id) => platform.can(id),
          agentKey: key,
          mode,
          answer,
          fullDisk: false
        });
      picks = pending.agent
        ? connectedPicks(
            pending,
            mode === 'connected' && pending.aiReadsText === true,
            mode === 'connected' && pending.aiReadsText === true
          )
        : undefined;
    } catch {
      if (current === revision) error = 'Couldn’t load your sources. Please try again.';
    } finally {
      if (current === revision) preparing = false;
    }
  }

  $effect(() => {
    if (choosingAI && readyKey && mode !== 'private' && readyKey !== agentKey)
      void untrack(() => prepare(readyKey!));
  });

  async function go(choice: AccessChoice, from: 'access' | 'ready') {
    if (checking || !canStart(choice)) return;
    if (
      firstRun &&
      !platform.sample &&
      mode !== 'private' &&
      !choice.privateMode &&
      telemetry === undefined
    ) {
      checking = true;
      const previous = await get<{ chosen: boolean; enabled: boolean; privateMode: boolean }>(
        '/api/telemetry'
      ).catch(() => null);
      checking = false;
      if (!previous?.chosen && !previous?.privateMode) {
        consent = { choice, from };
        return;
      }
      telemetry = previous.enabled;
    }
    pickedOn = from;
    pending = choice;
    checking = true;
    error = '';
    try {
      if (platform.can('full-disk-access')) {
        const [disk, folders] = await Promise.all([
          get<{ granted: boolean }>('/api/fulldisk'),
          folderAccess()
        ]);
        if (!disk.granted && !folders.fullDisk && requiresPermission(choice, folders)) {
          allowing = false;
          screen = 'folders';
          return;
        }
        choice = {
          ...choice,
          deep: nextDeep(choice.deep, { fullDisk: disk.granted || folders.fullDisk })
        };
      }
      restartScan(choice);
    } catch {
      error = 'Couldn’t check permissions. Please try again.';
    } finally {
      checking = false;
    }
  }
  function finishPermissions(granted: boolean) {
    if (screen !== 'folders' || !pending) return;
    restartScan({ ...pending, deep: nextDeep(pending.deep, { fullDisk: granted }) });
  }

  function runAgain() {
    firstRun = false;
    agentKey = undefined;
    noteDay = false;
    answer = null;
    pending = null;
    guards = [];
    guardOn = {};
    screen = 'ready';
  }
  /** How each step's words arrive: a short rise, after the screen changes. */
  const arrive = { y: 10, duration: ms(280), delay: ms(70) };

  onMount(() => settle(300));
  onMount(() => {
    if (
      import.meta.env.DEV &&
      import.meta.env.VITE_UULI_DESKTOP_DEV === 'daily' &&
      platform.os !== 'darwin' &&
      !platform.sample
    )
      restoreHud();
  });

  onMount(async () => {
    // An unfinished first reveal takes precedence over Home, but never an explicit destination.
    const asked = new URL(location.href).searchParams;
    try {
      const latest = await api.latestReveal();
      hasReveal = !!latest.reveal;
      rebuilt = latest.rebuilt;
      if (
        latest.home &&
        !asked.has('landing') &&
        !asked.has('again') &&
        !(asked.has('reveal') && latest.home.ready)
      ) {
        await goto('/home', { replaceState: true });
        return;
      }
      if (
        !latest.reveal &&
        !latest.home &&
        !latest.rebuilt &&
        !latest.running &&
        !platform.sample
      ) {
        const status = await get<{
          daily: { mode: string; fresh: boolean };
          chosen: boolean;
          privateMode: boolean;
        }>('/api/telemetry').catch(() => null);
        if (status && status.daily.mode !== 'off' && status.daily.fresh) {
          daily = !asked.has('landing') && !status.chosen && !status.privateMode;
          localCount = status.daily.mode === 'preview';
        }
      }
      if (!latest.reveal && !asked.has('landing')) {
        await resumeSetup();
        if (latest.running) {
          interrupted = false;
          screen = 'run';
          watchRun(latest.running);
        }
      } else if (!latest.reveal) canResume = true;
      else if (
        asked.has('reveal') ||
        (latest.resume && !asked.has('landing') && !asked.has('again'))
      ) {
        if (latest.home) await api.revealChoice(latest.home.run, 'dismiss');
        reveal = latest.reveal;
        position = latest.resume ?? null;
        fresh = !!position;
        screen = 'reveal';
      } else if (latest.reveal && asked.has('again')) runAgain();
      else if (latest.reveal && !asked.has('landing') && !import.meta.env.DEV) {
        await goto('/home', { replaceState: true });
        return;
      }
      checked = true;
    } catch {
      // A failed read must never replace a saved setup with a fresh one.
      loadFailed = true;
    } finally {
      if (platform.linuxDesktop) {
        await tick();
        const shell = (
          window as Window & {
            __TAURI_INTERNALS__?: { invoke(name: string): Promise<unknown> };
          }
        ).__TAURI_INTERNALS__;
        void shell?.invoke('window_ready').catch(() => {});
      }
    }
  });

  function chooseAccess(choice: AccessChoice, on: 'ready' | 'access') {
    pending = choice;
    pickedOn = on;
    agentKey = choice.agent ? loginKey(choice.agent.cli, choice.agent.profileDir) : NO_AI;
    if (firstRun)
      void start(
        {
          ...choice,
          aiReadsText: false,
          pillSees: false,
          aiSaves: false,
          liveCalendar: false,
          liveReads: false,
          liveWrites: false
        },
        false,
        false
      );
    else void start(choice);
  }

  function startConnected(choice: AccessChoice, selected: ConnectedPicks) {
    picks = selected;
    const sorts = !!(choice.sources.messages || choice.sources.mail);
    void start(
      withConnected(choice, selected, new Date()),
      sorts && selected.text && selected.sort,
      selected.text && selected.names
    );
  }

  function restartScan(choice: AccessChoice) {
    if (choice.agent && picks) startConnected(choice, picks);
    else chooseAccess(choice, pickedOn);
  }

  async function start(choice: AccessChoice, sort: boolean | null = null, names?: boolean) {
    pending = choice;
    error = '';
    events = [];
    runId = '';
    held = false;
    interrupted = false;
    screen = 'run';
    let id: string;
    try {
      if (firstRun && canResume) {
        await tick();
        if (!(await progress.flush())) toast('Uuli couldn’t save your place in setup.');
      }
      if (!import.meta.env.DEV && !(await fetch('/api/models', { method: 'POST' })).ok)
        throw Error('Local search needs a download. Check your connection and try again.');
      // Backing out of the access picker or resuming a later step keeps only the switch values.
      if (!guards.length && Object.keys(guardOn).length) {
        guards = (await api.guardrails()).builtins.filter((g) => Object.hasOwn(guardOn, g.id));
      }
      for (const line of await saveSwitches(guards, guardOn)) toast(line);
      if (names !== undefined) await api.setShareNames(names);
      if (sort !== null) await api.setWatch({ aiSort: sort });
      if (firstRun && daily !== undefined && !platform.sample) {
        await send('/api/telemetry', 'POST', {
          initial: true,
          daily: daily && mode === 'connected' && !choice.privateMode
        }).catch(() => toast('Couldn’t save the daily count choice. Check Settings.'));
      }
      ({ id } = await api.startRun(choice, {
        noteDay: firstRun && !platform.sample && mayNote(choice, noteDay, platform.os)
      }));
      if (firstRun && daily) window.dispatchEvent(new Event('daily-choice'));
    } catch (e) {
      error = e instanceof Error ? e.message : 'Uuli could not start the run.';
      screen = pickedOn;
      return;
    }
    watchRun(id);
  }

  function watchRun(id: string) {
    runId = id;
    activity = null;
    stopFollowing?.();
    stopFollowing = followRun(id, (e) => {
      if (e.type === 'activity') {
        activity = e;
        return;
      }
      events = [...events, e];
      if (e.type === 'reveal') {
        if (canResume) void progress.save(null);
        canResume = false;
        position = hasReveal ? null : { run: id, beat: '' };
        reveal = e.reveal;
        fresh = true;
        if (!hasReveal || asking) held = true;
        else screen = 'reveal';
      }
      if (e.type === 'error') {
        error = e.message;
        screen = pickedOn;
      }
    });
  }

  let confirmReset = $state(false);
  let resetting = $state(false);
  let resetNote = $state('');
  async function reset() {
    if (resetting) return;
    resetting = true;
    resetNote = '';
    try {
      await progress.flush();
      const r = await fetch('/api/dev/reset', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: 'RESET DEV' })
      });
      if (r.ok && (await r.json()).restarting) {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch {
          /* WebKit may have storage disabled. */
        }
        return;
      }
      if (r.status === 409)
        resetNote = 'Finish active chats, previews and scans before resetting Dev.';
    } catch {
      /* Keep the dialog open to retry. */
    }
    resetNote ||= 'Could not restart Uuli Dev. Try again.';
    resetting = false;
  }

  async function showLast() {
    const latest = await api.latestReveal();
    reveal = latest.reveal;
    position = latest.resume ?? null;
    fresh = !!position;
    if (reveal) screen = 'reveal';
  }
</script>

{#if consent}<TelemetryConsent busy={savingConsent} choose={answerConsent} />{/if}

{#snippet startActions()}
  {#if error}<p role="alert" class="text-status-danger-label text-body">{error}</p>
    {#if !pending && agentKey}<Button variant="secondary" onclick={() => prepare(agentKey!)}>
        Try again
      </Button>{/if}
  {/if}
  {#if pending}
    {const choice = $derived(pending)}
    <Button
      size="lg"
      busy={checking}
      disabled={!canStart(choice) || preparing || (mode !== 'private' && readyKey !== agentKey)}
      onclick={() => go(choice, 'ready')}
    >
      Get Started<Icon name="arrow-right" size={16} />
    </Button>
  {:else if preparing}<p role="status">Checking your sources…</p>{/if}
{/snippet}
{#snippet startDetails()}
  {#if pending}
    {const choice = $derived(pending)}
    <Button
      variant="quiet"
      size="sm"
      disabled={checking || (mode !== 'private' && readyKey !== agentKey)}
      onclick={() => {
        error = '';
        screen = 'access';
      }}
    >
      Customize what Uuli touches
    </Button>
    <footer
      class="mt-2 max-w-[38rem] space-y-1 border-t border-border-subtle pt-3 text-content-secondary"
    >
      {#if platform.os === 'linux' && mode === 'connected' && choice.pillSees && picks?.text}
        <WindowInk />
      {/if}
      <p class="text-small text-content-secondary text-pretty">
        {setupFooter(choice, picks, w.system)}
      </p>
      {#if choice.agent && picks?.text}
        <details class="text-small">
          <summary class="cursor-pointer text-accent-label"> What data is included? </summary>
          <p class="mt-2 text-pretty">
            {setupDisclosure(choice, picks, AI_NAME[choice.agent.cli], w.system)}
          </p>
        </details>
      {/if}
      {#if !platform.sample && noteDay && mayNote(choice, true, platform.os)}<p class="text-small">
          Note my day will start after the scan.
        </p>{/if}
    </footer>
  {/if}
{/snippet}

{#if import.meta.env.DEV && checked && !loadFailed}
  <span hidden data-dev-onboarding-ready></span>
{/if}
{#if loadFailed}
  <main class="flex h-full flex-col items-center justify-center gap-4">
    <p role="alert">Uuli couldn’t load your saved progress.</p>
    <Button onclick={() => location.reload()}>Try again</Button>
  </main>
{:else if screen === 'reveal' && reveal}
  <RevealScreen {reveal} {position} first={fresh} />
{:else if checked}
  <main
    bind:this={onboarding}
    class={[
      'setup relative flex h-full flex-col items-center justify-center-safe overflow-y-auto px-3 sm:px-6',
      {
        steps: !pickingAI && at >= 0,
        review: choosingAI,
        split: choosingAI && mode !== 'private',
        'short-setup': comparing || screen === 'access' || (platform.linuxDesktop && choosingAI)
      }
    ]}
  >
    {#if !homeReady && ((at >= 0 && screen !== 'landing') || pickingAI)}
      <nav
        class="setup-progress bg-surface-window/80 fixed z-50 flex h-8 items-center gap-2 rounded-full px-1 backdrop-blur-md"
        aria-label="Getting started"
        in:fly={{ x: -8, duration: ms(240) }}
      >
        {#if !comparing && screen !== 'run'}
          <button
            type="button"
            class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small flex h-7.5 items-center gap-1 rounded-8 ps-1.5 pe-2.5 font-medium"
            aria-label={choosingAI && !platform.sample ? 'Back to privacy choices' : 'Back'}
            onclick={back}
            disabled={checking}
          >
            <Icon name="chevron-right" size={15} class="rotate-180 rtl:rotate-0" />
            Back
          </button>
        {/if}
        {#if comparing}
          <span class="text-content-secondary text-small ps-2.5" role="status">
            1 of 2 · {platform.sample ? 'Garden club' : 'Choose a mode'}
          </span>
        {:else if choosingAI}
          <span class="step-label text-content-secondary text-small" role="status">
            2 of 2 · {PRIVACY_MODES.find((item) => item.id === mode)?.title}
          </span>
        {:else if firstRun}
          <span class="step-label text-content-secondary text-small" role="status">
            {PATH_WORDS[screen]}
          </span>
        {:else}
          <ol class="flex items-center gap-1.5 ps-1" aria-label="Step {at + 1} of {PATH.length}">
            {#each PATH as p, i (p)}
              <li
                class="ease-spring h-1.5 rounded-full transition-[inline-size,background-color] duration-(--motion-base) {i ===
                at
                  ? 'bg-accent w-5'
                  : i < at
                    ? 'bg-content-secondary w-1.5'
                    : 'bg-surface-inset w-1.5'}"
                aria-current={i === at ? 'step' : undefined}
              >
                <span class="sr-only">{PATH_WORDS[p]}</span>
              </li>
            {/each}
          </ol>
          <span class="step-label text-content-secondary text-small" aria-hidden="true">
            {PATH_WORDS[screen]}
          </span>
        {/if}
        <button
          type="button"
          class="pressable text-content-secondary hover:bg-surface-card-hover hover:text-content-primary inline-flex size-7 items-center justify-center rounded-full"
          aria-label={soundLabel}
          title={soundLabel}
          disabled={!!platform.audioIssue}
          onclick={() => (muted = !muted)}
        >
          <Icon name={muted || platform.audioIssue ? 'speaker-off' : 'speaker'} size={16} />
        </button>
      </nav>
    {/if}

    <div
      class={[
        'flex w-full shrink-0 flex-col items-center',
        {
          'split-body': choosingAI && mode !== 'private',
          'choosing-sources': screen === 'access' && platform.linuxDesktop
        }
      ]}
    >
      {#if homeReady}
        <section class="flex w-full max-w-lg flex-col items-center text-center" in:fly={arrive}>
          <UuliDraw width={116} />
          <h1 class="text-display mt-7 font-bold">You’re all set.</h1>
          <p class="text-reading text-content-secondary mt-3 text-balance" role="status">
            {#if reveal}
              Your Reveal is ready. See what Uuli discovered about you.
            {:else}
              Start using Uuli now. Your Reveal will be waiting on Home when it’s ready.
            {/if}
          </p>
          <div class="mt-7 flex flex-wrap items-center justify-center gap-3">
            <Button size="lg" busy={leaving} onclick={goHome}>
              Go to Home <Icon name="arrow-right" size={17} />
            </Button>
            {#if reveal}
              <Button
                size="lg"
                variant="secondary"
                disabled={leaving}
                onclick={() => {
                  held = false;
                  screen = 'reveal';
                }}
              >
                <Icon name="sparkle" size={17} /> Explore my Reveal
              </Button>
            {:else}
              <span class="text-small text-content-muted inline-flex items-center gap-2 px-3">
                <Icon name="sparkle" size={16} class="text-accent-label" />
                {activity?.detail ?? 'Preparing your Reveal…'}
              </span>
            {/if}
          </div>
          {#if pending?.liveReads && pending.sources?.agents && !pending.privateMode}
            <div
              class="mt-7 flex w-full flex-wrap items-center justify-between gap-3 rounded-12 border border-border-subtle bg-surface-card p-4 text-start"
            >
              <div class="flex-1 basis-52">
                <p role="status" class="font-semibold">
                  {#if addedProjects}
                    {addedProjects} {addedProjects === 1 ? 'project' : 'projects'} added
                  {:else}
                    Bring your projects into Uuli
                  {/if}
                </p>
                <p class="mt-1 text-small text-content-secondary">
                  {addedProjects
                    ? 'Open Projects in the sidebar to pick up where you left off.'
                    : 'Find working folders from your recent AI sessions.'}
                </p>
              </div>
              <Button
                variant="secondary"
                disabled={leaving}
                onclick={() => (findingProjects = true)}
              >
                <Icon name="folder" size={16} />
                {addedProjects ? 'Find more' : 'Find projects'}
              </Button>
            </div>
          {/if}
        </section>
        {#if findingProjects}
          <ProjectDiscovery onclose={() => (findingProjects = false)} onimport={bringProjects} />
        {/if}
      {:else if pickingAI || (at >= 0 && screen !== 'landing')}
        <ConnectWelcome
          {comparing}
          actions={startActions}
          details={startDetails}
          picking={choosingAI && mode !== 'private'}
          locked={checking || preparing}
          working={screen === 'run' && !held}
          initialKey={agentKey}
          onready={(key) => (readyKey = key)}
          notice={rebuilt ? REBUILT_LINE : undefined}
        />
        {#if comparing}
          {#if platform.sample}
            <section class="mx-auto flex max-w-md flex-col items-center gap-4 px-5 text-center">
              <h1 class="text-level-4 font-semibold">Explore the garden club sample</h1>
              <p class="text-body text-content-secondary">
                Try a reveal with fictional files, browser visits and chat alerts. This sample uses
                Private mode and starts fresh each time. Close this window to end the sample. Your
                usual profile stays separate.
              </p>
              <Button size="lg" onclick={() => choosePrivacy('private')}>Start sample</Button>
            </section>
          {:else}
            <ExperienceGrid bind:daily local={localCount} bind:preview oncontinue={choosePrivacy} />
          {/if}
          {#if rebuilt}<p class="text-small mt-2">{REBUILT_LINE}</p>{/if}
        {:else if choosingAI && mode === 'private'}
          <div class="mx-auto flex w-full max-w-[44rem] flex-col items-center gap-2 text-center">
            <h1 class="text-display font-bold tracking-tight mt-4">Ready for local search</h1>
            <p class="text-body text-content-secondary mb-3">
              Search your memory without connecting an AI.
            </p>
            {@render startActions()}
            {@render startDetails()}
          </div>
        {/if}
      {/if}

      {#if screen === 'landing'}
        {#if !pickingAI}
          <div class="flex flex-col items-center gap-4 text-center">
            <!-- The first meeting: the mark draws itself in once and stays. It is the name. -->
            <h1 class="rise-in pb-2"><UuliDraw width={176} /></h1>
            <p
              class="rise-in text-level-4 text-content-secondary max-w-[30rem]"
              style:animation-delay="calc(var(--motion-step) * 3)"
            >
              Half second brain, half assistant. Uuli gets to know you from your own {w.computer},
              and keeps it there.
            </p>
            <div
              class="rise-in flex flex-wrap justify-center gap-3 pt-4"
              style:animation-delay="calc(var(--motion-step) * 6)"
            >
              <Button size="lg" onclick={() => goto('/home')}>Open Uuli</Button>
              <Button size="lg" variant="secondary" onclick={showLast}>See what I know</Button>
              <Button size="lg" variant="quiet" onclick={runAgain}>Run again</Button>
            </div>
          </div>
        {/if}
        {#if import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV}
          <div class="fixed end-4 bottom-4 z-50">
            <Button
              size="sm"
              variant="quiet"
              onclick={() => {
                resetNote = '';
                confirmReset = true;
              }}
            >
              Reset (dev)
            </Button>
          </div>
          {#if confirmReset}
            <Confirm
              title="Erase this Uuli Dev profile?"
              confirm={resetting ? 'Restarting Dev…' : 'Erase and restart Dev'}
              busy={resetting}
              onconfirm={reset}
              oncancel={() => {
                if (!resetting) confirmReset = false;
              }}
            >
              <p>
                This deletes Dev chats, memories, saved connections and settings. Collection stops
                and setup starts over in this window. You can’t undo this.
              </p>
              <p>
                Production, project files, {w.computer} permissions and sign-ins in other apps stay as
                they are.
              </p>
              {#if resetNote}<p role="alert" class="text-status-danger-label">{resetNote}</p>{/if}
            </Confirm>
          {/if}
        {/if}
      {:else if screen === 'folders' && pending}
        <div class="w-full pt-6" in:fly={arrive}>
          <AskFolders
            choice={pending}
            onsettings={settings}
            bind:allowing
            ondone={finishPermissions}
          />
        </div>
      {:else if screen === 'ready' && !firstRun}
        <div class="w-full pt-6" in:fly={arrive}>
          {#if error}
            <p class="text-status-danger-label text-body mb-4 text-center" role="alert">
              {error}
            </p>
          {/if}
          <ReadMyMac
            {firstRun}
            bind:noteDay
            onsettings={settings}
            bind:resume={pending}
            mode={firstRun ? mode : undefined}
            {answer}
            {agentKey}
            onstart={(choice) => chooseAccess(choice, 'ready')}
            onchoose={(choice) => {
              pending = choice;
              screen = 'access';
            }}
          />
        </div>
      {:else if screen === 'access'}
        <div class="access-panel w-full pt-6" in:fly={arrive}>
          {#if error}
            <p class="text-status-danger-label text-body mb-4 text-center" role="alert">
              {error}
            </p>
          {/if}
          {#if pending}
            <Access
              onsettings={settings}
              {firstRun}
              bind:noteDay
              bind:picks
              {checking}
              onback={back}
              onstart={(choice) =>
                firstRun ? go(choice, 'access') : chooseAccess(choice, 'access')}
              bind:choice={pending}
              bind:guards
              bind:guardOn
            />
          {/if}
        </div>
      {:else if screen === 'run' && interrupted && pending}
        {const choice = $derived(pending)}
        <div class="mx-auto flex max-w-[32rem] flex-col items-center gap-4 text-center">
          <h1 class="text-level-2 font-bold">Your scan was interrupted</h1>
          <p class="text-body text-content-secondary">
            Uuli saved your choices. Restart the scan to finish your reveal.
          </p>
          <Button size="lg" onclick={() => go(choice, 'ready')}>Restart scan</Button>
          <Button
            variant="quiet"
            onclick={() => {
              interrupted = false;
              screen = 'ready';
            }}
          >
            Review choices
          </Button>
        </div>
      {:else if screen === 'run' && !homeReady}
        <div class="flex w-full justify-center pt-[min(2rem,3vh)]" in:fly={arrive}>
          <RunScreen
            {events}
            {activity}
            finished={held}
            bind:asking
            onsettled={() => {
              if (held && reveal) {
                held = false;
                screen = 'reveal';
              }
            }}
          />
        </div>
      {/if}
    </div>
  </main>
{/if}

<Toasts />

<style>
  .setup {
    padding-block: max(2.75rem, calc(44px * var(--title-scale, 1)));
  }
  .setup.review {
    padding-block: 2.6rem 1rem;
  }
  @media (min-width: 701px) and (min-height: 500px) {
    .choosing-sources {
      block-size: 100%;
      max-block-size: 48rem;
      min-block-size: 0;
      flex-shrink: 1;
    }
    .choosing-sources .access-panel {
      min-block-size: 0;
      flex: 1;
      display: flex;
      flex-direction: column;
      padding-block-start: clamp(0.5rem, 1.5vh, 1rem);
    }
  }
  @media (max-height: 720px) and (min-width: 701px) {
    .setup.short-setup {
      padding-block-end: 0.75rem;
    }
    .setup.short-setup .access-panel {
      padding-block-start: 0.375rem;
    }
  }
  .setup.review.split {
    padding: 0;
    overflow: hidden;
  }
  .split-body {
    block-size: 100%;
    min-block-size: 0;
  }
  .setup-progress {
    inset-block-start: calc(20px * var(--title-scale, 1));
    inset-inline-start: var(--title-inset, 12px);
    translate: 0 -50%;
    scale: var(--title-scale, 1);
    transform-origin: 0 50%;
    white-space: nowrap;
  }
  @media (max-width: 40rem) {
    .setup-progress .step-label {
      display: none;
    }
  }
  .setup-progress:dir(rtl) {
    transform-origin: 100% 50%;
  }
  .steps :global(h1.text-level-2) {
    font-size: clamp(1.65rem, 3.4vw, 2.6rem);
    line-height: 1.1;
    letter-spacing: -0.04em;
  }
  .steps :global(.card) {
    background-color: color-mix(in srgb, var(--color-surface-card) 91%, transparent);
  }
</style>
