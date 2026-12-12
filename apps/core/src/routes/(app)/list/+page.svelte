<script lang="ts">
  import { afterNavigate } from '$app/navigation';
  import { onMount, tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import { fade, slide } from 'svelte/transition';
  import AskCard from '#lib/keepers/AskCard.svelte';
  import Muted from '#lib/keepers/Muted.svelte';
  import UnsureCard from '#lib/keepers/UnsureCard.svelte';
  import CommitCard from '#lib/keepers/CommitCard.svelte';
  import { FullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import KeeperRow from '#lib/keepers/KeeperRow.svelte';
  import { dateWords, dayOf, dueFrom, dueStart, monthOf, monthWords } from '@uuli/contract';
  import type { ListPlaced } from '#lib/keepers/order-types.ts';
  import { listLede } from '#lib/keepers/home-lines.ts';
  import { addFromBox, itemSaves, saveItem } from '#lib/keepers/nudge.ts';
  import type { SameAs } from '#lib/keepers/remember.ts';
  import ReadFix from '#lib/keepers/ReadFix.svelte';
  import { waitingEmpty } from '#lib/keepers/reading.ts';
  import { kept, refreshKept } from '#lib/keepers/store.svelte.ts';
  import {
    answerAiChange,
    BUCKET_LABEL,
    DUE,
    dueInLine,
    isWaiting,
    type KeeperView
  } from '#lib/keepers/types.ts';
  import { listView, type Entry } from '#lib/keepers/views.ts';
  import { sayLearned } from '#lib/lessons/learned.ts';
  import { refreshReady } from '#lib/ready/ready.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { refreshWatch, watch } from '#lib/shell/watch.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Count from '#lib/ui/Count.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    FLIP,
    glideFrom,
    glideTo,
    ms,
    receive,
    send,
    settle,
    smoothHeight
  } from '#lib/ui/motion.ts';
  import Section from '#lib/ui/Section.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';

  /**
   * Your list: Waiting on you, You're on it (by due date), and Dates ahead, each from `listView` in
   * the order's sequence, never re-sorted, so Home and this page agree.
   *
   * A card that changes place glides there (`send`/`receive` keyed by id, `flip`), so every `each`
   * wraps its card, and You're on it and Dates ahead are one flat run of headings and cards so a
   * heading moves with its cards.
   */
  let closed = $state<KeeperView[]>([]);
  /** What the AI you connected changed over MCP this week, each with Undo. */
  let aiChanged = $state<KeeperView[]>([]);
  let adding = $state('');
  let showDone = $state(false);
  let showOlder = $state(false);
  let scroller = $state<HTMLElement | undefined>();
  let at = $state<'waiting' | 'on-it' | 'theirs' | 'dates'>('waiting');

  // Cards that are simply here when the screen opens do not play in; later ones are news.
  $effect(() => settle());

  /** One open item beside where the order placed it. */
  type Item = Entry<KeeperView, ListPlaced>;
  const view = $derived(
    listView(kept.ordered ?? { items: [], protected: null, partial: [] }, kept.open)
  );

  const disk = new FullDisk();
  /** What Waiting on you says when it is empty: "nothing is waiting" only while Uuli sees every read. */
  const empty = $derived(
    waitingEmpty(watch.view, (id) => platform.can(id), disk.granted, platform.words)
  );

  async function load() {
    void refreshWatch();
    void disk.check();
    void refreshReady();
    const [, b, c] = await Promise.all([
      refreshKept(),
      fetch('/api/keepers?status=done'),
      fetch('/api/keepers?status=ai')
    ]);
    if (b.ok) closed = ((await b.json()) as { keepers: KeeperView[] }).keepers;
    if (c.ok) aiChanged = ((await c.json()) as { keepers: KeeperView[] }).keepers;
  }

  onMount(() => {
    void load();
    if (location.hash && !location.hash.startsWith('#item='))
      setTimeout(() => jump(location.hash.slice(1), 'instant'), 250);
  });

  /** An item Command K opened (`/list#item=<id>`): brought into view and marked once loaded. */
  let wanted = $state<string | null>(null);
  afterNavigate(() => {
    const m = /^#item=(.+)$/.exec(location.hash);
    if (m) wanted = decodeURIComponent(m[1]);
  });
  $effect(() => {
    const id = wanted;
    if (!id || !kept.loaded) return;
    wanted = null;
    void tick().then(() => {
      const el = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`);
      if (!el) return;
      el.scrollIntoView({ behavior: ms(1) ? 'smooth' : 'auto', block: 'center' });
      el.dataset.found = '';
      setTimeout(() => delete el.dataset.found, 2_400);
    });
  });

  /** Brings one item into view where it lives on this page, and marks it for a moment. */
  function show(id: string) {
    const el = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: ms(1) ? 'smooth' : 'auto', block: 'center' });
    el.dataset.found = '';
    setTimeout(() => delete el.dataset.found, 2_400);
  }

  function jump(id: string, behavior: ScrollBehavior = 'smooth') {
    document.getElementById(id)?.scrollIntoView({ behavior, block: 'start' });
  }

  // Which section is under the jump links, so the right one is marked as you scroll.
  function spy() {
    if (!scroller) return;
    const top = scroller.getBoundingClientRect().top + 140;
    let now: typeof at = 'waiting';
    for (const id of ['waiting', 'on-it', 'theirs', 'dates'] as const) {
      const el = document.getElementById(id);
      if (el && el.getBoundingClientRect().top <= top) now = id;
    }
    at = now;
  }

  const waiting = $derived(view.sections.waiting);
  /** Waiting on them: the user did their part for now and waits on someone else. */
  const theirs = $derived(view.sections.theirs);
  const catchup = $derived(view.sections.catchup);
  const older = $derived(view.sections.older);
  /** What Uuli read as a job but is not sure is the user's: it waits here until they say. */
  const unsure = $derived(view.sections.unsure);
  /** The catch-up's asks not taken on: the only ones Clear the asks clears, as the server does. */
  const catchupAsks = $derived(catchup.filter((e) => isWaiting(e.k)).length);

  /** Where the page's own saves show: the list read again, and the toast. */
  const saves = { reload: () => load(), toast };

  async function clear(action: 'clear-catchup' | 'clear-older') {
    const n = action === 'clear-catchup' ? catchupAsks : older.length;
    await saveItem(itemSaves.clear(action, n), saves);
  }

  /**
   * A heading in one of the flat runs below, or one item under it. `elsewhere` marks an item that
   * lives in another section, shown in Dates ahead by its date.
   */
  type Row =
    | { key: string; head: string; count?: number; tone: 'danger' | 'accent' | 'plain' }
    | { key: string; e: Item; elsewhere?: true };
  /** You're on it as one run: a due group's heading, then its cards. */
  const onIt = $derived(
    view.onIt.flatMap((g): Row[] => [
      {
        key: `day:${g.group}`,
        head: BUCKET_LABEL[g.group],
        count: g.items.length,
        tone: g.group === 'overdue' ? 'danger' : g.group === 'today' ? 'accent' : 'plain'
      },
      ...g.items.map((e) => ({ key: e.k.id, e }))
    ])
  );
  const onItCount = $derived(view.sections['on-it'].length);
  const inGroup = (group: Item['p']['group']) =>
    view.onIt.find((g) => g.group === group)?.items.length ?? 0;
  const dueToday = $derived(inGroup('today'));
  const overdue = $derived(inGroup('overdue'));
  const dates = $derived(view.sections.dates);
  const checks = $derived(dates.filter((e) => e.k.ask_again));
  /**
   * Dates ahead is the same list, never a second copy: beside the plans, every other open item with
   * a date still ahead shows here by its date, as a line that goes to the item where it lives.
   */
  const datedElsewhere = $derived(
    [...waiting, ...view.sections['on-it'], ...theirs].filter(
      (e) => dueFrom(e.k.due, e.k.due_day) && e.p.group !== 'overdue'
    )
  );
  /** Where an item lives on this page, in the words of its section. */
  const stateOf = (e: Item) =>
    e.p.section === 'waiting'
      ? 'Waiting on you'
      : e.p.section === 'theirs'
        ? `Waiting on ${e.k.waiting_on || 'them'}`
        : "You're on it";
  const startOf = (e: Item) => {
    const due = dueFrom(e.k.due, e.k.due_day);
    return due ? dueStart(due).getTime() : Infinity;
  };
  /**
   * Each month's dates, the month first seen first: plans in the order's sequence, and the list's
   * other dated items placed among them by when they fall.
   */
  const months = $derived.by(() => {
    const out = new Map<string, { head: string; items: { e: Item; elsewhere: boolean }[] }>();
    const all = [
      ...dates.filter((x) => !x.k.ask_again).map((e) => ({ e, elsewhere: false })),
      ...datedElsewhere.map((e) => ({ e, elsewhere: true }))
    ];
    for (const x of all) {
      const due = dueFrom(x.e.k.due, x.e.k.due_day);
      const start = due ? dueStart(due) : null;
      const key = start ? monthOf(start) : 'none';
      const head = start ? monthWords(start) : 'No date yet';
      const month = out.get(key) ?? { head, items: [] };
      out.set(key, { head: month.head, items: [...month.items, x] });
    }
    for (const m of out.values())
      if (m.items.some((x) => x.elsewhere)) m.items.sort((a, b) => startOf(a.e) - startOf(b.e));
    return [...out];
  });
  /** Dates ahead as one run: what is worth checking, then each month. */
  const ahead = $derived<Row[]>([
    ...(checks.length
      ? [
          {
            key: 'month:check',
            head: 'Worth checking',
            count: checks.length,
            tone: 'accent' as const
          },
          ...checks.map((e) => ({ key: e.k.id, e }))
        ]
      : []),
    ...months.flatMap(([key, m]): Row[] => [
      { key: `month:${key}`, head: m.head, tone: 'plain' },
      ...m.items.map((x) =>
        x.elsewhere
          ? { key: `date:${x.e.k.id}`, e: x.e, elsewhere: true as const }
          : { key: x.e.k.id, e: x.e }
      )
    ])
  ]);
  /** How many items Dates ahead shows, its own plans and the list's other dated items. */
  const aheadCount = $derived(ahead.filter((r) => 'e' in r).length);
  const scams = $derived(view.sections.scam);
  // A plan whose day is over is no news; a one-off whose date passed shows, said as passed.
  const doneRecent = $derived(
    closed.filter((k) => k.status !== 'past' || k.kind !== 'plan').slice(0, 30)
  );

  const lede = $derived.by(() => {
    if (!kept.loaded) return ' ';
    // "Before Uuli started" counts too, so the header never says nothing waits above them.
    return listLede({
      waiting: waiting.length,
      catchup: catchup.length,
      onIt: onItCount,
      overdue,
      dueToday,
      dates: dates.length,
      unsure: unsure.length
    });
  });

  // The line stays in the box while Uuli answers, so a second Enter then must not send it again,
  // and the box says it is working: its AI may take a few seconds to read the line.
  let sending = $state(false);
  /** "Same as …? Join": the item just added may be one already on the list. */
  let same = $state<SameAs | null>(null);
  async function add() {
    const t = adding.trim();
    if (!t || sending) return;
    sending = true;
    same = null;
    adding = await addFromBox(t, saves, (s) => (same = s)).finally(() => (sending = false));
    if (!adding) jump('on-it');
  }
  async function join() {
    if (!same) return;
    const s = same;
    same = null;
    await saveItem(itemSaves.join(s), saves);
  }

  /** What the AI did, in a few words: "Closed as done", or `DUE` and the new day. */
  function aiDid(k: KeeperView): string {
    const c = k.ai_change;
    if (!c) return '';
    if (c.kind === 'close') return c.how === 'done' ? 'Closed as done' : 'Closed as not needed';
    if (!c.due) return 'Took the date off';
    return `${DUE} ${dateWords(dayOf(new Date(c.due)))}`;
  }

  async function aiAnswer(k: KeeperView, action: 'undo-ai' | 'keep-ai') {
    const run = () => answerAiChange(k.id, action);
    const done = action === 'undo-ai' ? await runUndo(run, toast) : await runSave(run, toast);
    await load();
    if (!done || action !== 'undo-ai') return;
    // An Undo teaches Uuli to check first next time; it says so, and that can be taken back too.
    if (done.value.learned) sayLearned(done.value.learned);
    else toast('Put back as it was.');
  }

  const JUMPS = $derived([
    { id: 'waiting' as const, label: 'Waiting on you', count: waiting.length },
    { id: 'on-it' as const, label: "You're on it", count: onItCount },
    { id: 'theirs' as const, label: 'Waiting on them', count: theirs.length },
    { id: 'dates' as const, label: 'Dates ahead', count: aheadCount },
    // Apart from what waits on the user: these wait on their word that they are theirs at all.
    ...(unsure.length ? [{ id: 'unsure' as const, label: 'To check', count: unsure.length }] : [])
  ]);
</script>

<svelte:window onfocus={disk.check} />

{#snippet head(e: { head: string; count?: number; tone: 'danger' | 'accent' | 'plain' })}
  <h3
    class="text-small flex items-center gap-2 pt-2 font-sans font-semibold {e.tone === 'danger'
      ? 'text-status-danger-label'
      : e.tone === 'accent'
        ? 'text-accent-label'
        : 'text-content-secondary'}"
  >
    {e.head}
    {#if e.count !== undefined}
      <Count value={e.count} class="text-content-muted font-normal" />
    {/if}
    <span class="bg-border-subtle h-px flex-1" aria-hidden="true"></span>
  </h3>
{/snippet}

<main class="h-full overflow-y-auto" bind:this={scroller} onscroll={spy}>
  <div class="settle-in mx-auto flex w-full max-w-[46rem] flex-col px-6 pt-11 pb-14 md:px-9">
    <header>
      <h1 class="text-title font-bold">Your list</h1>
      <p class="text-content-secondary text-body mt-1">{lede}</p>
    </header>

    <Muted tick={closed.length} />

    <!-- The jump links: stuck under the window's top edge once you scroll past the title. -->
    <nav
      class="bg-surface-page/90 sticky top-0 z-10 -mx-2 mt-4 flex flex-wrap items-center gap-1 px-2 pt-2 pb-2.5 backdrop-blur-md"
      aria-label="Parts of your list"
    >
      {#each JUMPS as j (j.id)}
        <a
          href="#{j.id}"
          class="text-small pressable relative isolate flex h-7.5 items-center gap-1.5 rounded-full px-3 font-medium {at ===
          j.id
            ? 'text-content-primary'
            : 'text-content-secondary hover:text-content-primary hover:bg-surface-card'}"
          aria-current={at === j.id ? 'location' : undefined}
          onclick={(e) => {
            e.preventDefault();
            jump(j.id);
          }}
        >
          {#if at === j.id}
            <span
              class="bg-surface-inset absolute inset-0 -z-10 rounded-full"
              in:glideTo={{ key: 'jump' }}
              out:glideFrom={{ key: 'jump' }}
              aria-hidden="true"
            ></span>
          {/if}
          {j.label}
          <Count
            value={j.count}
            class="text-caption {j.id === 'waiting' && j.count
              ? 'text-accent-label font-semibold'
              : 'text-content-muted'}"
          />
        </a>
      {/each}
    </nav>

    <div class="mt-4 flex flex-col gap-10">
      {#if aiChanged.length}
        <section
          out:slide={{ duration: ms(240) }}
          id="ai-changed"
          class="border-border-control flex flex-col gap-3 rounded-16 border p-4"
          aria-label="Your AI changed"
        >
          <div>
            <h2 class="text-heading font-semibold">
              Your AI changed
              <Count
                value={aiChanged.length}
                class="text-content-muted ms-1 font-sans font-normal"
              />
            </h2>
            <p class="text-content-muted text-small mt-0.5">
              The AI you connected changed these this week. Undo puts one back as it was.
            </p>
          </div>
          <div use:smoothHeight>
            <ul class="divide-border-subtle flex flex-col divide-y">
              {#each aiChanged as k (k.id)}
                <li
                  class="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5"
                  animate:flip={FLIP}
                  out:slide={{ duration: ms(200) }}
                >
                  <div class="min-w-0 flex-1 basis-60">
                    <div class="text-body font-medium">{k.title}</div>
                    <div class="text-content-secondary text-small mt-0.5">
                      {aiDid(k)}{k.ai_change?.note ? `. "${k.ai_change.note}"` : ''}
                    </div>
                  </div>
                  <div class="flex shrink-0 items-center gap-2">
                    <Button size="sm" variant="quiet" onclick={() => aiAnswer(k, 'keep-ai')}>
                      Looks right
                    </Button>
                    <Button size="sm" variant="secondary" onclick={() => aiAnswer(k, 'undo-ai')}>
                      Undo
                    </Button>
                  </div>
                </li>
              {/each}
            </ul>
          </div>
        </section>
      {/if}

      {#if catchup.length}
        <section
          out:slide={{ duration: ms(240) }}
          id="catch-up"
          class="border-border-control flex flex-col gap-3 rounded-16 border border-dashed p-4"
          aria-label="Before Uuli started"
        >
          <div class="flex flex-wrap items-start gap-3">
            <div class="min-w-0 flex-1 basis-64">
              <h2 class="text-heading font-semibold">
                Before Uuli started
                <Count
                  value={catchup.length}
                  class="text-content-muted ms-1 font-sans font-normal"
                />
              </h2>
              <p class="text-content-muted text-small mt-0.5">
                From the day before you switched Uuli on, and maybe still open. Keep what is; the
                rest clears itself in three days.
              </p>
            </div>
            {#if catchupAsks}
              <Button size="sm" variant="secondary" onclick={() => clear('clear-catchup')}>
                Clear the asks
              </Button>
            {/if}
          </div>
          <div use:smoothHeight>
            <div class="flex flex-col gap-3">
              {#each catchup as { k, p } (k.id)}
                <div
                  animate:flip={FLIP}
                  in:receive={{ key: k.id }}
                  out:send={{ key: k.id }}
                  data-item={k.id}
                >
                  {#if k.kind === 'plan'}
                    <KeeperRow {k} placed={p} onchange={load} />
                  {:else if isWaiting(k)}
                    <AskCard {k} placed={p} onchange={load} />
                  {:else}
                    <CommitCard {k} placed={p} onchange={load} />
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        </section>
      {/if}

      <Section
        id="waiting"
        title="Waiting on you"
        count={waiting.length}
        about="Asks and problem reports you haven't taken on. Say you'll do it here, even if you never answered in words."
      >
        <div use:smoothHeight>
          <div class="flex flex-col gap-3">
            {#each waiting as { k, p } (k.id)}
              <div
                animate:flip={FLIP}
                in:receive={{ key: k.id }}
                out:send={{ key: k.id }}
                data-item={k.id}
              >
                <AskCard {k} placed={p} onchange={load} />
              </div>
            {:else}
              {#if kept.loaded && empty}
                <div in:fade={{ duration: ms(240), delay: ms(160) }}>
                  <Empty icon={empty.seen ? 'check' : 'info'} title={empty.title}>
                    {empty.line}
                    {#if empty.gap}<ReadFix gap={empty.gap} />{/if}
                  </Empty>
                </div>
              {/if}
            {/each}
          </div>
        </div>
        {#if older.length}
          <div class="flex flex-wrap items-center gap-1">
            <button
              type="button"
              class="pressable text-content-secondary hover:text-content-primary hover:bg-surface-card text-small -ms-2 flex h-7.5 items-center gap-1.5 rounded-8 px-2 font-medium"
              aria-expanded={showOlder}
              onclick={() => (showOlder = !showOlder)}
            >
              <Icon
                name="chevron-right"
                size={14}
                class="ease-out-soft transition-[rotate] duration-(--motion-fast) {showOlder
                  ? 'rotate-90'
                  : 'rtl:rotate-180'}"
              />
              Older, probably handled
              <Count value={older.length} class="text-content-muted" />
            </button>
            <Button size="sm" variant="quiet" onclick={() => clear('clear-older')}>
              Clear these
            </Button>
          </div>
          {#if showOlder}
            <div class="flex flex-col gap-3" transition:slide={{ duration: ms(220) }}>
              {#each older as { k, p } (k.id)}
                <div
                  animate:flip={FLIP}
                  in:receive={{ key: k.id }}
                  out:send={{ key: k.id }}
                  data-item={k.id}
                >
                  <AskCard {k} placed={p} onchange={load} />
                </div>
              {/each}
            </div>
          {/if}
        {/if}
      </Section>

      {#if unsure.length}
        <Section
          id="unsure"
          title="Not sure these are yours"
          count={unsure.length}
          about="Uuli read these as jobs but could not tell they are yours to do. Each one stays here until you say."
        >
          <div use:smoothHeight>
            <div class="flex flex-col gap-3">
              {#each unsure as { k } (k.id)}
                <div
                  animate:flip={FLIP}
                  in:receive={{ key: k.id }}
                  out:send={{ key: k.id }}
                  data-item={k.id}
                >
                  <UnsureCard {k} onchange={load} />
                </div>
              {/each}
            </div>
          </div>
        </Section>
      {/if}

      <Section
        id="on-it"
        title="You're on it"
        count={onItCount}
        about="What you said yes to, offered, or took on, by when it's due."
      >
        <form
          class="field focus-within:border-accent-line flex h-10 items-center gap-2.5 ps-3 pe-1.5 focus-within:shadow-[0_0_0_3px_var(--color-accent-surface)]"
          onsubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Icon name="plus" size={16} class="text-content-muted" />
          <input
            bind:value={adding}
            placeholder="Add something you're on, or ask Uuli to remember it"
            aria-label="Add something to your list"
            readonly={sending}
            class="text-body placeholder:text-content-muted h-full min-w-0 flex-1 bg-transparent outline-none"
          />
          {#if adding.trim()}
            <button
              type="submit"
              disabled={sending}
              aria-busy={sending}
              class="bg-action-primary text-action-primary-label pressable pop-in text-small flex h-7 items-center gap-1.5 rounded-8 px-3 font-semibold"
            >
              {#if sending}
                <span class="flex gap-0.5" aria-hidden="true">
                  {#each [0, 1, 2] as d (d)}
                    <span
                      class="think-dot size-1 rounded-full bg-current"
                      style:animation-delay="{d * 160}ms"
                    ></span>
                  {/each}
                </span>
                Adding
              {:else}
                Add
              {/if}
            </button>
          {/if}
        </form>
        {#if sending}
          <p class="text-small text-content-muted ps-3" role="status">
            Reading it beside what is on your list…
          </p>
        {:else if same}
          <p class="text-small text-content-muted flex flex-wrap items-center gap-2 ps-3">
            <span class="min-w-0">Same as "{same.title}"?</span>
            <button
              type="button"
              class="text-accent-label pressable font-semibold"
              onclick={() => void join()}
            >
              Join
            </button>
            <button type="button" class="pressable font-semibold" onclick={() => (same = null)}>
              Keep both
            </button>
          </p>
        {/if}
        <div use:smoothHeight>
          <div class="flex flex-col gap-2">
            {#each onIt as r (r.key)}
              <div
                animate:flip={FLIP}
                in:receive={{ key: r.key }}
                out:send={{ key: r.key }}
                data-item={'e' in r ? r.e.k.id : undefined}
              >
                {#if 'e' in r}
                  <CommitCard k={r.e.k} placed={r.e.p} onchange={load} />
                {:else}
                  {@render head(r)}
                {/if}
              </div>
            {:else}
              {#if kept.loaded}
                <Empty title="Nothing yet.">
                  Take something on from "Waiting on you", or add it above.
                </Empty>
              {/if}
            {/each}
          </div>
        </div>
      </Section>

      <Section
        id="theirs"
        title="Waiting on them"
        count={theirs.length}
        about="You did your part for now and wait on someone else. Mine again puts one back with what you are on."
      >
        <div use:smoothHeight>
          <div class="flex flex-col gap-2">
            {#each theirs as { k, p } (k.id)}
              <div
                animate:flip={FLIP}
                in:receive={{ key: k.id }}
                out:send={{ key: k.id }}
                data-item={k.id}
              >
                <CommitCard {k} placed={p} onchange={load} />
              </div>
            {:else}
              {#if kept.loaded}
                <Empty title="Nothing waits on anyone else.">
                  When you are waiting on someone, press "Waiting on them" on the item, or tell
                  Uuli.
                </Empty>
              {/if}
            {/each}
          </div>
        </div>
      </Section>

      <Section
        id="dates"
        title="Dates ahead"
        count={aheadCount}
        about="Everything on your list with a date ahead, and plans people mentioned, checked against your calendar and kept true as they change."
      >
        <div use:smoothHeight>
          <div class="flex flex-col gap-2">
            {#each ahead as r (r.key)}
              <div
                animate:flip={FLIP}
                in:receive={{ key: r.key }}
                out:send={{ key: r.key }}
                data-item={'e' in r && !r.elsewhere ? r.e.k.id : undefined}
              >
                {#if 'e' in r && r.elsewhere}
                  {@const due = dueFrom(r.e.k.due, r.e.k.due_day)}
                  <!-- The same item as in its own section: a press goes to it there. -->
                  <button
                    type="button"
                    class="card pressable hover:bg-surface-card-hover flex w-full items-center gap-3 px-4 py-2.5 text-start"
                    onclick={() => show(r.e.k.id)}
                  >
                    <Icon name="calendar" size={15} class="text-content-muted shrink-0" />
                    <span class="min-w-0 flex-1">
                      <span class="text-body block font-semibold">
                        {r.e.k.title}
                      </span>
                      <span class="text-content-muted text-small block">
                        {due ? `${DUE} ${dueInLine(due)}` : ''} · {stateOf(r.e)}
                      </span>
                    </span>
                  </button>
                {:else if 'e' in r}
                  <KeeperRow k={r.e.k} placed={r.e.p} onchange={load} />
                {:else}
                  {@render head(r)}
                {/if}
              </div>
            {:else}
              {#if kept.loaded}
                <Empty icon="calendar" title="No dates ahead.">
                  When someone mentions a date in a message, Uuli keeps it here.
                </Empty>
              {/if}
            {/each}
          </div>
        </div>
      </Section>

      {#if scams.length}
        <Section
          title="Looked like a scam"
          count={scams.length}
          about="Don't tap the link. If it might be real, go to the company's own site yourself."
        >
          {#each scams as { k, p } (k.id)}
            <div
              animate:flip={FLIP}
              in:receive={{ key: k.id }}
              out:send={{ key: k.id }}
              data-item={k.id}
            >
              <KeeperRow {k} placed={p} onchange={load} />
            </div>
          {/each}
        </Section>
      {/if}

      {#if doneRecent.length}
        <section class="flex flex-col gap-3" aria-label="What's done">
          <button
            type="button"
            class="pressable text-content-secondary hover:text-content-primary hover:bg-surface-card text-small -ms-2 flex h-7.5 w-fit items-center gap-1.5 rounded-8 px-2 font-medium"
            aria-expanded={showDone}
            onclick={() => (showDone = !showDone)}
          >
            <Icon
              name="chevron-right"
              size={14}
              class="ease-out-soft transition-[rotate] duration-(--motion-fast) {showDone
                ? 'rotate-90'
                : 'rtl:rotate-180'}"
            />
            What's done
            <Count value={doneRecent.length} class="text-content-muted" />
          </button>
          {#if showDone}
            <div class="flex flex-col gap-3" transition:slide={{ duration: ms(220) }}>
              {#each doneRecent as k (k.id)}
                <div
                  animate:flip={FLIP}
                  in:receive={{ key: k.id }}
                  out:send={{ key: k.id }}
                  data-item={k.id}
                >
                  <CommitCard {k} onchange={load} />
                </div>
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      {#if watch.view?.started}
        <p class="text-content-muted text-caption">
          Uuli started noting {dateWords(watch.view.started)}. Earlier messages are in your memory,
          not your list.
        </p>
      {/if}
    </div>
  </div>
</main>

<style>
  /* The item Command K opened, marked for a moment. */
  :global([data-item][data-found]) {
    outline: 2px solid var(--color-accent-line);
    outline-offset: 4px;
    border-radius: var(--radius-12);
  }
</style>
