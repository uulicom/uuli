<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { AccessChoice, Guardrail, Reveal, RunEvent } from '@uuli/contract';
  import { goto } from '$app/navigation';
  import { onMount, tick } from 'svelte';
  import { fly } from 'svelte/transition';
  import { openFullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import type { SetupDraft } from '#lib/flow/setup-draft.ts';
  import { setupProgress } from '#lib/flow/setup-progress.ts';
  import { api, get, followRun, saveSwitches, type RevealPosition } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { narrate } from '#lib/flow/setup-voice.ts';
  import type { SetupStep } from '#lib/flow/setup-script.ts';
  import ExperienceGrid from '#lib/flow/ExperienceGrid.svelte';
  import SetupSky from '#lib/flow/SetupSky.svelte';
  import Access from '#lib/flow/Access.svelte';
  import AskFolders from '#lib/flow/AskFolders.svelte';
  import ConnectWelcome from '#lib/flow/ConnectWelcome.svelte';
  import { loginKey, NO_AI } from '#lib/flow/agent-pick.ts';
  import AskReads from '#lib/flow/AskReads.svelte';
  import { folderAccess, needsAsking } from '#lib/flow/folder-access.ts';
  import Connected from '#lib/flow/Connected.svelte';
  import { AI_NAME } from '#lib/settings/words.ts';
  import ReadMyMac from '#lib/flow/ReadMyMac.svelte';
  import {
    PRIVACY_MODES,
    withConnected,
    type ConnectedPicks,
    type PrivacyMode,
    type ReadsAnswer
  } from '#lib/flow/read-my-mac.ts';
  import RevealScreen from '#lib/flow/RevealScreen.svelte';
  import RunScreen from '#lib/flow/RunScreen.svelte';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Toasts from '#lib/ui/Toasts.svelte';
  import { ms, settle } from '#lib/ui/motion.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  type Screen = 'landing' | 'ask' | 'folders' | 'ready' | 'access' | 'connect' | 'run' | 'reveal';
  /** The access choice carries through the optional AI permissions step. */
  let pending = $state<AccessChoice | null>(null);
  // Draft exclusions travel with the scan choices until the user starts the run.
  let guards = $state<Guardrail[]>([]);
  let guardOn = $state<Record<string, boolean>>({});
  let nameChoice = $state<Promise<boolean>>();
  /** Back from AI permissions returns to the screen where the person chose access. */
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
  /** When the core swap cleared an older memory; set only while there is no reveal. */
  let rebuilt = $state<string | null>(null);
  // Shown on the welcome screen after a memory update.
  const REBUILT_LINE =
    'Uuli remembers in a new way now. Continue to rebuild what it knows. Your list, chats and days are kept.';
  let error = $state('');
  let muted = $state(false);
  let askDetail = $state<'disk' | 'skip' | null>(null);
  let allowing = $state(false);

  /** Whether this visit is a first run, which asks about messages and the calendar, or a run again. */
  let mode = $state<PrivacyMode>();
  let preview = $state<PrivacyMode>();
  let firstRun = $state(false);
  /** This first run asks about Desktop, Documents and Downloads: macOS has not been asked yet. */
  let asksFolders = $state(false);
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
    if (screen === 'landing' && !mode && !preview && !muted) {
      void progress.save(null);
      return;
    }
    void progress.save({
      version: 1,
      screen: screen === 'run' ? (pending?.agent ? 'connect' : pickedOn) : screen,
      scanning: screen === 'run',
      mode,
      preview,
      agentKey,
      muted,
      askDetail: screen === 'ask' ? askDetail : null,
      allowing: screen === 'folders' && allowing,
      answer,
      asksFolders,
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
    muted = draft.muted;
    mode = draft.mode;
    preview = draft.preview;
    agentKey = draft.agentKey;
    if (draft.screen === 'landing') return;
    // Never fall back to another login if the selected profile disappeared during a restart.
    if (agentKey !== NO_AI) {
      const agents = await api.detectedAgents();
      if (
        !agents.some(
          (a) => a.path && !a.install && a.profiles.some((p) => loginKey(a.cli, p.dir) === agentKey)
        )
      ) {
        toast('Choose an AI profile again. Uuli couldn’t find the one you picked.');
        return;
      }
    }
    firstRun = true;
    askDetail = draft.askDetail;
    answer = draft.answer;
    asksFolders = draft.asksFolders;
    allowing = draft.allowing;
    noteDay = draft.noteDay;
    pending = draft.pending;
    guardOn = draft.guardOn;
    pickedOn = draft.pickedOn;
    picks = draft.picks;
    if (draft.screen === 'connect') nameChoice = api.shareNames();
    interrupted = !!draft.scanning;
    screen = interrupted ? 'run' : draft.screen;
  }

  const askReads = $derived(platform.can('messages') || platform.can('calendar'));
  // The first run as a short path: where you are in it, and one step back, always in reach. The
  // full access screen stands in the "Read my Mac" step.
  // The first run asks how connected Uuli should be, when an AI is picked to connect to.
  const asksConnected = $derived(firstRun && !!pending?.agent);
  const PATH = $derived<Screen[]>(
    firstRun
      ? [
          ...(askReads ? (['ask'] as Screen[]) : []),
          ...(asksFolders ? (['folders'] as Screen[]) : []),
          'ready',
          ...(asksConnected ? (['connect'] as Screen[]) : []),
          'run'
        ]
      : ['ready', 'run']
  );
  const PATH_WORDS: Record<string, string> = {
    ask: 'Messages and calendar',
    folders: 'Your files',
    ready: 'What Uuli reads',
    access: 'What Uuli reads',
    connect: 'Your AI',
    run: 'Getting to know you'
  };
  const at = $derived(PATH.indexOf(screen === 'access' ? 'ready' : screen));
  const pickingAI = $derived(
    screen === 'landing' &&
      (!hasReveal || (import.meta.env.DEV && import.meta.env.VITE_UULI_ONBOARDING === '1'))
  );
  const comparing = $derived(pickingAI && !mode);
  const choosingAI = $derived(pickingAI && !!mode);
  const step = $derived(comparing ? 'compare' : screen);
  $effect(() => {
    if (step !== 'reveal') onboarding?.scrollTo(0, 0);
  });

  const narration = $derived.by((): SetupStep | null => {
    if (!checked || screen === 'reveal' || interrupted) return null;
    if (comparing) return 'compare';
    if (choosingAI) return 'profiles';
    if (screen === 'landing') return null;
    if (screen === 'ask') return askDetail ?? (platform.can('calendar') ? 'ask' : 'alerts');
    if (screen === 'folders' && allowing) return 'files';
    if (screen === 'ready' && firstRun && mode === 'connected') return 'more';
    return screen;
  });

  $effect(() => {
    if (!muted && narration) return narrate(narration);
  });

  function back() {
    askDetail = null;
    allowing = false;
    if (screen === 'ask') screen = 'landing';
    else if (screen === 'folders') screen = askReads ? 'ask' : 'landing';
    else if (screen === 'ready')
      screen = firstRun ? (asksFolders ? 'folders' : askReads ? 'ask' : 'landing') : 'landing';
    else if (screen === 'access') screen = 'ready';
    else if (screen === 'connect') screen = pickedOn;
    // Private skips the AI picker. Its first step can be Ask or Ready, depending on platform.
    if (screen === 'landing' && mode === 'private') mode = undefined;
  }

  function choosePrivacy(next: PrivacyMode) {
    preview = next;
    mode = next;
    if (next === 'private') begin(NO_AI);
  }

  function begin(key: string) {
    if (key === NO_AI && mode !== 'private') return;
    agentKey = key;
    firstRun = true;
    asksFolders = false;
    picks = undefined;
    noteDay = false;
    answer = null;
    pending = null;
    guards = [];
    guardOn = {};
    // Where neither can be read, there is nothing to ask.
    screen = askReads ? 'ask' : 'ready';
  }

  /**
   * After the messages question: Desktop, Documents and Downloads, when macOS has not been asked
   * about them and Full Disk Access does not cover them. Otherwise straight on.
   */
  async function afterAsk() {
    if (platform.can('full-disk-access')) {
      try {
        asksFolders = asksFolders || needsAsking(await folderAccess());
      } catch {
        // The core is restarting: Read my Mac asks for them as the run starts.
      }
    }
    if (screen !== 'ask') return;
    screen = asksFolders ? 'folders' : 'ready';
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

  onMount(async () => {
    // An unfinished first reveal takes precedence over Home, but never an explicit destination.
    const asked = new URL(location.href).searchParams;
    try {
      const latest = await api.latestReveal();
      hasReveal = !!latest.reveal;
      rebuilt = latest.rebuilt;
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
        reveal = latest.reveal;
        position = latest.resume ?? null;
        fresh = !!position;
        screen = 'reveal';
      } else if (latest.reveal && asked.has('again')) runAgain();
      else if (latest.reveal && !asked.has('landing') && !import.meta.env.DEV) {
        await goto('/home', { replaceState: true });
        return;
      }
    } catch {
      // A failed read must never replace a saved setup with a fresh one.
      loadFailed = true;
      return;
    }
    checked = true;
  });

  function chooseAccess(choice: AccessChoice, on: 'ready' | 'access') {
    pending = choice;
    pickedOn = on;
    agentKey = choice.agent ? loginKey(choice.agent.cli, choice.agent.profileDir) : NO_AI;
    if (firstRun && choice.agent) {
      nameChoice = api.shareNames();
      screen = 'connect';
    } else if (firstRun)
      void start(
        {
          ...choice,
          aiReadsText: false,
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
      ({ id } = await api.startRun(choice, { noteDay: firstRun && mayNote(choice, noteDay) }));
    } catch (e) {
      error = e instanceof Error ? e.message : 'Uuli could not start the run.';
      screen = pickedOn;
      return;
    }
    watchRun(id);
  }

  function watchRun(id: string) {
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
        if (asking) held = true;
        else screen = 'reveal';
      }
      if (e.type === 'error') {
        error = e.message;
        screen = pickedOn;
      }
    });
  }

  // The development reset: the first click arms it for four seconds, the second forgets.
  let confirmReset = $state(false);
  let resetting = $state(false);
  let resetNote = $state('');
  let disarm: ReturnType<typeof setTimeout> | undefined;
  async function reset() {
    if (!confirmReset) {
      confirmReset = true;
      resetNote = '';
      disarm = setTimeout(() => (confirmReset = false), 4000);
      return;
    }
    clearTimeout(disarm);
    resetting = true;
    await progress.flush();
    const r = await fetch('/api/dev/reset', { method: 'POST' });
    const j = (await r.json().catch(() => ({ removed: 0 }))) as { removed?: number };
    resetting = false;
    confirmReset = false;
    // A refused reset forgot nothing, so the page keeps what it shows.
    if (!r.ok) {
      resetNote = 'Reset failed.';
      return;
    }
    progress.reset();
    canResume = true;
    firstRun = false;
    asksFolders = false;
    askDetail = null;
    allowing = false;
    noteDay = false;
    answer = null;
    pending = null;
    guardOn = {};
    guards = [];
    picks = undefined;
    mode = undefined;
    preview = undefined;
    hasReveal = false;
    // The reset forgets the core swap's mark too, so the next start is a first run's.
    rebuilt = null;
    position = null;
    interrupted = false;
    reveal = null;
    agentKey = undefined;
    events = [];
    resetNote = `Forgot ${j.removed ?? 0} things. Fresh start.`;
    muted = false;
  }

  async function showLast() {
    const latest = await api.latestReveal();
    reveal = latest.reveal;
    position = latest.resume ?? null;
    fresh = !!position;
    if (reveal) screen = 'reveal';
  }
