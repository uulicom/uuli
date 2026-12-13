<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { AccessChoice, Reveal, RunEvent } from '@uuli/contract';
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import { api, followRun } from '#lib/api.ts';
  import { clearGreeted, isGreeted, markGreeted } from '#lib/greeted.ts';
  import Access from '#lib/flow/Access.svelte';
  import AskFolders from '#lib/flow/AskFolders.svelte';
  import ConnectWelcome from '#lib/flow/ConnectWelcome.svelte';
  import { loginKey, NO_AI } from '#lib/flow/agent-pick.ts';
  import AskReads from '#lib/flow/AskReads.svelte';
  import { folderAccess, needsAsking } from '#lib/flow/folder-access.ts';
  import Connected from '#lib/flow/Connected.svelte';
  import { AI_NAME } from '#lib/settings/words.ts';
  import ReadMyMac from '#lib/flow/ReadMyMac.svelte';
  import { PRIVACY_MODES, type PrivacyMode, type ReadsAnswer } from '#lib/flow/read-my-mac.ts';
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
  let nameChoice = $state<Promise<boolean>>();
  /** Back from AI permissions returns to the screen where the person chose access. */
  let pickedOn = $state<'ready' | 'access'>('ready');
  /** The answer about messages and the calendar; null on a run again, which keeps what was saved. */
  let answer = $state<ReadsAnswer>(null);
  let screen = $state<Screen>('landing');
  let onboarding = $state<HTMLElement>();
  $effect(() => {
    if (screen !== 'reveal') onboarding?.scrollTo(0, 0);
  });
  /** Whether a reveal exists is not known yet: nothing shows, so a returning user sees no flash. */
  let checked = $state(false);
  let events = $state<RunEvent[]>([]);
  /** The latest heartbeat: what is happening now and for how long. */
  let activity = $state<Extract<RunEvent, { type: 'activity' }> | null>(null);
  let reveal = $state<Reveal | null>(null);
  /** The reveal on screen came from a run just now, so it hands over to What matters. */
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
  let greeting: HTMLAudioElement | null = null;
  $effect(() => {
    if (screen !== 'landing') greeting?.pause();
  });
  function greet() {
    if (isGreeted()) return;
    const audio = new Audio('/api/greeting');
    greeting = audio;
    const start = () => audio.play().then(markGreeted);
    start().catch(() => {
      const once = () => {
        window.removeEventListener('pointerdown', once);
        window.removeEventListener('keydown', once);
        void start().catch(() => {});
      };
      window.addEventListener('pointerdown', once);
      window.addEventListener('keydown', once);
    });
  }

  /** Whether this visit is a first run, which asks about messages and the calendar, or a run again. */
  let mode = $state<PrivacyMode>();
  let preview = $state<PrivacyMode>();
  let firstRun = $state(false);
  /** This first run asks about Desktop, Documents and Downloads: macOS has not been asked yet. */
  let asksFolders = $state(false);
  let agentKey = $state<string>();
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
  function back() {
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
    greeting?.pause();
    preview = next;
    mode = next;
    if (next === 'private') begin(NO_AI);
  }

  function begin(key: string) {
    if (key === NO_AI) mode = 'private';
    agentKey = key;
    firstRun = true;
    answer = null;
    pending = null;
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
    screen = asksFolders ? 'folders' : 'ready';
  }

  function runAgain() {
    firstRun = false;
    agentKey = undefined;
    answer = null;
    pending = null;
    screen = 'ready';
  }
  /** How each step's words arrive: a short rise, after the screen changes. */
  const arrive = { y: 10, duration: ms(280), delay: ms(70) };

  onMount(() => settle(300));

  onMount(async () => {
    // A returning user opens on Home. `/?reveal` shows what Uuli knows, `/?again` runs again and
    // `/?landing` keeps the old start screen. In development the start screen always shows, so its
    // reset stays one click away.
    const asked = new URL(location.href).searchParams;
    try {
      const latest = await api.latestReveal();
      hasReveal = !!latest.reveal;
      rebuilt = latest.rebuilt;
      if (latest.reveal && asked.has('reveal')) {
        reveal = latest.reveal;
        fresh = false;
        screen = 'reveal';
      } else if (latest.reveal && asked.has('again')) runAgain();
      else if (latest.reveal && !asked.has('landing') && !import.meta.env.DEV) {
        await goto('/home', { replaceState: true });
        return;
      }
    } catch {
      hasReveal = false;
    }
    checked = true;
    if (!hasReveal) greet();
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

  async function start(choice: AccessChoice, sort: boolean | null = null, names?: boolean) {
    pending = choice;
    error = '';
    events = [];
    held = false;
    screen = 'run';
    // The first run's yes to messages and the calendar also starts noting the day, once the run is done.
    let id: string;
    try {
      if (names !== undefined) await api.setShareNames(names);
      if (sort !== null) await api.setWatch({ aiSort: sort });
      ({ id } = await api.startRun(choice, { noteDay: firstRun && answer?.yes === true }));
    } catch (e) {
      error = e instanceof Error ? e.message : 'Uuli could not start the run.';
      screen = pickedOn;
      return;
    }
    activity = null;
    followRun(id, (e) => {
      if (e.type === 'activity') {
        activity = e;
        return;
      }
      events = [...events, e];
      if (e.type === 'reveal') {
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
    const r = await fetch('/api/dev/reset', { method: 'POST' });
    const j = (await r.json().catch(() => ({ removed: 0 }))) as { removed?: number };
    resetting = false;
    confirmReset = false;
    // A refused reset forgot nothing, so the page keeps what it shows.
    if (!r.ok) {
      resetNote = 'Reset failed.';
      return;
    }
    mode = undefined;
    preview = undefined;
    hasReveal = false;
    // The reset forgets the core swap's mark too, so the next start is a first run's.
    rebuilt = null;
    reveal = null;
    agentKey = undefined;
    events = [];
    resetNote = `Forgot ${j.removed ?? 0} things. Fresh start.`;
    // A fresh start greets you again, as a first launch does.
    clearGreeted();
    greet();
  }

  async function showLast() {
    reveal = (await api.latestReveal()).reveal;
    fresh = false;
    if (reveal) screen = 'reveal';
  }
</script>

{#if screen === 'reveal' && reveal}
  <RevealScreen {reveal} first={fresh} />
{:else if checked}
  <main
    bind:this={onboarding}
    class="flex h-full flex-col items-center overflow-y-auto px-6 {screen === 'landing'
      ? 'justify-center-safe py-12'
      : 'pt-[clamp(5.5rem,15vh,8rem)] pb-6'}"
  >
    {#if at >= 0}
      <!-- Where you are in the first run, and the way back. The run itself cannot be stepped out of. -->
      <nav
        class="bg-surface-window/80 fixed start-3 top-11 z-50 flex h-9 items-center gap-2 rounded-full ps-1 pe-3.5 backdrop-blur-md"
        aria-label="Getting started"
        in:fly={{ x: -8, duration: ms(240) }}
      >
        {#if screen !== 'run'}
          <button
            type="button"
            class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small flex h-7.5 items-center gap-1 rounded-8 ps-1.5 pe-2.5 font-medium"
            onclickcapture={back}
          >
            <Icon name="chevron-right" size={15} class="rotate-180 rtl:rotate-0" />
            Back
          </button>
        {/if}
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
        <span class="text-content-muted text-caption" aria-hidden="true">{PATH_WORDS[screen]}</span>
      </nav>
    {/if}

    {#if pickingAI && !mode}
      <section
        class="mx-auto flex w-full max-w-[61rem] flex-col gap-5"
        aria-labelledby="privacy-title"
      >
        <div class="flex flex-col items-center gap-3 text-center">
          <UuliDraw width={98} />
          <h1 id="privacy-title" class="text-level-2 font-bold">How should Uuli work for you?</h1>
          <p class="text-body text-content-secondary max-w-[38rem]">
            <strong class="text-content-primary">
              Uuli stores your memory on this {w.computer} in every mode.
            </strong>
            If you connect an AI, its provider may keep what it receives.
          </p>
        </div>
        <fieldset class="min-w-0">
          <legend class="text-content-secondary text-body mb-3 w-full text-center">
            For example, imagine you ask <strong class="text-content-primary">
              “What did I promise for Friday?”
            </strong>
          </legend>
          <div class="grid gap-3 md:grid-cols-3">
            {#each PRIVACY_MODES as item (item.id)}
              <label
                class="card hover:bg-surface-card-hover grid cursor-pointer gap-3 rounded-16 p-4 md:row-span-4 md:grid-rows-subgrid {preview ===
                item.id
                  ? 'ring-accent ring-2'
                  : ''}"
              >
                <span>
                  <span class="flex items-center gap-2">
                    <Icon name={item.icon} size={18} />
                    <strong class="text-title flex-1">{item.title}</strong>
                    <input
                      type="radio"
                      name="privacy"
                      value={item.id}
                      aria-label={item.title}
                      checked={preview === item.id}
                      onchangecapture={() => (preview = item.id)}
                      class="accent-accent size-4"
                    />
                  </span>
                  <span
                    class="text-small mt-1.5 block font-medium {item.id === 'connected'
                      ? 'text-accent-label'
                      : 'text-content-secondary'}"
                  >
                    {item.benefit}
                  </span>
                </span>
                <span class="text-body text-content-secondary">{item.detail}</span>
                <span class="text-body bg-surface-inset rounded-12 p-3">{item.example}</span>
                <span class="text-small text-content-secondary flex items-start gap-2">
                  <Icon
                    name={item.id === 'private' ? 'lock' : 'arrow-right'}
                    size={15}
                    class="mt-0.5 shrink-0"
                  />
                  {item.shared}
                </span>
              </label>
            {/each}
          </div>
        </fieldset>
        <div class="flex flex-col items-center gap-2 text-center">
          <button
            type="button"
            class="pressable bg-action-primary text-action-primary-label hover:bg-action-primary-hover text-reading inline-flex h-11 items-center gap-2 rounded-12 px-6 font-semibold disabled:opacity-45"
            disabled={!preview}
            onclickcapture={() => {
              if (preview) choosePrivacy(preview);
            }}
          >
            {preview
              ? 'Continue with ' + PRIVACY_MODES.find((item) => item.id === preview)?.title
              : 'Choose a mode to continue'}
            <Icon name="arrow-right" size={16} />
          </button>
          <p class="text-content-muted text-small">
            Review access before scanning. File and calendar changes start off in every mode.
          </p>
        </div>
      </section>
    {:else if pickingAI || (at >= 0 && mode !== 'private')}
      {#if pickingAI}
        <div class="flex items-center gap-3">
          <button
            type="button"
            class="pressable text-small text-content-secondary hover:text-content-primary px-3 py-2"
            onclickcapture={() => (mode = undefined)}
          >
            Back to privacy choices
          </button>
          <span class="text-content-secondary text-small" role="status">
            {PRIVACY_MODES.find((item) => item.id === mode)?.title}
          </span>
        </div>
      {/if}
      <ConnectWelcome
        picking={pickingAI}
        working={screen === 'run' && !held}
        initialKey={agentKey}
        oncontinue={begin}
        notice={rebuilt ? REBUILT_LINE : undefined}
      />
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
            Half second brain, half assistant. Uuli gets to know you from your own {w.computer}, and
            keeps it there.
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
          onanswer={(yes) => {
            answer = { yes };
            pending = null;
            void afterAsk();
          }}
        />
      </div>
    {:else if screen === 'folders'}
      <div class="w-full pt-6" in:fly={arrive}>
        <AskFolders ondone={() => (screen = 'ready')} />
      </div>
    {:else if screen === 'ready'}
      <div class="w-full pt-6" in:fly={arrive}>
        {#if error}
          <p class="text-status-danger-label text-body mb-4 text-center" role="alert">
            The run stopped: {error}
          </p>
        {/if}
        <ReadMyMac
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
        <Access onstart={(choice) => chooseAccess(choice, 'access')} resume={pending} />
      </div>
    {:else if screen === 'connect' && pending?.agent && nameChoice}
      <div class="w-full pt-6" in:fly={arrive}>
        {#await nameChoice}
          <p role="status">Loading your sharing preferences…</p>
        {:then shareNames}
          <Connected
            {shareNames}
            choice={{ ...pending, agent: pending.agent }}
            ai={AI_NAME[pending.agent.cli]}
            ondone={start}
          />
        {:catch}
          <p role="alert">Uuli couldn’t read your sharing preferences.</p>
          <button class="underline" onclick={() => (nameChoice = api.shareNames())}>
            Try again
          </button>
        {/await}
      </div>
    {:else if screen === 'run'}
      <!-- The run takes the height that is left below the step indicator and keeps inside it. -->
      <div class="flex min-h-0 w-full flex-1 flex-col pt-[min(2rem,3vh)]" in:fly={arrive}>
        <div class="flex min-h-0 flex-1 justify-center">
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
      </div>
    {/if}
  </main>
{/if}

<Toasts />
