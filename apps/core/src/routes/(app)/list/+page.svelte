<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { afterNavigate, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount, tick } from 'svelte';
  import { dateWords, dayOf, dueWords, dueStart } from '@uuli/contract';
  import {
    board,
    deadline,
    checkIn,
    matching,
    filters,
    taskTabs,
    taskOverview,
    toDo,
    type TaskFilter,
    type TaskIndex,
    suggestion,
    tabs,
    tabKeys,
    type Row,
    type Tab
  } from '#lib/keepers/list-board.ts';
  import { kept, refreshKept } from '#lib/keepers/store.svelte.ts';
  import { listView } from '#lib/keepers/views.ts';
  import { DUE, answerAiChange, isWaiting, type KeeperView } from '#lib/keepers/types.ts';
  import { itemSaves, saveItem, type ItemSave } from '#lib/keepers/nudge.ts';
  import type { SameAs } from '#lib/keepers/remember.ts';
  import { waitingEmpty } from '#lib/keepers/reading.ts';
  import { FullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { refreshWatch, watch } from '#lib/shell/watch.svelte.ts';
  import { missingLink } from '#lib/ready/release-link.ts';
  import { undoSend, refreshReady, ready, readyFor, answered } from '#lib/ready/ready.svelte.ts';
  import { sayLearned } from '#lib/lessons/learned.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Tick from '#lib/ui/Tick.svelte';
  import DuePicker from '#lib/keepers/DuePicker.svelte';
  import AskCard from '#lib/keepers/AskCard.svelte';
  import KeeperRow from '#lib/keepers/KeeperRow.svelte';
  import UnsureCard from '#lib/keepers/UnsureCard.svelte';
  import CommitCard from '#lib/keepers/CommitCard.svelte';
  import TaskEditor from '#lib/keepers/TaskEditor.svelte';
  import Muted from '#lib/keepers/Muted.svelte';
  import ReadFix from '#lib/keepers/ReadFix.svelte';

  import { flip } from 'svelte/animate';
  import { fade } from 'svelte/transition';
  import { ms, FLIP } from '#lib/ui/motion.ts';
  import { get, send } from '#lib/api.ts';
  import TaskSpace from '#lib/keepers/TaskSpace.svelte';
  function draftFor(id: string) {
    const note = unfinished('note:' + id);
    const message = unfinished('message:' + id);
    const to = unfinished('recipient:' + id);
    const ask = unfinished('instructions:' + id);
    return {
      get note() {
        return note.text;
      },
      set note(value: string) {
        note.text = value;
      },
      get message() {
        return message.text;
      },
      set message(value: string) {
        message.text = value;
      },
      get to() {
        return to.text;
      },
      set to(value: string) {
        to.text = value;
      },
      get ask() {
        return ask.text;
      },
      set ask(value: string) {
        ask.text = value;
      }
    };
  }
  let flags = $state<TaskIndex>({});
  let filter = $state<TaskFilter>('All');
  let tab = $state<Tab>('mine');
  let query = $state('');
  let help = $state(false);
  let selected = $state('');
  let detailOpen = $state(false);
  let editor = $state<{ mode: 'add' | 'edit' | 'handoff'; item?: KeeperView } | null>(null);
  let same = $state<SameAs | null>(null);
  let closed = $state<KeeperView[]>([]);
  let aiChanged = $state<KeeperView[]>([]);
  let failed = $state(false);
  let loaded = $state(false);
  let search = $state<HTMLInputElement>();
  let addButton = $state<HTMLButtonElement>();
  let list = $state<HTMLElement>();
  let detail = $state<HTMLElement>();
  let narrow = $state(false);
  let pane = $state(44);
  let dragging = $state(false);
  let busy = $state(false);
  let dateFor = $state('');
  let now = $state(new Date());
  let wanted = $state('');
  const disk = new FullDisk();
  const gap = $derived(
    waitingEmpty(watch.view, (id) => platform.can(id), disk.granted, platform.words)
  );
  const view = $derived(
    listView(kept.ordered ?? { items: [], protected: null, partial: [] }, kept.open)
  );
  const rows = $derived(board(view, closed, now));
  const draft = (k: KeeperView) => {
    const r = readyFor(k.id);
    return r?.status === 'ready' && (r.shape !== 'reply' || !answered(k)) ? r : null;
  };
  const canHelp = (k: KeeperView) => !!hint(k);
  const overview = $derived(
    taskOverview(rows, { tab, filter, query, help, changes: aiChanged.length })
  );
  const total = $derived(overview.counts.mine);
  const firstTask = $derived(loaded && kept.loaded && !failed && overview.firstTask);
  const tools = $derived(!firstTask && (loaded || kept.open.length > 0));
  const visible = $derived(
    matching(
      query.trim() || tab !== 'mine' ? rows : { ...rows, mine: toDo(rows, flags, filter) },
      tab,
      query,
      help,
      canHelp
    )
  );
  const groups = $derived.by(() => {
    const map = new Map<string, Row[]>();
    for (const row of visible) {
      const group = map.get(row.group);
      if (group) group.push(row);
      else map.set(row.group, [row]);
    }
    return map;
  });
  const current = $derived(visible.find((r) => r.k.id === selected) ?? visible[0]);
  // Keep the detail pane on the same item when an earlier task arrives.
  $effect(() => {
    if (current && current.k.id !== selected) selected = current.k.id;
  });
  const recent = (k: KeeperView) => !!k.app && Date.parse(k.found) > now.getTime() - 5 * 60_000;
  const otherSends = $derived(
    ready.list.filter(
      (r) =>
        (r.status === 'sending' || r.status === 'going') &&
        !r.id.startsWith('task:') &&
        (r.item_id !== current?.k.id || editor || (narrow && !detailOpen))
    )
  );
  $effect(() => {
    if (!otherSends.length) return;
    const timer = setInterval(() => void refreshReady(), 1000);
    return () => clearInterval(timer);
  });
  const index = $derived(visible.indexOf(current));
  const dueCount = $derived(
    rows.mine.filter((r) => r.group === 'Today' || r.group === 'Overdue').length
  );
  const pendingDrafts = $derived(kept.open.flatMap((k) => draft(k) ?? []));
  const missing = $derived(pendingDrafts.filter((r) => missingLink(r.text)).length);
  const drafts = $derived(pendingDrafts.length - missing);
  const summary = $derived(
    [
      dueCount
        ? dueCount + ' due by today'
        : !total
          ? ''
          : total === 1
            ? '1 task'
            : total + ' tasks',
      rows.requests.length
        ? rows.requests.length + (rows.requests.length === 1 ? ' request' : ' requests')
        : '',
      missing ? missing + (missing === 1 ? ' draft needs a link' : ' drafts need links') : '',
      drafts ? drafts + (drafts === 1 ? ' draft ready' : ' drafts ready') : ''
    ]
      .filter(Boolean)
      .join(' · ')
  );
  const actions = { toast, reload: load, busy: (b: boolean) => (busy = b) };
  const empty: Record<Tab, string> = {
    mine: 'No tasks yet. Add a task or take one on from Requests.',
    requests: 'No requests here.',
    waiting: 'Nothing is waiting on someone else.',
    dates: 'No dates yet. Set a due date on a task to see it here.',
    history: 'Completed and dismissed items will appear here.'
  };
  const names: Record<Tab, string> = {
    mine: 'To Do',
    requests: 'Request',
    waiting: 'Waiting',
    dates: 'Plan',
    history: 'Archive'
  };
  const clearable = $derived(view.sections.catchup.filter((e) => isWaiting(e.k)).length);
  const legacy: Record<string, Tab> = {
    waiting: 'requests',
    'on-it': 'mine',
    theirs: 'waiting',
    dates: 'dates',
    unsure: 'requests',
    older: 'requests',
    catchup: 'requests',
    'ai-changed': 'history'
  };
  let epoch = 0;
  async function load() {
    const stamp = ++epoch;
    void refreshWatch();
    void disk.check();
    void refreshReady();
    try {
      const [, history, changes, index] = await Promise.all([
        refreshKept(),
        get<{ keepers: KeeperView[] }>('/api/keepers?status=done'),
        get<{ keepers: KeeperView[] }>('/api/keepers?status=ai'),
        get<TaskIndex>('/api/tasks')
      ]);
      if (stamp !== epoch) return;
      flags = index;
      closed = history.keepers;
      aiChanged = changes.keepers;
      failed = !kept.loaded;
    } catch {
      if (stamp === epoch) failed = true;
    } finally {
      if (stamp === epoch) {
        loaded = true;
        now = new Date();
      }
    }
  }
  onMount(() => {
    void load();
    const timer = setInterval(() => (now = new Date()), 60000);
    return () => clearInterval(timer);
  });
  afterNavigate(() => {
    if (page.url.searchParams.has('add')) {
      const url = new URL(page.url.href);
      url.searchParams.delete('add');
      replaceState(url, page.state);
      wanted = '';
      if (editor?.mode === 'add') return;
      switchTab('mine');
      edit('add');
      return;
    }
    const hash = location.hash.slice(1);
    if (hash.startsWith('item=')) wanted = new URLSearchParams(hash).get('item') ?? '';
    else if (legacy[hash]) {
      switchTab(legacy[hash]);
      if (hash === 'dates') filter = 'Scheduled';
    }
  });
  $effect(() => {
    if (!wanted || !loaded || !kept.loaded) return;
    const row = tabKeys.flatMap((t) => rows[t]).find((r) => r.k.id === wanted);
    wanted = '';
    if (row) {
      switchTab(row.home);
      pick(row);
    }
  });
  function switchTab(t: Tab) {
    tab = t === 'waiting' || t === 'dates' ? 'mine' : t;
    filter = t === 'waiting' ? 'Waiting' : 'All';
    query = '';
    help = false;
    selected = '';
    editor = null;
    detailOpen = false;
    list?.scrollTo(0, 0);
    detail?.scrollTo(0, 0);
  }
  function pick(row: Row) {
    selected = row.k.id;
    editor = null;
    detailOpen = true;
    void tick().then(() => {
      detail?.scrollTo(0, 0);
      list?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
    });
  }
  function edit(mode: 'add' | 'edit' | 'handoff') {
    editor = { mode, item: mode === 'add' ? undefined : current?.k };
    detailOpen = true;
    detail?.scrollTo(0, 0);
  }
  function closeEditor() {
    if (editor?.mode === 'add') {
      detailOpen = false;
      void tick().then(() => addButton?.focus());
    }
    editor = null;
  }
  function added(duplicate?: SameAs, id?: string) {
    const item = tabKeys.flatMap((t) => rows[t]).find((x) => x.k.id === (id ?? duplicate?.added));
    switchTab(item?.home ?? 'mine');
    same = duplicate ?? null;
    if (item) pick(item);
  }
  function move(i: number) {
    if (visible[i]) pick(visible[i]);
  }
  function key(e: KeyboardEvent) {
    if (
      e.target instanceof HTMLElement &&
      e.target.closest('input,textarea,[contenteditable=true],[role=dialog],select')
    )
      return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    if (e.key === '/' && search) {
      e.preventDefault();
      search.focus();
      search.select();
    }
    if (e.key === 'Escape') {
      if (editor) closeEditor();
      else if (detailOpen) detailOpen = false;
      else query = '';
    }
    if (list?.contains(e.target as Node) && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      move(index + (e.key === 'ArrowDown' ? 1 : -1));
      void tick().then(() =>
        list?.querySelector<HTMLButtonElement>('[aria-current="true"] button[data-pick]')?.focus()
      );
    }
  }
  async function save(change: ItemSave) {
    if (busy) return;
    const was = current?.k.id;
    const next = visible[index + 1] ?? visible[index - 1];
    const ok = await saveItem(change, actions);
    if (ok && was === selected && !visible.some((r) => r.k.id === was)) {
      selected = next?.k.id ?? '';
      detailOpen = false;
    }
  }
  function scheduled(row: Row) {
    const due = deadline(row.k);
    const check = checkIn(row.k);
    return check && (!due || dueStart(check) <= dueStart(due)) ? check : due;
  }
  async function changeWhen(k: KeeperView, iso: string | null) {
    if (!busy && (await saveItem(itemSaves.newDate(k.id, iso), actions))) dateFor = '';
  }
  function hint(k: KeeperView) {
    if (ready.working[k.id]) return 'Working…';
    const r = draft(k);
    return r
      ? missingLink(r.text)
        ? 'Needs a link'
        : 'Draft ready'
      : watch.view?.chatSetup
        ? null
        : suggestion(k);
  }
  function resize(e: PointerEvent) {
    const bounds = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
    pane = Math.min(58, Math.max(36, ((bounds.right - e.clientX) / bounds.width) * 100));
  }
  async function answer(k: KeeperView, action: 'undo-ai' | 'keep-ai') {
    const run = () => answerAiChange(k.id, action);
    const done = action === 'undo-ai' ? await runUndo(run, toast) : await runSave(run, toast);
    await load();
    if (done && action === 'undo-ai') {
      if (done.value.learned) sayLearned(done.value.learned);
      else toast('Put back as it was.');
    }
  }
</script>

<svelte:window onkeydown={key} onfocus={disk.check} />

{#snippet addTask()}
  <button
    type="button"
    bind:this={addButton}
    class="bg-accent-label text-content-inverted text-small pressable inline-flex h-10 items-center gap-2 rounded-10 px-4 font-semibold"
    onclick={() => edit('add')}
  >
    <Icon name="plus" size={16} />Add task
  </button>
{/snippet}

<main
  class="flex h-full min-h-0 flex-col"
  bind:clientWidth={null, (w) => (narrow = (w ?? 0) < 800)}
>
  <header class="border-border-subtle shrink-0 border-b px-6 pt-10 max-sm:px-3">
    <div class="flex flex-wrap items-center gap-3">
      <div class="me-auto">
        <h1 class="text-title text-[1.875rem] leading-tight font-bold">Tasks</h1>
        <p class="text-small text-content-secondary mt-1 empty:hidden" aria-live="polite">
          {kept.loaded || failed ? summary : 'Loading tasks…'}
        </p>
      </div>
      {#if tools}
        <label
          class="field text-small text-content-muted flex h-10 min-w-0 items-center gap-2 px-3 focus-within:border-accent-line focus-within:ring-2 focus-within:ring-accent-surface max-sm:order-last max-sm:w-full"
        >
          <Icon name="search" size={16} /><input
            type="search"
            aria-label="Search tasks"
            aria-keyshortcuts="/"
            placeholder="Search tasks"
            class="text-content-primary min-w-0 w-36 flex-1 bg-transparent outline-none"
            bind:this={search}
            bind:value={query}
            oninput={() => {
              selected = '';
              help = false;
              detailOpen = false;
              editor = null;
              list?.scrollTo(0, 0);
            }}
            onkeydown={(e) => {
              if (e.key === 'Escape') {
                query = '';
                search?.blur();
              }
              if (e.key === 'Enter' && current) pick(current);
            }}
          />
          <kbd class="border-border-control text-caption rounded-4 border px-1">/</kbd>
        </label>
        {#if editor?.mode !== 'add'}{@render addTask()}{/if}
      {/if}
    </div>
    <nav
      aria-label="Tasks"
      class="text-small mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 whitespace-nowrap max-sm:gap-x-3"
    >
      {#each taskTabs as key}
        {const count = $derived(overview.counts[key])}
        <button
          type="button"
          class="text-content-secondary hover:text-content-primary flex h-11 items-center gap-1.5 border-b-2 border-transparent font-medium aria-[current=page]:border-accent-label aria-[current=page]:text-content-primary aria-[current=page]:font-semibold"
          aria-current={!query.trim() && tab === key ? 'page' : undefined}
          onclick={() => switchTab(key)}
        >
          {tabs[key]}
          {#if count}
            <span
              class="text-caption rounded-6 px-1.5 tabular-nums {key === 'mine'
                ? 'bg-surface-inset text-content-secondary'
                : 'bg-accent-surface text-accent-label'}"
            >
              {count}
            </span>
          {/if}
        </button>
      {/each}
      {#if tab !== 'history' && (!watch.view?.chatSetup || help || ready.list.length)}
        <button
          type="button"
          class="text-status-busy hover:bg-surface-card-hover ms-auto flex h-8 items-center gap-1.5 rounded-8 px-2 font-medium aria-pressed:bg-surface-inset"
          aria-pressed={help}
          onclick={() => {
            help = !help;
            selected = '';
            detailOpen = false;
            editor = null;
            list?.scrollTo(0, 0);
          }}
        >
          <Icon name="sparkle" size={16} />Uuli can help{#if help}<Icon name="x" size={14} />{/if}
        </button>
      {/if}
    </nav>
  </header>
  {#each otherSends as r (r.id)}
    <div class="bg-accent-surface text-small flex items-center gap-3 px-6 py-2" role="status">
      Sending to {r.to_name ?? r.to_handle ?? 'your contact'} in Messages…
      {#if r.status === 'sending'}<Button
          size="sm"
          variant="secondary"
          onclick={() => void runUndo(() => undoSend(r.id), toast)}
        >
          Undo
        </Button>{/if}
    </div>
  {/each}

  {#if failed}<p role="alert" class="text-small px-6 py-2">
      Some items couldn’t load. <button type="button" onclick={load} class="text-accent-label">
        Try again
      </button>
    </p>{/if}
  {#if same}
    <p class="text-small flex flex-wrap gap-3 px-6 py-3">
      Same as “{same.title}”?
      <button
        type="button"
        class="text-accent-label font-semibold"
        onclick={() => {
          if (same) void save(itemSaves.join(same));
          same = null;
        }}
      >
        Join
      </button>
      <button type="button" onclick={() => (same = null)}>Keep both</button>
    </p>
  {/if}
  <div class="flex min-h-0 flex-1" style:--detail={pane + '%'}>
    <section
      class={[
        'min-w-0 flex-1 overflow-y-auto px-2.5 pb-8',
        { hidden: editor ? !current || narrow : narrow && detailOpen && !!current }
      ]}
      aria-label={query.trim() ? 'Search results' : tabs[tab]}
      bind:this={list}
    >
      {#if tools && tab === 'mine' && !query.trim()}
        <div class="flex flex-wrap gap-1 pt-3 ps-2" role="group" aria-label="Filter To Do">
          {#each filters as choice}
            <button
              type="button"
              class="pressable rounded-full px-3 py-1.5 text-caption font-medium text-content-secondary hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
              aria-pressed={choice === filter}
              onclick={() => {
                switchTab('mine');
                filter = choice;
              }}
            >
              {choice}
            </button>
          {/each}
        </div>
      {/if}
      {#if tab === 'requests' && !query.trim()}<Muted tick={closed.length} />{/if}
      {#if tab === 'history' && aiChanged.length && !query.trim()}
        <h2 class="text-small text-content-secondary px-3 pt-5 pb-2 font-semibold">
          Your AI changed this week
        </h2>
        {#each aiChanged as k (k.id)}
          {const c = $derived(k.ai_change)}
          <div class="card text-small mb-2 flex flex-wrap items-center gap-2 p-3">
            <div class="min-w-0 flex-1 basis-40">
              <strong>{k.title}</strong>
              <p class="text-content-secondary">
                {c?.kind === 'close'
                  ? c.how === 'done'
                    ? 'Closed as done'
                    : 'Closed as not needed'
                  : c?.due
                    ? DUE + ' ' + dateWords(dayOf(new Date(c.due)))
                    : 'Removed date'}
                {c?.note ?? ''}
              </p>
            </div>
            <Button size="sm" variant="secondary" onclick={() => answer(k, 'undo-ai')}>Undo</Button>
            <Button size="sm" variant="quiet" onclick={() => answer(k, 'keep-ai')}>Keep</Button>
          </div>
        {/each}
      {/if}
      {#each [...groups] as [group, items] (group)}
        <div class="flex items-center gap-2 px-3 pt-5 pb-1.5">
          <h2
            class="text-small font-semibold {group === 'Overdue'
              ? 'text-status-danger-label'
              : 'text-content-secondary'}"
          >
            {group}
          </h2>
          <span class="text-caption text-content-muted">{items.length}</span>
          {#if !help && !query.trim() && tab === 'requests'}
            {#if group === 'Before Uuli started' && clearable}
              <button
                type="button"
                class="text-caption text-content-secondary ms-auto"
                onclick={() => save(itemSaves.clear('clear-catchup', clearable))}
              >
                Clear the asks
              </button>
            {:else if group === 'Older requests'}
              <button
                type="button"
                class="text-caption text-content-secondary ms-auto"
                onclick={() => save(itemSaves.clear('clear-older', items.length))}
              >
                Clear older requests
              </button>
            {/if}
          {/if}
        </div>
        {#if group === 'Possible scams'}<p class="text-small text-content-secondary px-3 pb-2">
            Check with the company directly. Avoid links in the message.
          </p>{/if}
        {#each items as row (row.k.id)}
          {const k = $derived(row.k)}
          {const day = $derived(scheduled(row))}
          {const mine = $derived(row.home === 'mine')}
          {const label = $derived(hint(k))}
          {const person = $derived(
            row.home === 'waiting'
              ? 'Waiting on ' + (k.waiting_on || 'someone')
              : k.who || k.app || 'Added by you'
          )}
          <div
            animate:flip={FLIP}
            data-item={k.id}
            class={[
              'task flex min-w-0 items-center gap-2 rounded-12 border border-transparent ps-3 pe-2 hover:bg-surface-card-hover',
              { chosen: current?.k.id === k.id && !editor }
            ]}
            aria-current={current?.k.id === k.id && !editor ? 'true' : undefined}
          >
            {#if mine}<Tick
                checked={false}
                label={'Done: ' + k.title}
                onpick={() => save(itemSaves.done(k.id))}
              />
            {:else}<Icon
                name={row.home === 'history'
                  ? 'archive'
                  : row.home === 'dates'
                    ? 'calendar'
                    : row.home === 'waiting'
                      ? 'clock'
                      : row.p?.section === 'scam'
                        ? 'alert'
                        : 'message'}
                size={16}
                class="text-content-muted shrink-0"
              />{/if}
            <button
              type="button"
              data-pick
              class="flex min-w-0 flex-1 flex-col gap-1 py-3 text-start"
              onclick={() => pick(row)}
            >
              <span class="text-small block w-full truncate font-semibold" title={k.title}>
                {k.title}
              </span>
              <span
                class="text-caption text-content-secondary flex w-full min-w-0 items-center gap-1.5"
              >
                {#if row.home !== 'history' && recent(k)}<span
                    class="text-caption text-status-success-label shrink-0 font-medium"
                  >
                    Just added
                  </span>{/if}
                <span class="truncate">{person}</span>
                {#if mine && flags[k.id]?.started && group !== 'In progress'}<span
                    class="text-status-success-label"
                  >
                    · In progress
                  </span>{/if}
                {#if label && row.home !== 'history'}<span
                    class="flex shrink-0 items-center gap-1 {label === 'Needs a link'
                      ? 'text-status-caution-label'
                      : draft(k)
                        ? 'text-status-success-label'
                        : 'text-status-busy'}"
                  >
                    · <Icon name="sparkle" size={13} />{label}
                  </span>{/if}
              </span>
            </button>
            {#if day && row.home !== 'history'}
              {const line = $derived(dueWords(day, now))}
              {const tone = $derived(
                row.home === 'waiting'
                  ? 'text-content-secondary'
                  : row.p?.group === 'overdue'
                    ? 'text-status-danger-label'
                    : row.p?.group === 'today'
                      ? 'text-accent-label'
                      : 'text-content-secondary'
              )}
              {#if mine}
                <DuePicker
                  {busy}
                  bind:open={() => dateFor === k.id, (open) => (dateFor = open ? k.id : '')}
                  item={k}
                  newDate={{ due: day }}
                  onpick={(iso) => changeWhen(k, iso)}
                  triggerClass="text-caption hover:bg-surface-inset rounded-6 p-1 max-w-32 text-balance {tone}"
                >
                  {line}
                </DuePicker>
              {:else}<span class="text-caption max-w-32 text-balance {tone}">
                  {row.home === 'waiting' && day === checkIn(k) ? 'Check in ' : ''}{line}
                </span>{/if}
            {/if}
            <button
              type="button"
              aria-label={'Open ' + k.title}
              class="text-content-muted hover:text-content-primary py-3"
              onclick={() => pick(row)}
            >
              <Icon name="chevron-right" size={15} />
            </button>
          </div>
        {/each}
      {:else}
        {#if firstTask && !editor}
          <div class="flex flex-col items-center gap-3 px-4 pt-[min(14vh,7rem)] text-center">
            <span class="rounded-16 bg-accent-surface p-3.5 text-accent-label">
              <Icon name="list" size={26} />
            </span>
            <h2 class="text-heading font-semibold">What do you want to remember?</h2>
            <p class="text-body text-content-secondary mb-2">
              Add a task here or save a message from any chat.
            </p>
            {@render addTask()}
          </div>
        {:else if !failed}
          <div class="text-content-secondary text-small mx-auto max-w-sm px-4 py-12 text-center">
            {#if !loaded || !kept.loaded}Loading…
            {:else if query.trim()}No matching items.
            {:else if help}No items here need a draft or plan.
            {:else if tab === 'requests' && gap}
              <p class="font-semibold">{gap.title}</p>
              {gap.line}{#if gap.gap}<ReadFix gap={gap.gap} />{/if}
            {:else if tab === 'mine' && filter !== 'All'}No tasks match this filter.
            {:else}{empty[tab]}{/if}
            {#if loaded && kept.loaded && (query.trim() || help || filter !== 'All')}
              <button
                type="button"
                class="pressable mx-auto mt-2 block rounded-8 px-2 py-1.5 font-medium text-accent-label hover:bg-surface-card-hover"
                onclick={() => {
                  if (query.trim()) {
                    query = '';
                    search?.focus();
                  } else switchTab(tab);
                }}
              >
                {query.trim() ? 'Clear search' : 'Clear filters'}
              </button>
            {/if}
          </div>
        {/if}
      {/each}
    </section>
    {#if !narrow && current}
      <button
        type="button"
        class="divider relative z-10 w-px shrink-0 cursor-col-resize touch-none"
        aria-label="Resize details"
        onpointerdown={(e) => {
          dragging = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onpointermove={(e) => {
          if (dragging) resize(e);
        }}
        onlostpointercapture={() => (dragging = false)}
        ondblclick={() => (pane = 44)}
        onkeydown={(e) => {
          if (e.key === 'ArrowLeft') pane = Math.min(58, pane + 2);
          if (e.key === 'ArrowRight') pane = Math.max(36, pane - 2);
        }}
      ></button>
    {/if}
    <section
      aria-label="Item details"
      class={[
        `min-w-0 overflow-y-auto px-6 pt-5 pb-12 ${
          !current ? 'mx-auto max-w-lg flex-1' : narrow ? 'flex-1' : ''
        }`,
        { hidden: !editor && (!current || (narrow && !detailOpen)), detail: !!current }
      ]}
      bind:this={detail}
    >
      {#if editor}
        {#key editor}<TaskEditor {...editor} close={closeEditor} refresh={load} {added} />{/key}
      {:else if current}
        {const k = $derived(current.k)}
        {const section = $derived(current.p?.section)}
        {#key k.id}<div in:fade={{ duration: ms(150) }}>
            <div class="text-content-secondary mb-3 flex items-center gap-1">
              {#if narrow}<button
                  type="button"
                  class="text-small me-1 flex items-center"
                  onclick={() => (detailOpen = false)}
                >
                  <span class="rotate-180"><Icon name="chevron-right" size={16} /></span>Tasks
                </button>{/if}
              <span class="text-caption me-auto truncate font-bold tracking-widest uppercase">
                {current.home === 'history'
                  ? current.group
                  : section === 'unsure'
                    ? 'To check'
                    : section === 'scam'
                      ? 'Possible scam'
                      : names[current.home]}
              </span>
              {#if current.home !== 'history' && section !== 'scam' && section !== 'unsure'}
                <button
                  type="button"
                  aria-label="Edit task"
                  title="Edit task"
                  class="control"
                  onclick={() => edit('edit')}
                >
                  <Icon name="pencil" size={16} />
                </button>
              {/if}
              <button
                type="button"
                class="control"
                aria-label="Previous item"
                disabled={index <= 0}
                onclick={() => move(index - 1)}
              >
                <span class="rotate-180"><Icon name="chevron-right" size={16} /></span>
              </button>
              <button
                type="button"
                class="control"
                aria-label="Next item"
                disabled={index >= visible.length - 1}
                onclick={() => move(index + 1)}
              >
                <Icon name="chevron-right" size={16} />
              </button>
            </div>
            {#if current.home === 'history' || current.home === 'mine' || current.home === 'waiting'}
              <CommitCard
                {k}
                flags={flags[k.id]}
                update={async (patch) => {
                  const id = k.id;
                  try {
                    const saved = await send<TaskIndex[string]>('/api/tasks', 'POST', {
                      id,
                      ...patch
                    });
                    flags[id] = saved;
                    await tick();
                    list
                      ?.querySelector('[aria-current="true"]')
                      ?.scrollIntoView({ block: 'nearest' });
                  } catch {
                    toast('Couldn’t update this task. Try again.');
                  }
                }}
                placed={current.p}
                onchange={load}
                handoff={() => edit('handoff')}
              />
            {:else if section === 'unsure'}<UnsureCard {k} onchange={load} />
            {:else if current.home === 'dates' || section === 'scam'}<KeeperRow
                {k}
                placed={current.p}
                onchange={load}
              />
            {:else}<AskCard
                {k}
                placed={current.p}
                onchange={load}
                inList
                handoff={() => edit('handoff')}
              />{/if}
            {#if section !== 'scam' && section !== 'unsure'}
              <TaskSpace {k} draft={draftFor(k.id)} archived={current.home === 'history'} />
            {/if}
            {#if k.history.length}
              <details
                class="text-caption text-content-secondary border-border-subtle mt-5 border-t pt-3"
              >
                <summary class="cursor-pointer font-semibold">Activity</summary>
                {#each [...k.history].reverse() as h}<p class="mt-2">
                    {dateWords(dayOf(new Date(h.at)))} · {h.change}
                  </p>{/each}
              </details>
            {/if}
          </div>{/key}
      {/if}
    </section>
  </div>
</main>

<style>
  .detail {
    background: color-mix(in srgb, var(--color-surface-card) 55%, var(--color-surface-page));
    overflow-wrap: anywhere;
  }
  .detail:not(.flex-1) {
    inline-size: max(22rem, var(--detail));
  }
  .detail :global(article.card) {
    background: transparent;
    border: 0;
    padding: 0;
  }
  .task.chosen {
    background: var(--color-accent-surface);
    border-color: var(--color-accent-line);
    position: relative;
  }
  .task.chosen::before {
    content: '';
    position: absolute;
    inset-inline-start: 0;
    inset-block: 24%;
    inline-size: 3px;
    border-radius: var(--radius-6);
    background: var(--color-accent);
  }
  .divider {
    background: var(--color-border-subtle);
  }
  .divider::after {
    content: '';
    position: absolute;
    inset-block: 0;
    inset-inline: -4px;
  }
  .divider:hover,
  .divider:active {
    background: var(--color-accent-line);
  }
  .control {
    display: grid;
    place-items: center;
    inline-size: 2rem;
    block-size: 2rem;
    border-radius: var(--radius-8);
  }
  .control:hover {
    background: var(--color-surface-inset);
  }
  .control:disabled {
    opacity: 0.35;
  }
</style>