</script>

{#if loadFailed}
  <main class="flex h-full flex-col items-center justify-center gap-4">
    <p role="alert">Uuli couldn’t load your saved progress.</p>
    <Button onclick={() => location.reload()}>Try again</Button>
  </main>
{:else if screen === 'reveal' && reveal}
  <RevealScreen {reveal} {position} first={fresh} />
{:else if checked}
  <SetupSky />
  <main
    class:steps={at >= 0}
    bind:this={onboarding}
    class="setup relative flex h-full flex-col items-center justify-center-safe overflow-y-auto px-3 sm:px-6"
  >
    {#if at >= 0 || pickingAI}
      <nav
        class="setup-progress bg-surface-window/80 fixed z-50 flex h-8 items-center gap-2 rounded-full px-1 backdrop-blur-md"
        aria-label="Getting started"
        in:fly={{ x: -8, duration: ms(240) }}
      >
        {#if !comparing && screen !== 'run'}
          <button
            type="button"
            class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small flex h-7.5 items-center gap-1 rounded-8 ps-1.5 pe-2.5 font-medium"
            aria-label={choosingAI ? 'Back to privacy choices' : 'Back'}
            onclickcapture={() => {
              if (choosingAI) mode = undefined;
              else back();
            }}
          >
            <Icon name="chevron-right" size={15} class="rotate-180 rtl:rotate-0" />
            Back
          </button>
        {/if}
        {#if comparing}
          <span class="text-content-secondary text-small ps-2.5" role="status">Choose a mode</span>
        {:else if choosingAI}
          <span class="step-label text-content-secondary text-small" role="status">
            {PRIVACY_MODES.find((item) => item.id === mode)?.title}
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
          aria-label={muted ? 'Unmute onboarding voice' : 'Mute onboarding voice'}
          title={muted ? 'Unmute onboarding voice' : 'Mute onboarding voice'}
          onclick={() => (muted = !muted)}
        >
          <Icon name={muted ? 'speaker-off' : 'speaker'} size={16} />
        </button>
      </nav>
    {/if}

    <div class="flex w-full shrink-0 flex-col items-center">
      {#if pickingAI || at >= 0}
        <ConnectWelcome
          {comparing}
          picking={choosingAI}
          working={screen === 'run' && !held}
          initialKey={agentKey}
          oncontinue={begin}
          notice={rebuilt ? REBUILT_LINE : undefined}
        />
        {#if comparing}
          <ExperienceGrid bind:preview oncontinue={choosePrivacy} />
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
        {#if import.meta.env.DEV}
          <!-- Development only: start over. A built app never shows this, and its route answers 404. -->
          <div class="fixed end-4 bottom-4 z-50 flex items-center gap-3">
            {#if resetNote}
              <span class="text-content-muted text-caption" aria-live="polite">{resetNote}</span>
            {/if}
            <Button
              size="sm"
              variant={confirmReset ? 'primary' : 'quiet'}
              busy={resetting}
              onclick={reset}
              class={confirmReset ? 'bg-status-danger-surface! text-status-danger-label!' : ''}
            >
              {confirmReset ? 'Click again to forget everything' : 'Reset (dev)'}
            </Button>
          </div>
        {/if}
      {:else if screen === 'ask'}
        <div class="w-full pt-6" in:fly={arrive}>
          <AskReads
            onsettings={settings}
            bind:detail={askDetail}
            onanswer={(yes) => {
              if (!yes) noteDay = false;
              answer = { yes };
              pending = null;
              void afterAsk();
            }}
          />
        </div>
      {:else if screen === 'folders'}
        <div class="w-full pt-6" in:fly={arrive}>
          <AskFolders onsettings={settings} bind:allowing ondone={() => (screen = 'ready')} />
        </div>
      {:else if screen === 'ready'}
        <div class="w-full pt-6" in:fly={arrive}>
          {#if error}
            <p class="text-status-danger-label text-body mb-4 text-center" role="alert">
              The run stopped: {error}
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
        <div class="w-full pt-6" in:fly={arrive}>
          {#if error}
            <p class="text-status-danger-label text-body mb-4 text-center" role="alert">
              The run stopped: {error}
            </p>
          {/if}
          {#if pending}
            <Access
              onsettings={settings}
              {firstRun}
              bind:noteDay
              onstart={(choice) => chooseAccess(choice, 'access')}
              bind:choice={pending}
              bind:guards
              bind:guardOn
            />
          {/if}
        </div>
      {:else if screen === 'connect' && pending?.agent && nameChoice}
        <div class="w-full pt-6" in:fly={arrive}>
          {#await nameChoice}
            <p role="status">Loading your sharing preferences…</p>
          {:then shareNames}
            <Connected
              saved={picks}
              onchange={(next) => (picks = next)}
              {shareNames}
              choice={{ ...pending, agent: pending.agent }}
              ai={AI_NAME[pending.agent.cli]}
              ondone={startConnected}
            />
          {:catch}
            <p role="alert">Uuli couldn’t read your sharing preferences.</p>
            <button class="underline" onclick={() => (nameChoice = api.shareNames())}>
              Try again
            </button>
          {/await}
        </div>
      {:else if screen === 'run' && interrupted && pending}
        {@const choice = pending}
        <div class="mx-auto flex max-w-[32rem] flex-col items-center gap-4 text-center">
          <h1 class="text-level-2 font-bold">Your scan was interrupted</h1>
          <p class="text-body text-content-secondary">
            Uuli saved your choices. Restart the scan to finish your reveal.
          </p>
          <Button size="lg" onclick={() => restartScan(choice)}>Restart scan</Button>
          <Button
            variant="quiet"
            onclick={() => {
              interrupted = false;
              screen = choice.agent ? 'connect' : pickedOn;
            }}
          >
            Review choices
          </Button>
        </div>
      {:else if screen === 'run'}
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
