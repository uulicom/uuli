<script lang="ts">
  import ModelPicker from '#lib/chats/ModelPicker.svelte';
  import { palette } from '#lib/shell/palette.svelte.ts';
  import Attachments from '#lib/chats/Attachments.svelte';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { api } from '#lib/api.ts';
  import { onMount, tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import { fade, slide } from 'svelte/transition';
  import { homeTime } from '#lib/home-time.ts';
  import { homeClock, watchHomeClock } from '#lib/clock.svelte.ts';
  import { isPastDue, dueFrom, zonedClock } from '@uuli/contract';
  import { loadDue, loadQuestions, type Care, type DueCare } from '#lib/cares/cares.ts';
  import NudgeRow from '#lib/cares/NudgeRow.svelte';
  import ClashCard from '#lib/clashes/ClashCard.svelte';
  import Learn from '#lib/ideas/Learn.svelte';
  import { learning, watchLearning } from '#lib/ideas/learning.svelte.ts';
  import SamplePoll from '#lib/ideas/SamplePoll.svelte';
  import StartHere from '#lib/ideas/StartHere.svelte';
  import { homeDraft } from '#lib/chats/projects.svelte.ts';
  import { faster } from '#lib/chats/models.ts';
  import IdeaDeck from '#lib/ideas/IdeaDeck.svelte';
  import { clashKey, loadClashes, type ClashView } from '#lib/clashes/clashes.ts';
  import ScaleQuestion from '#lib/knowyou/ScaleQuestion.svelte';
  import { canReady, getReady, readyFor, refreshReady } from '#lib/ready/ready.svelte.ts';
  import ReadyFor from '#lib/ready/ReadyFor.svelte';
  import QuestionCard from '#lib/cares/QuestionCard.svelte';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import AskCard from '#lib/keepers/AskCard.svelte';
  import KeeperRow from '#lib/keepers/KeeperRow.svelte';
  import {
    filledButton,
    notingOf,
    openAt,
    pickAt,
    type HomePage,
    type OpenPicker,
    type PickerKind
  } from '#lib/keepers/filled.ts';
  import { lendHome } from '#lib/keepers/home-page.svelte.ts';
  import type { Placed } from '#lib/keepers/order-types.ts';
  import OrderRow from '#lib/keepers/OrderRow.svelte';
  import { homeRequests } from '#lib/permits/permits.svelte.ts';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import { starterFaces } from '#lib/chats/starter-faces.ts';
  import { kept, refreshKept, waitingCount } from '#lib/keepers/store.svelte.ts';
  import { isWaiting, type KeeperView } from '#lib/keepers/types.ts';
  import { homeView, NOW_LINE, sayBack, type Entry } from '#lib/keepers/views.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { refreshWatch, setWatch, watch } from '#lib/shell/watch.svelte.ts';
  import HomeVoice from '#lib/settings/HomeVoice.svelte';
  import Count from '#lib/ui/Count.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import ShowLine from '#lib/ui/ShowLine.svelte';
  import { FLIP, leave, ms, receive, send, settle, smoothHeight } from '#lib/ui/motion.ts';
  import { breatherLine, HOME_OFF } from '#lib/day/lines.ts';
  import { catchupLine, exampleAsks, type ExampleAsk } from '#lib/keepers/home-lines.ts';
  import { FullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import ReadFix from '#lib/keepers/ReadFix.svelte';
  import { answerLine, listReads, notReading, type ListReads } from '#lib/keepers/reading.ts';

  /**
   * Suggestions, shortcuts for other apps and reminders sit beside the day’s work.
   *
   * One button in view is filled, the sidebar's Breather included (`filledButton`), and which
   * picker is open is one state, so opening one closes any other.
   */
  const composer = unfinished('home');
  let firstName = $state('');
  /** What Uuli wants to check about what matters to you: up to three, asked one at a time. */
  let asks = $state<Care[]>([]);
  /** True once the questions were read, so the next kind is asked only when there are none. */
  let asksRead = $state(false);
  const loadAsks = async () => {
    asks = await loadQuestions();
    asksRead = true;
  };
  /** What matters that is due again by its rhythm: the first shows as a nudge. */
  let nudges = $state<DueCare[]>([]);
  const loadNudges = async () => {
    nudges = await loadDue();
  };

  /**
   * Two timed things that overlap today or in the coming week, as the truth layer holds them: a
   * pair the user said is Sorted, or a side they are not going to, is not among them.
   */
  let clashes = $state<ClashView[]>([]);
  const loadClash = async () => {
    clashes = await loadClashes();
  };

  // Cards that are simply here when the screen opens do not play in; later ones are news.
  $effect(() => settle());

  const disk = new FullDisk();

  /** Whether the reads that fill the list are on, or null until Home knows. */
  const reads = $derived.by<ListReads | null>(() => {
    const v = watch.view;
    if (!v) return null;
    return listReads({
      switches: { messages: v.messages, calendar: v.calendar },
      collecting: v.collecting,
      can: (id) => platform.can(id),
      diskGranted: disk.granted
    });
  });
  const gap = $derived(reads && notReading(reads, platform.words));

  function loadCards() {
    void disk.check();
    void loadAsks();
    void loadNudges();
    void loadClash();
    void refreshReady();
  }

  function load() {
    void refreshWatch();
    loadCards();
    return refreshKept();
  }

  let invitation = $state<Awaited<ReturnType<typeof api.latestReveal>>['home']>();
  async function dismissReveal(run: string) {
    try {
      await api.revealChoice(run, 'dismiss');
      invitation = undefined;
    } catch {
      toast('Uuli couldn’t dismiss the Reveal. Try again.');
    }
  }

  onMount(() => {
    // The shell reads the list on every navigation and starts the watcher poll on mount.
    // Recheck the watcher on return. Edits still refresh both through load().
    if (watch.view) void refreshWatch();
    loadCards();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function checkReveal() {
      try {
        const { reveal, home } = await api.latestReveal(!invitation);
        if (stopped) return;
        firstName = reveal?.name ?? '';
        if (home && !home.ready && home.run === invitation?.run)
          home.findings ??= invitation.findings;
        invitation = home;
      } catch {
        // Keep the invitation during a transient read failure.
      }
      if (!stopped && invitation && !invitation.ready) timer = setTimeout(checkReveal, 2500);
    }
    void checkReveal();
    // The Breather, Tell's box and a ready reply read the page's one filled button while it shows.
    const release = lendHome({ page: () => page, pick, draftFor: () => draftFor });
    return () => {
      stopped = true;
      clearTimeout(timer);
      release();
    };
  });

  onMount(watchHomeClock);
  let returning = $state<boolean>();
  let panel = $state<'make' | 'team' | 'work'>();
  let detail = $state<'learn' | 'briefing'>();
  const briefing = $derived(platform.sample || detail === 'briefing');
  let briefingStart = $state<HTMLElement>();
  async function toggleBriefing() {
    panel = undefined;
    detail = briefing ? undefined : 'briefing';
    if (detail === 'briefing') {
      await tick();
      briefingStart?.scrollIntoView({ block: 'nearest' });
    }
  }
  const firstVisit = $derived(!platform.sample && returning === false);
  const agents = starterFaces().slice(0, 3);
  const waiting = $derived(waitingCount());
  onMount(watchLearning);
  const showLearn = $derived(!platform.sample && learning.progress.visible);
  const now = $derived(new Date(homeClock.now));
  const { hello, today } = $derived(homeTime(now, homeClock.timeZone));

  type HomeEntry = Entry<KeeperView, Placed>;
  const scams = $derived(kept.open.filter((k) => k.kind === 'scam'));
  const placedOf = (id: string) => kept.ordered?.items.find((p) => p.id === id);

  /** Home's parts, as the order placed them: Now, the rest for today and later, Kept quiet. */
  const view = $derived(
    homeView(kept.ordered ?? { items: [], protected: null, partial: [] }, kept.open)
  );
  const nowList = $derived(view.now);
  /** "Before Uuli started": a new user's first list, so Home is never empty after the first read. */
  const catchupList = $derived(view.catchup);
  const quietList = $derived(view.quiet);
  const restList = $derived([...view.today, ...view.wait]);
  /** What "Show" opens: the rest, or what Uuli kept quiet. One at a time. */
  let showing = $state<'rest' | 'quiet' | null>(null);
  const toggle = (which: 'rest' | 'quiet') => (showing = showing === which ? null : which);
  const shown = $derived(
    showing === 'rest' ? restList : showing === 'quiet' ? quietList : ([] as HomeEntry[])
  );
  /** Enough of the rest to choose from; the whole of it is Your list's job. */
  const MOST = 6;
  /** Rows on Home, in Home's order: what an example ask and a typed reply look in. */
  const onPage = $derived([...nowList, ...catchupList, ...restList].map((e) => e.k));
  /** Rows drawn now, so a reply asked for from the box shows under its row, or under the box. */
  const drawn = $derived(
    new Set(
      briefing
        ? [...nowList, ...catchupList.slice(0, MOST), ...shown.slice(0, MOST)].map((e) => e.k.id)
        : []
    )
  );

  /** The one picker open on the page, by row and kind. Opening one closes any other. */
  let open = $state<OpenPicker | null>(null);
  const pick = (row: string, kind: PickerKind | null) => (open = pickAt(open, row, kind));
  /** A row's pickers as a binding: which one is open on that row. */
  const pickerOf = (row: string) => ({
    get: () => openAt(open, row),
    set: (kind: PickerKind | null) => pick(row, kind)
  });
  /** A card with one picker of `kind`, as a binding: whether it is open. */
  const boxOf = (row: string, kind: PickerKind) => ({
    get: () => openAt(open, row) === kind,
    set: (on: boolean) => pick(row, on ? kind : null)
  });

  const lead = $derived(briefing ? nowList[0]?.k : undefined);
  /** The item whose reply the box asked for, when its row is not on the page to show it. */
  let boxedId = $state<string | null>(null);
  const boxed = $derived(kept.open.find((k) => k.id === boxedId) ?? null);
  /**
   * The ready reply that holds the filled button: the lead's, else the first drawn on the page,
   * else the one asked for from the box. One at a time, so only its Send fills.
   */
  const draftFor = $derived(
    [lead, ...onPage.filter((k) => drawn.has(k.id)), boxed].find(
      (k) => k && readyFor(k.id)?.status === 'ready'
    )?.id ?? null
  );
  /** One of Uuli's ideas is on its card: its Start holds the filled button over a lead not overdue. */
  let ideaShowing = $state(false);
  const page = $derived<HomePage>({
    open,
    lead: !!lead && lead.kind !== 'plan',
    draft: draftFor !== null,
    noting: notingOf(watch.view),
    idea: ideaShowing && panel === 'make',
    overdue: !!lead && isPastDue(dueFrom(lead.due, lead.due_day), now, homeClock.timeZone)
  });
  const button = $derived(filledButton(page));

  /** A card that names who asked does not need them again at the head of its why line. */
  function whyFor(e: HomeEntry): string {
    const first = e.k.who?.trim().split(/\s+/)[0];
    const parts = e.p.why.split(' · ').filter(Boolean);
    return (first && parts[0] === first ? parts.slice(1) : parts).join(' · ');
  }

  /** The box: focused when Home opens, so the person can type at once. */
  let box = $state<HTMLTextAreaElement | undefined>();
  onMount(() => box?.focus({ preventScroll: true }));

  /**
   * Up to three asks under the box, from the person's own items; a reply only where none is got and
   * one fits.
   */
  const project = $derived(homeDraft.project);
  const examples = $derived(
    kept.loaded && !platform.sample && !project
      ? exampleAsks(onPage, (k) => canReady(k) && !readyFor(k.id))
      : []
  );
  /**
   * Writes a reply on an item, as the person asked: a reply, never the plan Get it ready may pick
   * by the job. Under the box when its row is not in view.
   */
  function replyOn(item: string) {
    boxedId = drawn.has(item) ? null : item;
    void getReady(item, true);
  }

  /**
   * What the box does: whatever was typed opens a chat, where the AI reads it (a reply asked for
   * there comes as a draft card). Make something opens only from its own buttons.
   */
  let homeChoice = $state<import('#lib/chats/models.ts').ChatChoice | null>(null);
  const needsReviewMode = $derived(project && faster(homeChoice?.mode));
  async function emptyChat() {
    if (starting || composer.files.length || composer.text) return;
    starting = true;
    try {
      if (await startChat('', undefined, 'home', homeChoice, project?.id))
        homeDraft.project = undefined;
    } finally {
      starting = false;
    }
  }
  const focus = () => box?.focus();
  function suggest(text: string) {
    if (!canSuggest) return;
    composer.text = text;
    focus();
  }
  let starting = $state(false);
  const canSuggest = $derived(
    !platform.sample && !project && !composer.text && !composer.files.length && !starting
  );
  async function go(example?: string) {
    const typed = (example ?? composer.text).trim();
    if ((!typed && !composer.files.length) || starting) return;
    starting = true;
    try {
      const started = await startChat(
        typed,
        undefined,
        example === undefined ? 'home' : undefined,
        homeChoice,
        project?.id
      );
      if (started) homeDraft.project = undefined;
    } finally {
      starting = false;
    }
  }

  function example(e: ExampleAsk) {
    if (e.item) replyOn(e.item);
    else void go(e.text);
  }

  const things = (n: number) => (n === 1 ? 'thing' : 'things');
</script>

<!-- A row of the order, with its pickers held by the page. Each card's tag stays on one line. -->
{#snippet row(e: HomeEntry, lead: boolean)}
  {@const at = pickerOf(e.k.id)}
  {@const filled = lead && button === 'lead'}
  <OrderRow k={e.k} placed={e.p} {lead} {filled} bind:open={at.get, at.set} onchange={load} />
{/snippet}

<!-- The one to do next when it is an ask: I'll do it opens its "When will you do it?" picker. -->
{#snippet ask(e: HomeEntry)}
  {@const why = whyFor(e)}
  {@const when = boxOf(e.k.id, 'when')}
  {@const filled = button === 'lead'}
  <AskCard k={e.k} {why} brief {filled} bind:committing={when.get, when.set} onchange={load} />
{/snippet}

<!-- A scam's "Still on?" Yes is never the page's filled button; its It moved box is a picker. -->
{#snippet scam(k: KeeperView)}
  {@const m = boxOf(k.id, 'moved')}
  {@const placed = placedOf(k.id)}
  <KeeperRow {k} {placed} filled={false} bind:moving={m.get, m.set} onchange={load} />
{/snippet}

<svelte:window onfocus={disk.check} />

{#snippet daily()}
  <button
    type="button"
    aria-expanded={briefing}
    class="pressable text-small text-content-secondary hover:text-accent-label flex items-center gap-1 py-2"
    onclick={toggleBriefing}
  >
    Daily briefing <Icon name="chevron-down" class={briefing ? 'rotate-180' : ''} size={14} />
  </button>
{/snippet}

<main class="home h-full overflow-y-auto">
  <div class="dashboard mx-auto flex w-full flex-col gap-5 px-5 pt-10 pb-8 md:px-9">
    <header class="in-turn">
      <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1
          class="font-display text-[clamp(1.5rem,4cqi,2rem)] font-bold tracking-tight wrap-anywhere"
        >
          {#if firstVisit}What would you like to do first?{:else}{hello}{firstName
              ? `, ${firstName}`
              : ''}.{/if}
        </h1>
        <div class="flex flex-wrap items-center gap-x-4">
          <p class="text-content-muted text-small flex items-center gap-2">
            <Icon name="calendar" size={15} />{today}
          </p>
          {#if returning}{@render daily()}{/if}
        </div>
      </div>
    </header>

    {#if invitation}
      {@const offer = invitation}
      <div
        class="bg-accent-surface text-accent-label flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl px-4 py-3"
        in:fade={{ duration: ms(180) }}
      >
        <Icon name="sparkle" size={21} />
        <div class="min-w-0 flex-1 basis-48" role="status">
          <p class="text-body text-content-primary font-semibold">
            {offer.ready ? 'Your Reveal is ready' : 'Preparing your Reveal…'}
          </p>
          {#if offer.ready}
            <p class="text-small text-content-secondary">See what Uuli discovered about you.</p>
          {:else if offer.findings?.length}
            <details class="text-small">
              <summary class="cursor-pointer font-medium">See what Uuli found so far</summary>
              <ul class="text-content-secondary ms-4 mt-2 list-disc space-y-1">
                {#each offer.findings as finding}<li>{finding}</li>{/each}
              </ul>
            </details>
          {:else}
            <p class="text-small text-content-secondary">
              You can keep working while Uuli finishes.
            </p>
          {/if}
        </div>
        {#if offer.ready}
          <a
            href="/?reveal"
            class="pressable text-small inline-flex items-center gap-1.5 py-1.5 font-semibold hover:underline"
          >
            Explore my Reveal <Icon name="arrow-right" size={15} />
          </a>
          <button
            type="button"
            aria-label="Dismiss Reveal"
            class="pressable hover:bg-surface-card-hover inline-flex size-8 items-center justify-center rounded-full"
            onclick={() => dismissReveal(offer.run)}
          >
            <Icon name="x" size={16} />
          </button>
        {/if}
      </div>
    {/if}

    {#if platform.sample}
      <button
        type="button"
        class="field pressable flex items-center gap-3 px-4 py-3 text-start text-body hover:bg-surface-card-hover"
        aria-haspopup="dialog"
        onclick={() => (palette.open = true)}
      >
        <Icon name="search" size={17} /> Search the garden club sample
        <kbd class="ms-auto text-small text-content-muted">{platform.shortcut.label('K')}</kbd>
      </button>
    {:else}
      <div class="flex flex-col gap-2">
        <form
          class="in-turn border-border-control bg-surface-card shadow-1 focus-within:border-accent-line flex flex-col gap-2 rounded-16 border pt-3 ps-4 pe-2 pb-2 transition-colors"
          style:--i="1"
          aria-label="Ask Uuli"
          onsubmit={(e) => {
            e.preventDefault();
            void go();
          }}
        >
          <div class="flex min-w-0 items-end gap-2">
            <Attachments {composer} {box} toolbar disabled={starting}>
              <div class="flex min-w-0 flex-1 items-start gap-2">
                <textarea
                  bind:this={box}
                  bind:value={composer.text}
                  rows="1"
                  disabled={starting}
                  onkeydown={(e) => {
                    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
                    e.preventDefault();
                    void go();
                  }}
                  placeholder={project
                    ? 'What would you like to do in ' + project.name + '?'
                    : 'Ask Uuli anything'}
                  aria-label="Start a chat with Uuli"
                  class="composer-scroll text-reading placeholder:text-content-muted min-h-14 max-h-40 min-w-0 flex-1 resize-none self-stretch bg-transparent py-1.5 pe-2 outline-none [field-sizing:content]"
                ></textarea>
                {#if project && !composer.text && !composer.files.length && !starting}
                  <button
                    type="button"
                    aria-keyshortcuts={platform.shortcut.aria('N')}
                    class="text-content-muted hover:text-content-primary text-small flex shrink-0 items-center gap-2 rounded-8 px-1 py-1"
                    onclick={() => void emptyChat()}
                  >
                    <span class="hidden sm:inline">New chat</span>
                    <kbd class="border-border-control rounded-6 border px-1.5 py-0.5 font-sans">
                      {platform.shortcut.label('N')}
                    </kbd>
                  </button>
                {/if}
              </div>
              {#snippet actions()}
                <button
                  type="submit"
                  class="text-action-primary-label bg-action-primary hover:bg-action-primary-hover disabled:bg-surface-inset disabled:text-content-muted pressable flex size-8 items-center justify-center rounded-10"
                  disabled={starting || (!composer.text.trim() && !composer.files.length)}
                  aria-label="Start the chat"
                  title="Start the chat"
                >
                  <Icon name="send" size={17} stroke={2} />
                </button>
              {/snippet}
            </Attachments>
          </div>
          <ModelPicker disabled={starting} bind:home={homeChoice} />
        </form>
        <div bind:this={homeRequests.slot} class="empty:hidden"></div>
        <StartHere
          bind:returning
          bind:open={
            () => panel,
            (value) => {
              panel = value;
              if (value) detail = undefined;
            }
          }
          busy={starting}
          text={composer.text}
          choice={homeChoice}
          attached={!!composer.files.length}
          empty={!composer.text && !composer.files.length}
          {focus}
          {suggest}
          bind:selected={homeDraft.project}
        >
          {#snippet ideas()}
            <div class="in-turn" style:--i="2">
              <IdeaDeck filled={button === 'idea'} bind:showing={ideaShowing}>
                {#snippet empty()}
                  {#if canSuggest && kept.loaded && !nowList.length && !scams.length && !clashes.length && !catchupList.length && !boxed}
                    <SamplePoll {suggest} />
                  {/if}
                {/snippet}
              </IdeaDeck>
            </div>
          {/snippet}
        </StartHere>
        {#if needsReviewMode}
          <p class="text-small text-content-secondary px-2">
            Start in Ask me so earlier approvals stay out of this project.
            <button
              type="button"
              class="pressable text-accent-label ms-1 font-medium"
              onclick={() => {
                if (homeChoice)
                  homeChoice = {
                    profile: homeChoice.profile,
                    override: homeChoice.override,
                    mode: 'ask'
                  };
                focus();
              }}
            >
              Switch to Ask me
            </button>
          </p>
        {/if}
      </div>
    {/if}
    {#if boxed}
      <div class="card flex flex-col gap-2 px-3 py-2.5">
        <p class="text-small font-medium">{boxed.title}</p>
        <ReadyFor k={boxed} />
      </div>
    {/if}

    {#if scams.length}
      <section class="flex flex-col gap-2" aria-label="Messages that look like scams">
        {#each scams.slice(0, 1) as k (k.id)}{@render scam(k)}{/each}
      </section>
    {/if}

    {#if clashes.length}
      <section class="flex flex-col gap-3" aria-label="Things that overlap">
        {#each clashes.slice(0, 2) as c (clashKey(c))}
          <div out:leave>
            <ClashCard {c} onchange={loadClash} />
          </div>
        {/each}
      </section>
    {/if}

    {#if !platform.sample}
      <nav aria-label="Your workspace" class="shortcuts grid gap-3">
        {#each [{ href: '/list', icon: 'list' as const, name: 'Tasks', hint: kept.loaded && waiting ? waiting + ' waiting on you' : returning ? 'Open' : 'View your list' }, { href: '/today', icon: 'day' as const, name: 'Your Day', hint: watch.view?.paused ? 'Paused' : watch.view?.daySource === 'none' ? 'No sources selected' : watch.view && !watch.view.on ? 'Day tracking is off' : 'View your timeline' }] as link}
          <a
            class="pressable flex items-center gap-3 rounded-12 border border-border-subtle bg-surface-card hover:bg-surface-card-hover px-4 py-3"
            href={link.href}
          >
            <Icon name={link.icon} class="text-content-secondary" size={19} />
            <span class="text-body font-medium">{link.name}</span>
            <span class="ms-auto text-small text-content-secondary">{link.hint}</span>
            <Icon name="chevron-right" class="text-content-muted" size={15} />
          </a>
        {/each}
      </nav>
      <div
        class="flex flex-wrap items-center gap-x-5 gap-y-2 text-small text-content-secondary empty:hidden {returning
          ? 'ps-1.5'
          : 'justify-center'}"
      >
        {#if returning && canSuggest && !panel}
          <button
            type="button"
            class="pressable hover:text-accent-label py-2"
            onclick={() => {
              detail = undefined;
              panel = 'make';
            }}
          >
            Explore ideas
          </button>
        {/if}
        {#if showLearn}
          <button
            type="button"
            aria-expanded={detail === 'learn'}
            class="pressable hover:text-accent-label flex items-center gap-2 py-1"
            onclick={() => {
              panel = undefined;
              detail = detail === 'learn' ? undefined : 'learn';
            }}
          >
            {#if firstVisit && !learning.progress.completed.includes('agents')}
              <span aria-hidden="true" class="flex -space-x-1.5">
                {#each agents as face}<span class="rounded-full ring-2 ring-surface-card">
                    <AgentFace agent={face} size={26} />
                  </span>{/each}
              </span> Meet your agents ·
            {/if}
            Learn Uuli
          </button>
        {/if}
        {#if !returning}{@render daily()}{/if}
      </div>
      {#if detail === 'learn' && showLearn}<Learn suggest={canSuggest ? suggest : undefined} />{/if}
    {/if}
    {#if briefing}
      <p
        bind:this={briefingStart}
        class="text-content-secondary text-body mt-1.5"
        aria-live="polite"
      >
        {#if platform.sample}
          Try searching for “garden” or adding a task. AI and day tracking are off in this sample.
        {:else if !kept.loaded || !watch.view}
          &nbsp;
        {:else if watch.view.daySource === 'none' && !watch.view.paused}
          No activity sources selected.
          <a
            href="/settings#choices"
            class="text-accent-label font-semibold underline-offset-2 hover:underline"
          >
            Choose sources
          </a>
          for day notes.
        {:else if !watch.view.on}
          {platform.os === 'linux' ? 'Uuli isn’t noting your day.' : HOME_OFF.before}
          <button
            type="button"
            class="text-accent-label font-semibold underline-offset-2 hover:underline"
            onclick={() => setWatch({ action: 'on' })}
          >
            {platform.os === 'linux' ? 'Start noting' : HOME_OFF.button}
          </button>
          {HOME_OFF.after}
        {:else if watch.view.paused}
          {breatherLine(watch.view.pausedUntil)}
        {:else if nowList.length}
          <span class="text-content-primary font-semibold">
            <Count value={nowList.length} />
            {NOW_LINE.needs(nowList.length)}.
          </span>
          {#if view.line.protected}
            {NOW_LINE.waits(sayBack(view.line.protected, now, homeClock.timeZone))}
          {:else if restList.length}
            The rest can wait.
          {/if}
        {:else if catchupList.length}
          {catchupLine(catchupList.length)}
        {:else}
          {answerLine(view.line, reads, platform.words, now, homeClock.timeZone)}
        {/if}
      </p>
      <div class="day grid items-start gap-6">
        <div class="primary flex min-w-0 flex-col gap-7">
          <div class="in-turn flex flex-col gap-7" style:--i="3">
            {#if nowList.length}
              <section class="flex flex-col gap-3" aria-label="Now">
                <h2 class="text-heading font-semibold">
                  Needs your attention <span class="text-small font-normal text-content-muted">
                    <Count value={nowList.length} />
                  </span>
                </h2>
                <div use:smoothHeight>
                  <div class="flex flex-col gap-3">
                    {#each nowList as e, i (e.k.id)}
                      <div
                        animate:flip={FLIP}
                        in:receive={{ key: e.k.id }}
                        out:send={{ key: e.k.id }}
                      >
                        {#if i === 0}
                          <!-- The one to do next, shown whole. -->
                          {#if isWaiting(e.k)}
                            {@render ask(e)}
                          {:else}
                            <div class="card p-2">{@render row(e, true)}</div>
                          {/if}
                        {:else}
                          {#if i === 1}
                            <h2 class="text-content-muted text-small px-2.5 pt-1 pb-1.5 font-sans">
                              Then
                            </h2>
                          {/if}
                          {@render row(e, false)}
                        {/if}
                      </div>
                    {/each}
                  </div>
                </div>
              </section>
            {:else if kept.loaded && reads && watch.view?.on && !watch.view.paused}
              <!-- "Clear" only when every read the user can turn on here is on; else what is off, and its fix. -->
              <p
                class="text-content-muted text-body flex items-center gap-2.5 px-1"
                in:fade={{ duration: ms(240), delay: ms(160) }}
              >
                {#if gap}
                  <Icon name="info" size={16} class="mt-1 shrink-0 self-start" />
                  <span>
                    {gap.text}
                    <ReadFix {gap} />
                  </span>
                {:else if !catchupList.length}
                  <Icon name="check" size={16} />
                  {view.line.protected
                    ? 'Enjoy it. Uuli keeps noting what comes in.'
                    : 'You are clear. New asks land here as they arrive.'}
                {/if}
              </p>
            {/if}

            {#if catchupList.length}
              <section class="flex flex-col gap-2" aria-label="Before Uuli started">
                <h2 class="text-content-muted text-small px-2.5 font-sans">
                  Before Uuli started
                  <Count value={catchupList.length} class="ms-1" />
                </h2>
                <div class="card flex flex-col p-1.5" use:smoothHeight>
                  {#each catchupList.slice(0, MOST) as e (e.k.id)}
                    <div
                      animate:flip={FLIP}
                      in:receive={{ key: e.k.id }}
                      out:send={{ key: e.k.id }}
                    >
                      {@render row(e, false)}
                    </div>
                  {/each}
                  <a
                    href="/list#catch-up"
                    class="text-content-secondary hover:text-content-primary text-small flex w-fit items-center gap-1 px-2.5 py-2 font-medium"
                  >
                    {catchupList.length > MOST
                      ? `All ${catchupList.length} in Tasks`
                      : 'Keep or clear them in Tasks'}
                    <Icon name="arrow-right" size={14} />
                  </a>
                </div>
              </section>
            {/if}

            <!-- A question from Uuli waits for a quiet moment: it shows only when Now is not full. -->
            {#if asks.length && view.askRoom}
              <div out:leave>
                <QuestionCard questions={asks.slice(0, 1)} calm onchange={loadAsks} />
              </div>
            {:else if asksRead && view.askRoom}
              <!-- With nothing to check about what matters, Uuli goes on getting to know the person:
             a few short questions a visit, each one tap or a skip. -->
              <ScaleQuestion most={3} intro="Help Uuli get to know you" />
            {/if}

            {#if restList.length || quietList.length}
              <section class="flex flex-col gap-2 px-1" aria-label="Everything else">
                <div class="flex flex-wrap items-center gap-x-6 gap-y-1.5">
                  {#if restList.length}
                    <ShowLine open={showing === 'rest'} onclick={() => toggle('rest')}>
                      {view.rest}
                    </ShowLine>
                  {/if}
                  {#if quietList.length}
                    <ShowLine open={showing === 'quiet'} onclick={() => toggle('quiet')}>
                      <Count value={quietList.length} /> kept quiet.
                    </ShowLine>
                  {/if}
                </div>
                {#if showing && shown.length}
                  <div class="-mx-1" transition:slide={{ duration: ms(200) }}>
                    <div class="card flex flex-col p-1.5">
                      {#if showing === 'quiet'}
                        <p class="text-content-muted text-small px-2.5 pt-1.5 pb-1">
                          Uuli is sure {quietList.length === 1 ? "this doesn't" : "these don't"} need
                          you.
                        </p>
                      {/if}
                      {#each shown.slice(0, MOST) as e (e.k.id)}
                        <div
                          animate:flip={FLIP}
                          in:receive={{ key: e.k.id }}
                          out:send={{ key: e.k.id }}
                        >
                          {@render row(e, false)}
                        </div>
                      {/each}
                      {#if shown.length > MOST}
                        <a
                          href="/list"
                          class="text-content-secondary hover:text-content-primary text-small flex w-fit items-center gap-1 px-2.5 py-2 font-medium"
                        >
                          All {shown.length}
                          {things(shown.length)} in Tasks <Icon name="arrow-right" size={14} />
                        </a>
                      {/if}
                    </div>
                  </div>
                {/if}
              </section>
            {/if}
          </div>
        </div>
        {#if examples.length || platform.os === 'darwin' || view.dates.length || nudges.length}
          <aside
            class="support in-turn grid min-w-0 gap-6"
            style:--i="2"
            aria-label="Suggestions and shortcuts"
          >
            {#if view.dates.length || nudges.length}
              <section class="grid min-w-0 gap-3" style:--i="3" aria-label="Today and reminders">
                {#if view.dates.length}
                  <a href="/list#dates" class="group grid gap-3">
                    <h2
                      class="text-body group-hover:text-accent-label flex items-center gap-2 font-semibold"
                    >
                      <Icon name="calendar" size={16} class="text-content-muted" />
                      Today
                      <Icon name="chevron-right" size={15} class="text-content-muted ms-auto" />
                    </h2>
                    {#each view.dates.slice(0, 2) as entry}
                      {@const due = dueFrom(entry.k.due, entry.k.due_day)}
                      <span
                        class="text-small text-content-secondary flex items-baseline justify-between gap-3 border-s-2 border-accent-line ps-3"
                      >
                        <span class="min-w-0 wrap-anywhere">{entry.k.title}</span>
                        {#if due && 'at' in due}<span
                            class="text-content-muted shrink-0 tabular-nums"
                          >
                            {zonedClock(new Date(due.at), homeClock.timeZone)}
                          </span>{/if}
                      </span>
                    {/each}
                    {#if view.dates.length > 2}<span class="text-accent-label text-small">
                        And {view.dates.length - 2} more
                      </span>{/if}
                  </a>
                {/if}

                <!-- What matters that is due again by the rhythm the person picked: one nudge, quiet. -->
                {#if nudges.length}
                  <div out:leave>
                    <NudgeRow c={nudges[0]} more={nudges.length - 1} onchange={loadNudges} />
                  </div>
                {/if}
              </section>
            {/if}
            {#if examples.length}
              <section class="suggestions min-w-0">
                <h2 class="text-body font-semibold">Try asking</h2>
                <ul aria-label="Things to ask">
                  {#each examples as e (e.text)}
                    <li>
                      <button
                        type="button"
                        class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable text-small flex w-full items-center justify-between gap-2 rounded-8 text-start"
                        onclick={() => example(e)}
                      >
                        {e.text}
                        <Icon name="arrow-right" size={15} class="text-content-muted shrink-0" />
                      </button>
                    </li>
                  {/each}
                </ul>
              </section>
            {/if}
            {#if platform.os === 'darwin'}<HomeVoice />{/if}
          </aside>
        {/if}
      </div>
    {/if}
  </div>
</main>

<style>
  .home {
    container-type: inline-size;
  }
  .dashboard {
    max-inline-size: 56.5rem;
    padding-block-start: clamp(2rem, 8vh, 6rem);
  }
  .shortcuts {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
  }
  .day {
    grid-template-columns: minmax(0, 1fr);
  }
  .primary > div:not(:has(> *)) {
    display: none;
  }
  .suggestions ul {
    margin-inline: -0.5rem;
    margin-block-start: 0.25rem;
  }
  .suggestions button {
    padding: 0.5rem;
  }
  @container (inline-size >= 46rem) {
    .day:has(.support) {
      grid-template-columns: minmax(0, 1.8fr) minmax(17rem, 1fr);
      column-gap: 1.75rem;
    }
  }
</style>
