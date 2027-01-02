<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { grid, dragChat, openInSlot } from '#lib/chats/multi.svelte.ts';
  import { agentsLink } from '#lib/chats/team.ts';
  import { watch } from './watch.svelte.ts';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import { chatSetupAction } from '#lib/no-ai.ts';
  const setup = $derived(chatSetupAction(watch.view?.chatSetup));
  import SearchButton from './SearchButton.svelte';
  import {
    arrange,
    layoutOf,
    orders,
    placeAt,
    type Layout,
    type Order
  } from '#lib/chats/chat-order.ts';
  import {
    archivedFamilies,
    familyIds,
    hasSeparateWorker,
    WORKER_MOVE
  } from '#lib/chats/chat-move.ts';
  import RunInbox from './RunInbox.svelte';
  import PullStack from './PullStack.svelte';
  import { pullSummary, pullTone, pullIcon } from '../chats/pull-summary.ts';
  import { pullLabels } from '../chats/pull-status.ts';
  import RunStack from './RunStack.svelte';
  import BuildLabel from './BuildLabel.svelte';
  import {
    folderItemCount,
    isListedSummary,
    runBadge,
    type SidebarRun
  } from '#lib/chats/sidebar-runs.ts';
  import {
    resourceChildren,
    runForChat,
    sidebar,
    runsByParent
  } from '#lib/chats/sidebar-runs.svelte.ts';
  import { terminalActivity, terminalSummary } from '#lib/chats/terminal-activity.svelte.ts';
  import { pulls, resources } from '#lib/chats/pulls.svelte.ts';
  import DeleteWork, { deletionWork } from '#lib/chats/DeleteWork.svelte';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { tick, untrack, type Snippet } from 'svelte';
  import { flip } from 'svelte/animate';
  import { checking, cleanup } from '#lib/chats/cleanup.svelte.ts';
  import { fade, slide } from 'svelte/transition';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    archiveChats,
    leaving,
    chatsWord,
    createFolder,
    deleteChats,
    deleteFolder,
    folders,
    moveChats,
    moveFolder,
    renameFolder,
    renameChat,
    setChatPrivate,
    unarchiveChats,
    type ChatFolder
  } from '#lib/chats/folders.svelte.ts';
  import { chats, startChat, updateReads, type ChatRow } from '#lib/chats/store.svelte.ts';
  import { groups, chatStatus, activityLabel, elapsed, type Group } from '#lib/chats/activity.ts';
  import { AI_NAME } from '#lib/chats/progress.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { hasChatActivity } from '#lib/chats/thread.ts';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import type { ChatChoice } from '#lib/chats/models.ts';
  import FolderPicker from './FolderPicker.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import FolderAccess from './FolderAccess.svelte';
  import NewChatMenu from './NewChatMenu.svelte';
  import { chatFaces, type SidebarFace } from './chat-agents.ts';
  import { folderTree } from '#lib/chats/folder-tree.ts';
  import FolderSettings from '#lib/chats/FolderSettings.svelte';
  import type { FolderDefaults } from '#lib/chats/models.ts';
  import { get } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Confirm from '#lib/ui/Confirm.svelte';
  import ProviderMark from '#lib/chats/ProviderMark.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { FLIP, land, ms } from '#lib/ui/motion.ts';
  import { palette } from './palette.svelte.ts';

  /**
   * Your chats in the sidebar.
   * Select chats reveals checkboxes and a box beside "Chats" to pick them all. With anything picked the
   * column stays and a bar says how many, with Archive, Move, Delete and Clear. Shift with a
   * click picks a run of rows; Escape clears. Folders sit above loose chats, each with a count;
   * the Archive sits at the end, closed, and the search field finds what is in it. Delete always
   * asks first and says exactly how many chats will go.
   */
  let { hereMark, faces }: { hereMark: Snippet; faces: ReadonlyMap<string, SidebarFace> } =
    $props();

  let now = $state(Date.now());
  const ticking = $derived(
    Object.keys(chats.thinking).length > 0 || sidebar.runs.some((r) => r.finished === undefined)
  );
  $effect(() => {
    if (!ticking) return;
    now = Date.now();
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  // What is picked. A folder is picked with the chats in it; unpick one of them and it stays behind.
  const picked = new SvelteSet<string>();
  const pickedFolders = new SvelteSet<string>();
  /** The row last clicked: Shift with a click picks from it to the row clicked. */
  let anchor = $state<string | null>(null);

  let query = $state('');
  let searching = $state(false);
  const q = $derived(query.trim().toLowerCase());
  const titleOf = (c: ChatRow) => c.sidebarTitle || c.title || 'New chat';

  /**
   * Chats found by what was said in them, not only their titles (`/api/chats/search`), each with
   * the line that matched. A private chat is found too: its title stays neutral, the line shows
   * because the user searched for it.
   */
  let saidIn = $state.raw(new Map<string, string | null>());
  $effect(() => {
    const words = q;
    if (words.length < 2) {
      saidIn = new Map();
      return;
    }
    const ctl = new AbortController();
    const wait = setTimeout(async () => {
      const r = await fetch(`/api/chats/search?q=${encodeURIComponent(words)}`, {
        signal: ctl.signal
      }).catch(() => null);
      if (!r?.ok || ctl.signal.aborted) return;
      const got = (await r.json().catch(() => null)) as {
        chats?: { id: string; snippet?: string }[];
      } | null;
      if (!ctl.signal.aborted)
        saidIn = new Map((got?.chats ?? []).map((c) => [c.id, c.snippet ?? null]));
    }, 200);
    return () => {
      clearTimeout(wait);
      ctl.abort();
    };
  });
  const match = (c: ChatRow) => !q || titleOf(c).toLowerCase().includes(q) || saidIn.has(c.id);

  // Reordering may move a whole folder, but resizing it must never scale its label.
  function reorderFolder(_node: Element, { from, to }: { from: DOMRect; to: DOMRect }) {
    const dy = from.top - to.top;
    return { ...FLIP, css: (_t: number, u: number) => `transform: translateY(${dy * u}px)` };
  }

  // Which folders are closed is a per-viewer convenience, kept in local storage when it is there.
  const CLOSED = 'uuli-chat-folders-closed';
  function stored(): string[] {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(CLOSED) ?? '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }
  const closed = new SvelteSet<string>(stored());
  let archiveOpen = $state(false);
  function fold(id: string) {
    if (closed.has(id)) closed.delete(id);
    else closed.add(id);
    try {
      localStorage.setItem(CLOSED, JSON.stringify([...closed]));
    } catch {
      // No storage: it lasts until the window closes.
    }
  }

  const known = $derived(new Set(folders.list.map((f) => f.id)));
  // A new row still has count 0 until the first answer finishes. Keep it
  // reachable while sending, between the reply and list refresh, and for drafts.
  function exiting(id: string) {
    return leaving.has(id) || (cleanup.review?.automatic && cleanup.review.ids.includes(id));
  }
  function depart(node: HTMLElement, id: string) {
    return fade(node, { duration: exiting(id) ? ms(150) : 0 });
  }

  const hiddenFamilies = $derived(archivedFamilies(chats.list));
  const current = $derived(
    chats.list.filter(
      (c) =>
        !c.archived_at &&
        !exiting(c.id) &&
        (q || !hiddenFamilies.has(c.id)) &&
        (hasChatActivity(chats, c) ||
          runsByParent(c.id).length ||
          runForChat(c.id) ||
          unfinished('chat:' + c.id).entry ||
          page.url.pathname === `/chats/${c.id}`)
    )
  );
  /** The chats a folder shows: the ones in it that are not archived. */
  const inside = (id: string) => current.filter((c) => c.folder_id === id);
  // Folder deletion also includes empty chats hidden from the sidebar.
  const affected = (id: string) => chats.list.filter((c) => c.folder_id === id && !c.archived_at);
  const summaries = $derived(
    new Map(
      current
        .filter((c) => !c.private && !c.archived_at)
        .map((c) => [
          c.id,
          pullSummary(c.id, resourceChildren(c.id)?.keys() ?? [], resources, pulls.rows)
        ])
    )
  );
  const statuses = $derived.by(() => {
    const approvals = new Set(permits.asks.map((a) => a.chat));
    const questions = new Set(permits.asks.filter((a) => a.questions).map((a) => a.chat));
    return new Map(
      current.map(({ id }) => [
        id,
        chatStatus(
          !!chats.thinking[id],
          questions.has(id) ? 'question' : approvals.has(id),
          !!chats.unread[id],
          chats.lines[id],
          chats.active[id]?.review,
          chats.active[id]?.blocked,
          summaries.get(id)?.failed
            ? 'failed'
            : (summaries.get(id)?.total ?? 0) > 1
              ? undefined
              : pulls.rows[id]?.state,
          runForChat(id)?.child === id ? runForChat(id) : undefined
        )
      ])
    );
  });
  const pendingWorkers = $derived(new Set(permits.asks.map((a) => a.chat)));
  const selectedRun = $derived(
    runForChat(grid.selected ?? page.params.id ?? '')?.id ?? page.url.searchParams.get('run')
  );
  let runsTab = $state(false);
  let access = $state<string>();
  const expanded = new SvelteSet<string>();
  function toggleStack(id: string) {
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
  }
  const activeFolder = $derived(
    page.url.pathname.startsWith('/folders/')
      ? page.params.id
      : page.url.pathname === '/agents'
        ? page.url.searchParams.get('folder')
        : page.url.pathname.startsWith('/chats/')
          ? chats.list.find((c) => c.id === (grid.selected ?? page.params.id))?.folder_id
          : undefined
  );

  const pendingFor = (run: SidebarRun) =>
    !!run.child && (pendingWorkers.has(run.child) || !!chats.active[run.child]?.review);
  function category(run: SidebarRun): Group {
    const badge = runBadge(run, pendingFor(run));
    if (
      badge.label === 'Needs input' ||
      badge.label === 'Ready' ||
      (run.child && statuses.get(run.child)?.group === 'Needs you')
    )
      return 'Needs you';
    return badge.label === 'Completed' || badge.label === 'Stopped' ? 'Finished' : 'Running';
  }
  // Use the privacy-filtered run index. A workflow appears once, even after several handoffs.
  const activity = $derived.by(() => {
    const result = new Map(groups.map((g) => [g, [] as { chat: ChatRow; run?: SidebarRun }[]]));
    for (const chat of ordered) {
      if (!visibleSet.has(chat.id)) continue;
      const runs = runsByParent(chat.id);
      for (const run of runs) result.get(category(run))?.push({ chat, run });
      const status = statuses.get(chat.id);
      if (
        status &&
        !runForChat(chat.id) &&
        !(
          status.group === 'Finished' &&
          (runs.some((r) => r.finished === undefined) ||
            (status.label === 'Completed' &&
              isListedSummary(runs, chats.lines[chat.id]?.at(-1)?.trail?.runs)))
        )
      )
        result.get(status.group)?.push({ chat });
    }
    return result;
  });
  function focusFolders(group: Group) {
    const paths = new Map(tree.map(({ f, path }) => [f.id, path]));
    const byFolder = new Map<string | null, { chat: ChatRow; run?: SidebarRun }[]>();
    for (const item of activity.get(group) ?? []) {
      const id = item.run?.folder ?? item.chat.folder_id;
      const key = id && paths.has(id) ? id : null;
      const rows = byFolder.get(key);
      if (rows) rows.push(item);
      else byFolder.set(key, [item]);
    }
    return Array.from(byFolder, ([id, rows]) => ({
      id,
      rows,
      path: id ? paths.get(id) : 'Outside folders'
    }));
  }
  const counts = $derived(
    groups
      .map((group) => ({ group, count: activity.get(group)?.length ?? 0 }))
      .filter((g) => g.count)
  );
  const running = $derived(activity.get('Running')?.length ?? 0);
  const needs = $derived(activity.get('Needs you')?.length ?? 0);
  function tab(runs: boolean) {
    runsTab = runs;
    searching = false;
    query = '';
    filter = undefined;
    access = undefined;
    list?.scrollTo({ top: 0 });
  }
  let filter = $state<Group>();
  $effect(() => {
    if (searching || (!selecting && !counts.some((g) => g.group === filter))) filter = undefined;
  });
  const prefKey = 'uuli-chat-layout-v1';
  function readLayout() {
    try {
      return layoutOf(localStorage.getItem(prefKey));
    } catch {
      return layoutOf(null);
    }
  }
  let layout = $state(readLayout());
  const ordered = $derived(
    arrange(chats.list, layout.order, layout.chats, titleOf, (c) => {
      const group = statuses.get(c.id)?.group;
      return group ? groups.indexOf(group) : groups.length;
    })
  );
  const folderOrder = $derived(arrange(folders.list, layout.order, layout.folders, (f) => f.name));
  function saveLayout(next: Layout) {
    layout = next;
    try {
      localStorage.setItem(prefKey, JSON.stringify(next));
    } catch {
      toast('Chat order will last until this window closes.');
    }
  }
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  function reorder(order: Order) {
    saveLayout({
      ...layout,
      order,
      ...(order === 'manual' && !layout.chats.length && !layout.folders.length
        ? { chats: ids(ordered), folders: ids(folderOrder) }
        : {})
    });
  }
  $effect(() => {
    if (layout.order !== 'manual') return;
    const chatIds = ids(ordered),
      folderIds = ids(folderOrder);
    if (
      (chatIds.length && JSON.stringify(chatIds) !== JSON.stringify(layout.chats)) ||
      (folderIds.length && JSON.stringify(folderIds) !== JSON.stringify(layout.folders))
    )
      saveLayout({
        ...layout,
        chats: chatIds.length ? chatIds : layout.chats,
        folders: folderIds.length ? folderIds : layout.folders
      });
  });
  type SortRow = { kind: 'chats' | 'folders'; id: string; parent?: string | null };
  let dragging = $state<SortRow>();
  function position(row: SortRow, target: string, after: boolean) {
    const all = { chats: ids(ordered), folders: ids(folderOrder) };
    saveLayout({
      ...layout,
      ...all,
      order: 'manual',
      [row.kind]: placeAt(all[row.kind], row.id, target, after)
    });
  }
  function canFile(row: SortRow) {
    const chat = chats.list.find((c) => c.id === row.id);
    return chat && !chat.context?.startsWith('handoff:');
  }
  function sequence(node: HTMLElement, row: SortRow) {
    function start(e: DragEvent) {
      if (grid.active && row.kind === 'chats') {
        const chat = chats.list.find((c) => c.id === row.id);
        dragChat(e, row.id, chat ? titleOf(chat) : 'New chat');
        if (canArrange) dragging = row;
        return;
      }
      if (!canArrange || !e.dataTransfer) {
        e.preventDefault();
        return;
      }
      dragging = row;
      e.dataTransfer.setData('text/plain', 'Uuli');
      e.dataTransfer.effectAllowed = 'move';
    }
    function leave(e?: DragEvent) {
      if (e?.relatedTarget instanceof Node && node.contains(e.relatedTarget)) return;
      delete node.dataset.insert;
    }
    function over(e: DragEvent) {
      const src = dragging;
      if (!src || !canArrange || src.id === row.id) return;
      const inside = src.kind === 'chats' && row.kind === 'folders' && src.parent !== row.id;
      if (inside && !canFile(src)) return;
      if (!inside && (src.kind !== row.kind || (src.parent ?? null) !== (row.parent ?? null)))
        return;
      e.preventDefault();
      const rect = node.getBoundingClientRect();
      node.dataset.insert = inside
        ? 'inside'
        : e.clientY < rect.top + rect.height / 2
          ? 'before'
          : 'after';
    }
    function drop(e: DragEvent) {
      const src = dragging;
      const at = node.dataset.insert;
      leave();
      if (!src || !at || !canArrange) return;
      e.preventDefault();
      dragging = undefined;
      if (at === 'inside') {
        const f = folders.list.find((f) => f.id === row.id);
        if (f && src.kind === 'chats' && canFile(src)) void review(f, [src.id]);
      } else if (src.kind === row.kind && (src.parent ?? null) === (row.parent ?? null))
        position(src, row.id, at === 'after');
    }
    function end() {
      dragging = undefined;
      leave();
    }
    node.addEventListener('dragstart', start);
    node.addEventListener('dragover', over);
    node.addEventListener('dragleave', leave);
    node.addEventListener('drop', drop);
    node.addEventListener('dragend', end);
    return {
      update(next: SortRow) {
        row = next;
      },
      destroy() {
        node.removeEventListener('dragstart', start);
        node.removeEventListener('dragover', over);
        node.removeEventListener('dragleave', leave);
        node.removeEventListener('drop', drop);
        node.removeEventListener('dragend', end);
      }
    };
  }
  function steps(row: SortRow): Item[] {
    if (layout.order !== 'manual' || !canArrange) return [];
    const siblings =
      row.kind === 'chats'
        ? ordered.filter((c) => !c.archived_at && (c.folder_id ?? null) === (row.parent ?? null))
        : folderOrder.filter((f) => f.parent_id === row.parent);
    const i = siblings.findIndex((r) => r.id === row.id);
    if (i < 0) return [];
    const options: Item[] = [];
    if (i > 0)
      options.push({ label: 'Move up', run: () => position(row, siblings[i - 1].id, false) });
    if (i + 1 < siblings.length)
      options.push({ label: 'Move down', run: () => position(row, siblings[i + 1].id, true) });
    return options;
  }
  const workers = $derived(
    new Map(current.filter((c) => c.context?.startsWith('handoff:')).map((c) => [c.id, c]))
  );
  const visibleSet = $derived(new Set(ids(current)));
  // Bulk actions operate on actual chat IDs. A queued run without a worker cannot be selected.
  const filteredIds = $derived.by(() => {
    if (!filter) return;
    return new Set(
      activity
        .get(filter)
        ?.flatMap(({ chat, run }) => (run ? (run.child ? [run.child] : []) : [chat.id]))
    );
  });
  const shown = $derived(
    ordered.filter(
      (c) =>
        !c.archived_at && visibleSet.has(c.id) && (filteredIds ? filteredIds.has(c.id) : match(c))
    )
  );
  const loose = $derived(shown.filter((c) => filter || !c.folder_id || !known.has(c.folder_id)));
  const archived = $derived(chats.list.filter((c) => c.archived_at && !leaving.has(c.id)));
  const archivedShown = $derived(filter ? [] : archived.filter(match));
  const tree = $derived(folderTree(folderOrder));
  function revealFolder(id: string) {
    const entry = tree.find((x) => x.f.id === id);
    for (const key of [...(entry?.ancestors ?? []), id]) if (closed.has(key)) fold(key);
  }
  $effect(() => {
    const folder = palette.folder;
    if (!folder || !known.has(folder)) return;
    untrack(() => {
      searching = false;
      query = '';
      filter = undefined;
      runsTab = false;
      revealFolder(folder);
      void tick().then(() => {
        if (palette.folder !== folder) return;
        const target = document.querySelector<HTMLElement>(
          `[data-jump-folder="${CSS.escape(folder)}"]`
        );
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'center' });
        palette.folder = undefined;
      });
    });
  });
  // Searches open the path to each match without changing saved collapse state.
  const filed = $derived.by(() => {
    if (filter) return [];
    const rowsByFolder = new Map<string, ChatRow[]>();
    for (const c of shown)
      if (c.folder_id) {
        const rows = rowsByFolder.get(c.folder_id) ?? [];
        rows.push(c);
        rowsByFolder.set(c.folder_id, rows);
      }
    const matches = new Set(rowsByFolder.keys());
    if (q)
      for (const { f, ancestors } of tree)
        if (matches.has(f.id)) for (const id of ancestors) matches.add(id);
    return tree
      .filter(({ f }) => !q || matches.has(f.id))
      .map((entry) => ({ ...entry, rows: rowsByFolder.get(entry.f.id) ?? [] }));
  });
  // Keep each branch together so it can slide shut under its stationary header.
  const branches = $derived.by(() => {
    const groups = new Map<string | null, typeof filed>();
    for (const entry of filed) {
      const parent = entry.ancestors.at(-1) ?? null;
      const group = groups.get(parent);
      if (group) group.push(entry);
      else groups.set(parent, [entry]);
    }
    return groups;
  });
  const isOpen = (id: string) => !!q || !closed.has(id);
  const showArchive = $derived(!!q || archiveOpen);
  // What was picked and is gone (deleted here or elsewhere) is not picked any more.
  $effect(() => {
    const ids = new Set(chats.list.map((c) => c.id));
    for (const id of [...picked]) if (!ids.has(id)) picked.delete(id);
    for (const id of [...pickedFolders]) if (!known.has(id)) pickedFolders.delete(id);
  });

  const chosen = $derived(chats.list.filter((c) => picked.has(c.id)));
  const separateWorker = $derived(hasSeparateWorker(chosen));
  const chosenFolders = $derived(folders.list.filter((f) => pickedFolders.has(f.id)));
  let choosing = $state(false);
  const selecting = $derived(choosing || chosen.length > 0 || chosenFolders.length > 0);
  const allArchived = $derived(chosen.length > 0 && chosen.every((c) => c.archived_at));
  const allPicked = (rows: ChatRow[]) => rows.length > 0 && rows.every((c) => picked.has(c.id));
  const allOn = $derived(allPicked(shown));
  const foldersWord = (n: number) => `${n} ${n === 1 ? 'folder' : 'folders'}`;
  const said = $derived(
    [
      ...(chosen.length || !chosenFolders.length ? [chatsWord(chosen.length)] : []),
      ...(chosenFolders.length ? [foldersWord(chosenFolders.length)] : [])
    ].join(', ') + ' selected'
  );

  function toggle(id: string, e: MouseEvent & { currentTarget: HTMLInputElement }) {
    // Workers are rendered underneath their parent, not in activity order.
    const order =
      e.shiftKey && list
        ? Array.from(list.querySelectorAll<HTMLInputElement>('input[data-chat-pick]'))
            .filter((box) => box.getClientRects().length)
            .map((box) => box.value)
        : [];
    const a = anchor ? order.indexOf(anchor) : -1;
    const b = order.indexOf(id);
    const range = a >= 0 && b >= 0 && a !== b;
    const roots = range ? order.slice(Math.min(a, b), Math.max(a, b) + 1) : [id];
    const remove = !range && picked.has(id);
    for (const member of familyIds(showArchive ? [...shown, ...archivedShown] : shown, roots)) {
      if (remove) picked.delete(member);
      else picked.add(member);
    }
    anchor = id;
    // The box shows what is picked, whatever the click alone would have made it.
    e.currentTarget.checked = picked.has(id);
  }
  function toggleFolder(f: ChatFolder) {
    const rows = inside(f.id);
    if (pickedFolders.has(f.id)) {
      pickedFolders.delete(f.id);
      for (const c of rows) picked.delete(c.id);
    } else {
      pickedFolders.add(f.id);
      for (const c of rows) picked.add(c.id);
    }
  }
  function toggleAll(rows: ChatRow[]) {
    const all = allPicked(rows);
    for (const c of rows) {
      if (all) picked.delete(c.id);
      else picked.add(c.id);
    }
  }
  function clear() {
    choosing = false;
    picked.clear();
    pickedFolders.clear();
    anchor = null;
  }

  // Naming a folder where it will sit: a new one at the top of the folders, or one being renamed.
  let naming = $state<{
    id: string;
    text: string;
    chat?: boolean;
    then?: (folder: ChatFolder) => void;
    parent?: string;
  } | null>(null);
  const canArrange = $derived(!searching && !runsTab && !selecting && !naming);
  let list = $state<HTMLElement | undefined>();
  function newFolder(parent?: string, then?: (folder: ChatFolder) => void) {
    if (parent) {
      searching = false;
      query = '';
      filter = undefined;
      runsTab = false;
      revealFolder(parent);
    } else list?.scrollTo({ top: 0 });
    naming = { id: 'new', text: '', then, parent };
  }
  async function named() {
    const n = naming;
    if (!n) return;
    naming = null;
    const name = n.text.replace(/\s+/g, ' ').trim();
    if (!name) return;
    if (n.chat) return void renameChat(n.id, name);
    if (n.id !== 'new') return void renameFolder(n.id, name);
    const f = await createFolder(name, n.parent);
    if (f) n.then?.(f);
  }
  function nameKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void named();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      naming = null;
    }
  }
  const focusNow = (node: HTMLInputElement) => {
    node.focus();
    node.select();
  };

  let starting = $state(false);
  async function newChatHere(folder?: string, agent?: { id: string; choice: ChatChoice }) {
    if (starting) return;
    if (setup) return goto(setup.href);
    starting = true;
    try {
      if (
        !(await startChat('', agent ? 'agent:' + agent.id : undefined, { folder }, agent?.choice))
      )
        return;
      clear();
      searching = false;
      query = '';
      filter = undefined;
      runsTab = false;
      if (folder) revealFolder(folder);
    } finally {
      starting = false;
    }
  }

  // The small menu on a row's dots and on the bar's Move: one list of things to do.
  type Item =
    | { head: string }
    | {
        label: string;
        icon?: IconName;
        danger?: boolean;
        picker?: boolean;
        on?: boolean;
        run: () => unknown;
      };
  let menu = $state<{
    kind: 'sort' | 'chat' | 'folder' | 'move' | 'parent';
    id?: string;
    from: HTMLElement;
    start: number;
    top: number;
  } | null>(null);
  function openMenu(e: MouseEvent, kind: 'sort' | 'chat' | 'folder' | 'move', id?: string) {
    const from = e.currentTarget as HTMLElement;
    const r = from.getBoundingClientRect();
    const rtl = getComputedStyle(from).direction === 'rtl';
    menu = { kind, id, from, start: rtl ? window.innerWidth - r.right : r.left, top: r.bottom + 4 };
  }
  function workerMenu(e: MouseEvent, id: string, kind: 'chat' | 'folder' = 'chat') {
    e.preventDefault();
    const from = e.currentTarget as HTMLElement;
    const rtl = getComputedStyle(from).direction === 'rtl';
    if (!e.clientX && !e.clientY) return openMenu(e, kind, id);
    menu = {
      kind,
      id,
      from,
      start: rtl ? window.innerWidth - e.clientX : e.clientX,
      top: e.clientY
    };
  }
  function closeMenu(refocus = true) {
    const from = menu?.from;
    menu = null;
    if (refocus) from?.focus();
  }
  let settings = $state<{
    folder: ChatFolder;
    defaults: FolderDefaults;
    ids?: string[];
    done?: () => void;
  }>();
  async function review(folder: ChatFolder, ids?: string[], done?: () => void) {
    if (!ids) {
      await goto('/folders/' + encodeURIComponent(folder.id));
      return;
    }
    const defaults = await get<FolderDefaults>(
      '/api/chats/folders/' + encodeURIComponent(folder.id)
    ).catch(() => null);
    if (!defaults) return toast('Couldn’t load folder settings. Try again.');
    const finish = () => {
      revealFolder(folder.id);
      done?.();
    };
    if (
      ids &&
      !defaults.choice &&
      !defaults.project &&
      defaults.isolated === undefined &&
      defaults.connectors === undefined
    ) {
      if (await moveChats(ids, folder.id)) finish();
      return;
    }
    const path = tree.find((x) => x.f.id === folder.id)?.path;
    settings = { folder: { ...folder, name: path ?? folder.name }, defaults, ids, done: finish };
  }
  const picker = $derived.by(() => {
    const m = menu;
    if (m?.kind !== 'move' && m?.kind !== 'parent') return;
    if (m.kind === 'parent') {
      const folder = folders.list.find((f) => f.id === m.id);
      if (!folder) return;
      return {
        moving: folder.id,
        current: folder.parent_id,
        async move(destination: ChatFolder | null) {
          const parent = destination?.id ?? null;
          if (parent === folder.parent_id || !(await moveFolder(folder.id, parent))) return;
          searching = false;
          query = '';
          filter = undefined;
          runsTab = false;
          if (parent) revealFolder(parent);
        }
      };
    }
    const rows = m.id ? chats.list.filter((c) => c.id === m.id) : chosen;
    const ids = rows.map((c) => c.id);
    const first = rows[0]?.folder_id ?? null;
    const done = m.id ? undefined : clear;
    return {
      current: rows.every((c) => (c.folder_id ?? null) === first) ? first : undefined,
      async move(destination: ChatFolder | null) {
        if (destination) await review(destination, ids, done);
        else if (await moveChats(ids, null)) done?.();
      }
    };
  });
  const items = $derived.by<Item[]>(() => {
    const m = menu;
    if (!m) return [];
    if (m.kind === 'sort')
      return [
        setup
          ? { label: setup.label, icon: 'settings', run: () => newChatHere() }
          : { label: 'New chat in…', icon: 'plus', run: () => (palette.newChat = true) },
        { label: 'New folder', icon: 'folder-plus', run: () => newFolder() },
        {
          label: selecting ? 'Clear selection' : 'Select chats',
          icon: 'list',
          run: () => {
            if (selecting) clear();
            else choosing = true;
          }
        },
        { head: 'Sort chats' },
        ...Object.entries(orders).map(([key, label]) => ({
          label,
          on: key === layout.order,
          run: () => reorder(key as Order)
        })),
        { head: 'Layout' },
        {
          label: 'Show activity details',
          on: !layout.compact,
          run: () => saveLayout({ ...layout, compact: false })
        },
        {
          label: 'Compact rows',
          on: layout.compact,
          run: () => saveLayout({ ...layout, compact: true })
        }
      ];
    if (m.kind === 'folder') {
      const f = folders.list.find((x) => x.id === m.id);
      if (!f) return [];
      return [
        ...steps({ kind: 'folders', id: f.id, parent: f.parent_id }),
        {
          label: setup?.label ?? 'New chat in ' + f.name,
          icon: setup ? 'settings' : 'plus',
          run: () => newChatHere(f.id)
        },
        { label: 'Workflows', icon: 'flow', run: () => goto(agentsLink(f.id, 'workflows')) },
        { label: 'New subfolder…', icon: 'folder-plus', run: () => newFolder(f.id) },
        { label: 'Settings…', icon: 'settings', run: () => review(f) },
        { label: 'Rename', icon: 'pencil', run: () => (naming = { id: f.id, text: f.name }) },
        {
          label: 'Move folder…',
          picker: true,
          icon: 'chat-folder',
          run: () => {
            menu = { ...m, kind: 'parent' };
          }
        },
        {
          label: 'Delete folder…',
          icon: 'trash',
          danger: true,
          run: () => (ask = { kind: 'folder', id: f.id, withChats: false })
        }
      ];
    }
    const c = chats.list.find((x) => x.id === m.id);
    if (!c) return [];
    return [
      {
        label: 'Rename',
        icon: 'pencil',
        run: () => (naming = { id: c.id, chat: true, text: c.private ? '' : c.title })
      },
      ...(c.context?.startsWith('handoff:')
        ? []
        : steps({ kind: 'chats', id: c.id, parent: c.folder_id })),
      c.archived_at
        ? { label: 'Bring back', icon: 'undo', run: () => unarchiveChats([c.id]) }
        : { label: 'Archive', icon: 'archive', run: () => archiveChats([c.id]) },
      ...(c.context?.startsWith('handoff:')
        ? []
        : [
            {
              label: 'Move to…',
              icon: 'chat-folder',
              picker: true,
              run: () => {
                menu = { ...m, kind: 'move' };
              }
            } satisfies Item
          ]),
      { head: '' },
      // A private chat shows "Private chat, <day>" in lists; its title only inside it.
      c.private
        ? { label: 'Show title', icon: 'eye', run: () => setChatPrivate(c.id, false) }
        : { label: 'Make private', icon: 'lock', run: () => setChatPrivate(c.id, true) },
      {
        label: 'Delete…',
        icon: 'trash',
        danger: true,
        run: () => (ask = { kind: 'chats', ids: [c.id], folderIds: [] })
      }
    ];
  });
  /** Keeps the menu on screen, and starts the keyboard on its first line. */
  function place(node: HTMLElement) {
    if (!menu) return;
    const { start, top } = menu;
    function clamp() {
      const maxStart = window.innerWidth - node.offsetWidth - 8;
      const maxTop = window.innerHeight - node.offsetHeight - 8;
      node.style.insetInlineStart = Math.max(8, Math.min(start, maxStart)) + 'px';
      node.style.insetBlockStart = Math.max(8, Math.min(top, node.offsetTop, maxTop)) + 'px';
    }
    clamp();
    node.querySelector<HTMLElement>('input, [role="menuitem"]')?.focus();
    const observer = new ResizeObserver(clamp);
    observer.observe(node);
    window.addEventListener('resize', clamp);
    return {
      destroy() {
        observer.disconnect();
        window.removeEventListener('resize', clamp);
      }
    };
  }
  function menuKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      return;
    }
    if (e.key === 'Tab') return closeMenu(false);
    if (picker) return;
    const rows = [
      ...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitem"]')
    ];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      rows[(at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
    } else if (e.key === 'ArrowRight' && rows[at]?.getAttribute('aria-haspopup') === 'dialog') {
      e.preventDefault();
      rows[at].click();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      rows[e.key === 'Home' ? 0 : rows.length - 1]?.focus();
    }
  }

  // The question before a delete: exactly how many chats, and what happens to a folder's chats.
  let ask = $state<
    | { kind: 'chats'; ids: string[]; folderIds: string[] }
    | { kind: 'folder'; id: string; withChats: boolean }
    | null
  >(null);
  let busy = $state(false);
  const work = $derived.by(() => {
    if (!ask) return null;
    if (ask.kind === 'chats') return deletionWork(ask.ids);
    return ask.withChats ? deletionWork(affected(ask.id).map((c) => c.id)) : null;
  });
  const asked = $derived.by(() => {
    const a = ask;
    if (!a) return null;
    if (a.kind === 'folder') {
      const name = folders.list.find((f) => f.id === a.id)?.name ?? 'this folder';
      const n = affected(a.id).length;
      const children = folders.list.some((f) => f.parent_id === a.id)
        ? ['Subfolders and their chats stay together at the top level.']
        : [];
      return a.withChats && n
        ? {
            title: `Delete the folder ${name} and its ${chatsWord(n)}?`,
            confirm: `Delete folder and ${chatsWord(n)}`,
            notes: [
              ...children,
              `${chatsWord(n)} will be deleted, with every message in ${n === 1 ? 'it' : 'them'}. This can’t be undone.`
            ],
            n
          }
        : {
            title: `Delete the folder ${name}?`,
            confirm: 'Delete folder',
            notes: [
              ...children,
              n
                ? `Only the folder will be deleted. Its ${chatsWord(n)} will move to the top of your chat list (no folder).`
                : 'It has no chats in it.'
            ],
            n
          };
    }
    const ids = new Set(a.ids);
    const n = a.ids.length;
    const gone = folders.list.filter((f) => a.folderIds.includes(f.id));
    const k = gone.length;
    const notes = gone.map((f) => {
      const rows = inside(f.id);
      const del = rows.filter((c) => ids.has(c.id)).length;
      const rest = rows.length - del;
      if (!rows.length) return `${f.name}: the folder is deleted. It has no chats in it.`;
      if (!rest)
        return `${f.name}: the folder and ${rows.length === 1 ? 'its 1 chat' : `all ${rows.length} of its chats`} are deleted.`;
      return `${f.name}: the folder and ${del} of its ${chatsWord(rows.length)} are deleted. The other ${rest} ${rest === 1 ? 'goes' : 'go'} back to your chats.`;
    });
    if (
      folders.list.some(
        (f) => f.parent_id && a.folderIds.includes(f.parent_id) && !a.folderIds.includes(f.id)
      )
    )
      notes.push('Subfolders you keep move to the top level.');
    const old = archived.filter((c) => ids.has(c.id)).length;
    if (old)
      notes.push(`${old} of the ${chatsWord(n)} ${old === 1 ? 'is' : 'are'} in the Archive.`);
    const what = [...(n ? [chatsWord(n)] : []), ...(k ? [foldersWord(k)] : [])].join(' and ');
    return {
      title: n
        ? `Delete ${what}? This cannot be undone.`
        : `Delete ${what}? No chats will be deleted.`,
      confirm: `Delete ${what}`,
      notes: n ? [...notes, 'Every message in a deleted chat goes with it.'] : notes,
      n: 0
    };
  });
  async function confirmed() {
    const a = ask;
    if (!a || busy) return;
    busy = true;
    ask = null;
    try {
      if (a.kind === 'folder') await deleteFolder(a.id, a.withChats);
      else {
        await deleteChats(a.ids, a.folderIds);
        clear();
      }
    } finally {
      busy = false;
      ask = null;
    }
  }

  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape' && selecting && !ask && !menu && !naming && !palette.open) clear();
  }

  const indeterminate = (node: HTMLInputElement, on: boolean) => {
    node.indeterminate = on;
    return { update: (v: boolean) => (node.indeterminate = v) };
  };

  const PICK = $derived(
    'absolute inset-y-0 start-0.5 z-10 my-auto size-6 items-center justify-center ' +
      (selecting ? 'flex' : 'hidden')
  );
  const shift = $derived(selecting ? 'ps-7' : 'ps-1.5');
  const BOX = 'accent-(--color-accent) size-3.5';
  const DOTS =
    'text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable me-0.5 size-6 shrink-0 items-center justify-center rounded-6';
  const tone = (group: Group) =>
    group === 'Needs you'
      ? 'text-status-caution-label'
      : group === 'Running'
        ? 'text-accent-label'
        : 'text-status-success-label';
  const HEAD_BUTTON =
    'text-content-muted hover:text-content-primary hover:bg-surface-card pressable flex size-6 items-center justify-center rounded-6';
  const BAR_BUTTON =
    'pressable text-caption flex h-7 min-w-0 flex-1 items-center justify-center gap-1 rounded-8 px-1.5 font-medium disabled:opacity-45';
</script>

<svelte:window onkeydown={escape} />

{#snippet signal(group: Group, label: string)}
  {#if group === 'Needs you'}
    <span
      class="attention grid size-4 shrink-0 place-items-center rounded-full text-caption font-bold"
      role="img"
      aria-label={label}
      title={label}
    >
      ?
    </span>
  {:else if group === 'Running'}
    <ActivitySpinner {label} />
  {:else}
    <span class="sr-only">{label}</span>
  {/if}
{/snippet}

{#snippet row(c: ChatRow, stack?: { runs: SidebarRun[]; children: ChatRow[] })}
  {const summary = $derived(summaries.get(c.id))}
  {const badges = $derived(
    summary &&
      (summary.total > 1 ||
        summary.rows[0]?.state === 'queued' ||
        summary.rows[0]?.state === 'building') &&
      !selecting &&
      !runsTab
  )}
  {const countedSpinner = $derived(badges && summary?.inProgress)}
  {const detail = $derived(!layout.compact || runsTab)}
  {const on = $derived(
    grid.active ? grid.selected === c.id : page.url.pathname === `/chats/${c.id}`
  )}
  {const unread = $derived(
    !on &&
      !c.archived_at &&
      (chats.unread[c.id] || (c.unreadReply && c.unreadReply !== chats.openedReply[c.id]))
  )}
  {const highlighted = $derived(
    on || (!!selectedRun && stack?.runs.some((r) => r.id === selectedRun))
  )}
  {const rollup = $derived(
    stack && [
      ...stack.runs.map(category),
      ...stack.children.map((child) => statuses.get(child.id)?.group)
    ]
  )}
  {const group = $derived(
    rollup?.includes('Needs you')
      ? 'Needs you'
      : rollup?.includes('Running')
        ? 'Running'
        : undefined
  )}
  {const status = $derived(statuses.get(c.id))}
  {const pullState = $derived(pulls.rows[c.id]?.state)}
  {const shownPull = $derived(
    pullState && status?.label === pullLabels[pullState] ? pullState : undefined
  )}
  {const children = $derived(resourceChildren(c.id))}
  {const terminals = $derived(
    terminalActivity.rows.filter((t) => t.chat === c.id || children?.has(t.chat)).length
  )}
  {const count = $derived(
    resources.servers.filter((s) => s.chat === c.id || children?.has(s.chat)).length
  )}
  {const active = $derived(chats.thinking[c.id] ? chats.active[c.id] : undefined)}
  {const sel = $derived(picked.has(c.id))}
  {const agents = $derived(chatFaces(c, faces))}
  {const menuOpen = $derived((menu?.kind === 'chat' || menu?.kind === 'move') && menu.id === c.id)}
  {const said = $derived(
    q && (c.private || !titleOf(c).toLowerCase().includes(q)) ? saidIn.get(c.id) : null
  )}
  {#if naming?.chat && naming.id === c.id}
    {@render nameField('Rename chat')}
  {:else}
    <div
      {@attach fromAction(sequence, (): SortRow => ({
        kind: 'chats',
        id: c.id,
        parent: c.folder_id
      }))}
      draggable={(canArrange || (grid.active && !selecting)) && !c.archived_at}
      class={[
        `chat-row group/row relative isolate flex ${
          badges || said || (status && detail) ? 'min-h-8.5 py-1' : 'h-8.5'
        } items-center rounded-8 ${
          highlighted
            ? 'text-accent-label font-semibold'
            : sel
              ? 'text-content-primary bg-surface-card'
              : 'text-content-secondary hover:text-content-primary hover:bg-surface-card'
        }`,
        { checking: checking.ids.includes(c.id) }
      ]}
    >
      {#if highlighted}{@render hereMark()}{/if}
      {#if selecting}
        <label class={PICK}>
          <input
            type="checkbox"
            class={BOX}
            checked={sel}
            data-chat-pick
            value={c.id}
            aria-label="Select {titleOf(c)}"
            onclick={(e) => toggle(c.id, e)}
          />
        </label>
      {/if}
      <a
        href="/chats/{c.id}"
        onclick={(e) => openInSlot(e, c.id, runsTab && !selecting)}
        oncontextmenu={(e) => workerMenu(e, c.id)}
        draggable="false"
        title={agents.length
          ? agents.map((a) => a.name).join(', ') + ' · ' + titleOf(c)
          : titleOf(c)}
        class="text-small pressable flex h-full min-w-0 flex-1 items-center gap-2 rounded-8 pe-2 {shift}"
        aria-current={on ? 'page' : undefined}
      >
        {#if agents.length}
          <span class="flex shrink-0 -space-x-2">
            {#each agents.slice(0, 2) as agent (agent.id)}
              <span class="flex rounded-full ring-1 ring-surface-window">
                <AgentFace {agent} size={26} />
              </span>
            {/each}
          </span>
          <span class="sr-only">With {agents.map((a) => a.name).join(', ')}. </span>
        {:else if c.providerMark && !c.private && !c.agentId && !c.context?.startsWith('agent:')}
          <ProviderMark id={c.providerMark} />
        {:else}
          <Icon name="chat-bubble" size={16} class="opacity-75" />
        {/if}
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="flex items-center gap-1">
            <span class="min-w-0 flex-1 truncate">{titleOf(c)}</span>
            {#if !detail && status && (status.group === 'Needs you' || (!group && !countedSpinner))}
              {@render signal(status.group, status.label)}
            {/if}
            {#if terminals}
              <span
                class="inline-flex shrink-0 items-center gap-1 text-caption tabular-nums text-accent-label"
                title={terminalSummary(terminals)}
              >
                <Icon name="terminal" size={14} />{terminals}<span class="sr-only">
                  {terminals === 1 ? ' terminal running' : ' terminals running'}
                </span>
              </span>
            {/if}
            {#if count}<span
                class="inline-flex shrink-0 items-center gap-1 text-caption tabular-nums text-content-muted"
                title={count + (count === 1 ? ' service running' : ' services running')}
              >
                <Icon name="server" size={13} />{count}<span class="sr-only">
                  {count === 1 ? ' service' : ' services'}
                </span>
              </span>{/if}
            {#if unfinished('chat:' + c.id).entry}
              <span class="text-accent-label text-caption">Draft</span>
            {/if}
            {#if unread}
              <span
                role="img"
                aria-label="Unread messages"
                title="Unread messages"
                class="ms-1 me-0.5 size-2 shrink-0 rounded-full bg-accent"
              ></span>
            {/if}
          </span>
          {#if said}<span class="text-content-muted text-caption line-clamp-2 font-normal">
              {said}
            </span>{/if}
          {#if summary && badges}<PullStack {summary} compact />{/if}
          {#if status && detail && !(badges && status.label === pullLabels.failed)}
            {const label = $derived(activityLabel(status, active, now, updateReads[c.id]))}
            {const duration = $derived(active ? now - active.started : status.duration)}
            <span
              class="text-caption flex min-w-0 items-center gap-1 font-medium {shownPull
                ? pullTone(shownPull)
                : tone(status.group)}"
              title={active
                ? (active.provider ? AI_NAME[active.provider] + ' · ' : '') +
                  'Last activity ' +
                  elapsed(now - active.last) +
                  ' ago'
                : label}
            >
              <Icon name={shownPull ? pullIcon(shownPull) : status.icon} size={13} />
              <span class="truncate">{label}</span>
              {#if duration != null}
                <span class="ms-auto shrink-0 tabular-nums">{elapsed(duration)}</span>
              {/if}
            </span>
          {/if}
        </span>
      </a>
      <button
        type="button"
        class="{DOTS} {menuOpen
          ? 'flex'
          : 'flex hide-until-hover group-hover/row:opacity-100 group-focus-within/row:opacity-100'}"
        aria-label="More for {titleOf(c)}"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onclick={(e) => openMenu(e, 'chat', c.id)}
      >
        <Icon name="dots" size={15} stroke={2.4} />
      </button>
      {#if stack}
        {const n = $derived(stack.runs.length + stack.children.length)}
        {const label = $derived(
          !n
            ? summary?.total === 1
              ? 'PR'
              : 'PRs'
            : stack.children.length === 0
              ? n === 1
                ? 'run'
                : 'runs'
              : stack.runs.length
                ? 'items'
                : n === 1
                  ? 'worker'
                  : 'workers'
        )}
        <button
          type="button"
          aria-expanded={expanded.has(c.id)}
          aria-label="{n || summary?.total} {label} for {titleOf(c)}"
          onclick={() => toggleStack(c.id)}
          class="me-1.25 flex h-6 shrink-0 items-center gap-1 rounded-6 px-1.5 text-caption font-medium text-content-secondary hover:bg-surface-card-hover aria-expanded:bg-surface-inset"
        >
          {#if group && !(countedSpinner && group === 'Running') && status?.group !== 'Needs you' && !expanded.has(c.id)}{@render signal(
              group,
              group
            )}{:else}{n || summary?.total} {label}{/if}
          <Icon name="chevron-right" size={11} class={expanded.has(c.id) ? 'rotate-90' : ''} />
        </button>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet nameField(label: string)}
  {#if naming}
    <div class="flex h-7.5 items-center gap-2 ps-2.5 pe-1">
      <Icon name={naming.chat ? 'pencil' : 'chat-folder'} size={15} class="text-content-muted" />
      <input
        bind:value={naming.text}
        {@attach fromAction(focusNow)}
        maxlength={naming.chat ? 120 : 60}
        aria-label={label}
        placeholder={naming.chat ? 'Chat name' : 'Folder name'}
        class="text-small border-border-control bg-surface-card placeholder:text-content-muted h-6.5 min-w-0 flex-1 rounded-6 border px-1.5 outline-none focus:border-(--color-accent-line)"
        onkeydown={nameKey}
        onblur={() => void named()}
      />
    </div>
  {/if}
{/snippet}

<div
  class="group/chats mt-12 flex min-w-0 min-h-0 flex-1 flex-col ps-2.5 gap-0.5 select-none"
  data-selecting={selecting}
  role="group"
  aria-label="Chats"
>
  <div
    class="absolute end-3 top-2 flex items-center gap-2 {platform.os === 'darwin'
      ? 'start-[6.25rem]'
      : 'start-3 max-sm:start-12'}"
  >
    <SearchButton />
    <NewChatMenu
      primary
      destination={activeFolder ?? undefined}
      class="pressable bg-accent-surface text-accent-label hover:bg-surface-card-hover text-small flex h-8 shrink-0 items-center justify-center gap-1 rounded-10 px-2.5 font-semibold"
      disabled={starting}
      start={newChatHere}
    />
  </div>
  <div
    role="group"
    aria-label="Sidebar view"
    class="view-switch flex items-center rounded-10 bg-surface-inset p-0.5 mb-2 mt-0.5"
  >
    {#each [false, true] as runs}
      <button
        type="button"
        aria-pressed={runsTab === runs}
        disabled={selecting || !!naming}
        class="pressable flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-8 h-8 text-small font-medium text-content-secondary hover:text-content-primary aria-pressed:text-content-primary aria-pressed:bg-surface-card aria-pressed:shadow-1 disabled:opacity-60"
        onclick={() => tab(runs)}
      >
        <Icon name={runs ? 'activity' : 'chat-bubble'} size={16} />
        {runs ? 'Focus' : 'Chats'}
        {#if runs && running}<span
            title="{running} running"
            class="bg-accent-surface text-accent-label rounded-6 px-1.5 text-caption font-semibold"
          >
            {running}<span class="sr-only"> running</span>
          </span>{/if}
        {#if runs && needs}{@render signal('Needs you', needs + ' need input')}{/if}
      </button>
    {/each}
  </div>
  {#if !runsTab || selecting}
    <div class="relative flex items-center gap-0.5 pe-1 pb-1">
      {#if selecting}
        <label class={PICK}>
          <input
            type="checkbox"
            class={BOX}
            checked={allOn}
            {@attach fromAction(indeterminate, () => !allOn && chosen.length > 0)}
            disabled={!shown.length}
            aria-label={q ? 'Select every chat found' : 'Select all chats'}
            onchange={() => toggleAll(shown)}
          />
        </label>
      {/if}
      <h2 class="text-content-muted text-caption min-w-0 flex-1 font-sans font-medium {shift}">
        {searching
          ? 'Search'
          : selecting
            ? 'Select chats'
            : folders.list.length
              ? 'Folders'
              : 'Recent'}
      </h2>
      {#if !selecting}
        <button
          type="button"
          class={HEAD_BUTTON}
          aria-label="Filter chats"
          aria-pressed={searching}
          title="Filter chats, including the Archive"
          onclick={() => {
            searching = !searching;
            if (!searching) query = '';
          }}
        >
          <Icon name="filter" size={15} />
        </button>
        <button
          type="button"
          class={HEAD_BUTTON}
          aria-label="New folder"
          title="New folder"
          onclick={() => newFolder()}
        >
          <Icon name="folder-plus" size={15} />
        </button>
        <button
          type="button"
          class={HEAD_BUTTON}
          aria-label="Sort chats and change layout"
          title={'Folder and chat options · ' + orders[layout.order]}
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'sort'}
          onclick={(e) => openMenu(e, 'sort')}
        >
          <Icon name="dots" size={16} />
        </button>
      {/if}
    </div>
  {/if}

  {#if runsTab && !selecting}<RunInbox />{/if}
  {#if runsTab && (counts.length > 1 || filter) && !selecting}
    <div
      class="filters flex items-center gap-1 px-1 pb-2"
      role="group"
      aria-label="Filter chats by status"
    >
      {#each counts as entry (entry.group)}
        <button
          type="button"
          aria-pressed={filter === entry.group}
          title={entry.group + ' · ' + entry.count}
          aria-label={entry.group + ' · ' + entry.count}
          disabled={selecting}
          class="text-caption pressable hover:bg-surface-card bg-surface-inset flex flex-auto gap-1.5 justify-center items-center rounded-6 px-1.5 py-1 font-medium {tone(
            entry.group
          )} {filter === entry.group ? 'bg-surface-card ring-border-control ring-1' : ''}"
          onclick={() => (filter = filter === entry.group ? undefined : entry.group)}
        >
          <span class="status-word">{entry.group}</span>
          <span class="status-symbol">
            <Icon
              size={14}
              name={entry.group === 'Needs you'
                ? 'key'
                : entry.group === 'Running'
                  ? 'clock'
                  : 'check'}
            />
          </span>
          <span class="font-semibold tabular-nums">{entry.count}</span>
        </button>
      {/each}
    </div>
  {/if}
  {#if runsTab && filter && shown.length && !selecting}
    <button
      type="button"
      class="text-caption hover:text-accent-label text-content-secondary self-end px-2 py-1"
      onclick={() => (choosing = true)}
    >
      Select chats
    </button>
  {/if}
  {#if searching}
    <div class="px-1 pb-1" in:land>
      <input
        type="search"
        bind:value={query}
        {@attach fromAction(focusNow)}
        aria-label="Search chats"
        placeholder="Search chats"
        class="text-small border-border-subtle bg-surface-card placeholder:text-content-muted h-7 w-full rounded-8 border px-2 outline-none select-text focus:border-(--color-accent-line)"
        onkeydown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          searching = false;
          query = '';
        }}
      />
    </div>
  {/if}

  <!-- Said aloud as the selection changes; the bar below is the same words to see. -->
  <p class="sr-only" aria-live="polite">{selecting ? said : ''}</p>
  {#if choosing && !chosen.length && !chosenFolders.length}<button
      class="text-caption text-accent-label px-2 py-1"
      onclick={clear}
    >
      Cancel selection
    </button>{:else if selecting}
    <div
      class="bg-surface-card border-border-subtle mb-1 flex flex-col gap-1 rounded-10 border p-1"
      role="toolbar"
      aria-label="Selected chats"
      in:land
    >
      <div class="flex items-center gap-1 ps-1.5">
        <span class="text-caption text-content-primary min-w-0 flex-1 truncate font-medium">
          {said}
        </span>
        <button
          type="button"
          class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable text-caption rounded-6 px-1.5 py-0.5 font-medium"
          aria-keyshortcuts="Escape"
          onclick={clear}
        >
          Clear
        </button>
      </div>
      <div class="flex gap-0.5">
        {#if allArchived}
          <button
            type="button"
            class="{BAR_BUTTON} text-content-secondary hover:text-content-primary hover:bg-surface-card-hover"
            onclick={async () => {
              await unarchiveChats(chosen.map((c) => c.id));
              clear();
            }}
          >
            <span class="truncate">Bring back</span>
          </button>
        {:else}
          <button
            type="button"
            class="{BAR_BUTTON} text-content-secondary hover:text-content-primary hover:bg-surface-card-hover"
            disabled={!chosen.some((c) => !c.archived_at)}
            onclick={async () => {
              await archiveChats(chosen.filter((c) => !c.archived_at).map((c) => c.id));
              clear();
            }}
          >
            <span class="truncate">Archive</span>
          </button>
        {/if}
        <button
          type="button"
          class="{BAR_BUTTON} text-content-secondary hover:text-content-primary hover:bg-surface-card-hover"
          disabled={!chosen.length || separateWorker}
          title={separateWorker ? WORKER_MOVE : undefined}
          aria-label="Move to folder…"
          aria-haspopup="dialog"
          aria-expanded={menu?.kind === 'move' && !menu.id}
          onclick={(e) => openMenu(e, 'move')}
        >
          <span class="truncate">Move…</span>
        </button>
        <button
          type="button"
          class="{BAR_BUTTON} text-content-secondary hover:text-status-danger-label hover:bg-status-danger-surface"
          aria-haspopup="dialog"
          onclick={() =>
            (ask = {
              kind: 'chats',
              ids: chosen.map((c) => c.id),
              folderIds: chosenFolders.map((f) => f.id)
            })}
        >
          <span class="truncate">Delete</span>
        </button>
      </div>
    </div>
  {/if}

  <!-- `relative`: what is hidden for screen readers inside a row stays inside the scrolling list. -->
  <ul
    bind:this={list}
    class="chat-list relative flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
  >
    {#if naming?.id === 'new' && !naming.parent}
      <li>{@render nameField('Name the new folder')}</li>
    {/if}
    {#snippet nested(c: ChatRow, rows: ChatRow[])}
      {const runs = $derived(selecting ? [] : runsByParent(c.id))}
      {const children = $derived(
        rows.filter((r) => r.context === 'handoff:' + c.id && (selecting || !runForChat(r.id)))
      )}
      {const summary = $derived(summaries.get(c.id))}
      {const stack = $derived(
        !!(runs.length || children.length || (!selecting && summary?.total)) && !q && !filter
      )}
      {@render row(c, stack && !selecting ? { runs, children } : undefined)}
      {#if stack && (selecting || expanded.has(c.id))}
        <div class="relative ms-4 border-s border-border-subtle ps-2">
          {#if selecting}
            {const all = $derived(allPicked(children))}
            <label class="absolute start-2.5 flex size-6 items-center justify-center">
              <input
                type="checkbox"
                class={BOX}
                checked={all}
                {@attach fromAction(
                  indeterminate,
                  () => !all && children.some((child) => picked.has(child.id))
                )}
                aria-label="Select all workers for {titleOf(c)}"
                onchange={() => toggleAll(children)}
              />
            </label>
          {/if}
          {#if selecting}<div class="ms-7 text-caption leading-6 text-content-muted">
              {children.length}
              {children.length === 1 ? 'worker' : 'workers'}
            </div>{/if}
          <ul class="flex flex-col gap-0.5 pt-1">
            {#each runs as run (run.id)}
              {const worker = $derived(run.child && workers.get(run.child))}
              <li>
                {#if worker && naming?.id === worker.id}
                  {@render nameField('Rename chat')}
                {:else}
                  <RunStack
                    {run}
                    title={worker && worker.title_renamed ? titleOf(worker) : run.title}
                    oncontextmenu={worker ? (e) => workerMenu(e, worker.id) : undefined}
                    {now}
                    selected={selectedRun === run.id}
                    pending={!!run.child &&
                      (pendingWorkers.has(run.child) || !!chats.active[run.child]?.review)}
                  />
                {/if}
              </li>
            {/each}
            {#each children as child (child.id)}<li
                animate:flip={FLIP}
                out:depart|global={child.id}
              >
                {@render nested(child, rows)}
              </li>{/each}
          </ul>
          {#if !selecting && summary?.total}<PullStack {summary} />{/if}
        </div>
      {/if}
    {/snippet}
    {#snippet folderRows(parent: string | null)}
      {#each branches.get(parent) ?? [] as { f, rows, ancestors, path } (f.id)}
        {const open = $derived(isOpen(f.id))}
        {const contents = $derived(inside(f.id))}
        {const count = $derived(folderItemCount(contents, runsByParent, runForChat))}
        {const menuOpen = $derived(
          (menu?.kind === 'folder' || menu?.kind === 'parent') && menu.id === f.id
        )}
        <li animate:reorderFolder>
          {#if naming?.id === f.id}
            {@render nameField(`Rename ${f.name}`)}
          {:else}
            <div
              {@attach fromAction(sequence, (): SortRow => ({
                kind: 'folders',
                id: f.id,
                parent: f.parent_id
              }))}
              draggable={canArrange}
              class="folder-row group/row {activeFolder === f.id
                ? 'text-content-primary'
                : 'text-content-secondary'} hover:text-content-primary hover:bg-accent-surface relative flex h-8.5 items-center rounded-8"
            >
              <label class={PICK}>
                <input
                  type="checkbox"
                  class={BOX}
                  checked={pickedFolders.has(f.id)}
                  aria-label="Select the folder {f.name} and its {chatsWord(contents.length)}"
                  onchange={() => toggleFolder(f)}
                />
              </label>
              <button
                type="button"
                class="text-small flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-8 pe-2 text-start font-medium {shift}"
                aria-expanded={open}
                data-jump-folder={f.id}
                oncontextmenu={(e) => workerMenu(e, f.id, 'folder')}
                title={path}
                onclick={() => fold(f.id)}
              >
                <Icon
                  name="chevron-right"
                  size={13}
                  class="ease-out-soft transition-[rotate] duration-(--motion-fast) {open
                    ? 'rotate-90'
                    : ''}"
                />
                <Icon name="chat-folder" size={17} stroke={1.8} />
                <span class="min-w-0 flex-1 truncate">{f.name}</span>
                <span class="text-content-muted text-caption font-normal">
                  {#if !open && count}{count}{:else}<span class="sr-only">{count}</span>{/if}<span
                    class="sr-only"
                  >
                    {count === 1 ? 'item' : 'items'}
                  </span>
                </span>
              </button>
              <NewChatMenu
                class="{DOTS} flex hide-until-hover group-hover/row:opacity-100 group-focus-within/row:opacity-100"
                folder={f}
                disabled={starting}
                start={newChatHere}
              />
              <button
                type="button"
                class="{DOTS} {menuOpen
                  ? 'flex'
                  : 'flex hide-until-hover group-hover/row:opacity-100 group-focus-within/row:opacity-100'}"
                aria-label="More for the folder {f.name}"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onclick={(e) => openMenu(e, 'folder', f.id)}
              >
                <Icon name="dots" size={15} stroke={2.4} />
              </button>
              <button
                type="button"
                class="{DOTS} flex aria-expanded:bg-accent-surface aria-expanded:text-accent-label"
                aria-label="Folder access for {path}"
                title="Folder access · {path}"
                aria-expanded={access === f.id}
                onclick={() => (access = access === f.id ? undefined : f.id)}
              >
                <Icon name="shield" size={16} />
              </button>
            </div>
          {/if}
          {#if access === f.id}
            <div class="ms-1 my-1 rounded-10 border border-border-subtle bg-surface-card p-1">
              <FolderAccess id={f.id} />
              <button
                type="button"
                class="flex w-full gap-1.5 items-center text-accent-label text-small font-medium px-2.5 py-1.5 hover:bg-surface-inset rounded-8"
                disabled={starting}
                onclick={() => newChatHere(f.id)}
              >
                <Icon name={setup ? 'settings' : 'plus'} size={15} />{setup?.label ??
                  'New chat here'}
              </button>
            </div>
          {/if}
          {#if naming?.parent === f.id}
            <div class="ms-4">{@render nameField('Name the new subfolder')}</div>
          {/if}
          {#if open}
            <div
              transition:slide={{ duration: ms(180) }}
              class="flex flex-col gap-0.5 {ancestors.length < 4
                ? 'border-border-subtle ms-3 border-s ps-1'
                : ''}"
            >
              {#if rows.length}
                <ul class="flex flex-col gap-0.5">
                  {#each rows.filter((r) => q || filter || !rows.some((p) => r.context === 'handoff:' + p.id)) as c (c.id)}
                    <li animate:flip={FLIP} in:land out:depart|global={c.id}>
                      {@render nested(c, rows)}
                    </li>
                  {/each}
                </ul>
              {/if}

              {#if branches.has(f.id)}
                <ul class="flex flex-col gap-0.5">{@render folderRows(f.id)}</ul>
              {/if}
            </div>
          {/if}
        </li>
      {/each}
    {/snippet}
    {#if runsTab && !selecting}
      {#each counts.filter((entry) => !filter || filter === entry.group) as entry (entry.group)}
        <li class="mt-1 mb-2">
          <h2
            class="text-caption flex items-center gap-1.5 px-1.5 py-1.5 font-semibold {tone(
              entry.group
            )}"
          >
            {entry.group}<span class="ms-auto tabular-nums">{entry.count}</span>
          </h2>
          {#each focusFolders(entry.group) as folder (folder.id)}
            <section
              class="mb-1 rounded-10 p-1 {entry.group === 'Needs you'
                ? 'bg-surface-card border border-border-subtle border-s-2 border-s-status-caution-label'
                : ''}"
            >
              <h3 class="px-1.5 truncate text-caption text-content-muted" title={folder.path}>
                {folder.path}
              </h3>
              <ul>
                {#each folder.rows as { chat, run } (run ? 'run:' + run.id : chat.id)}
                  {const child = $derived(run?.child ? workers.get(run.child) : undefined)}
                  {const id = $derived(run?.child ?? chat.id)}
                  {const question = $derived(
                    permits.asks.find((a) => !a.recovered && a.chat === id)?.questions?.[0]
                      ?.question
                  )}
                  <li animate:flip={FLIP} out:depart|global={id}>
                    {#if run && (!child || naming?.id !== child.id)}
                      <RunStack
                        fromFocus
                        {run}
                        title={child?.title_renamed ? titleOf(child) : run.title}
                        oncontextmenu={child ? (e) => workerMenu(e, child.id) : undefined}
                        {now}
                        selected={selectedRun === run.id}
                        pending={pendingFor(run)}
                      />
                    {:else if child}{@render nameField('Rename chat')}
                    {:else}{@render row(chat)}{/if}
                    {#if question && !(child ?? chat).private}
                      <a
                        class="block px-2 pb-1 text-small text-content-secondary hover:text-accent-label"
                        href="/chats/{id}"
                        onclick={(e) => openInSlot(e, id, true)}
                      >
                        <span class="line-clamp-3">{question}</span><span
                          class="text-accent-label text-caption font-semibold"
                        >
                          Reply →
                        </span>
                      </a>
                    {/if}
                  </li>
                {/each}
              </ul>
            </section>
          {/each}
        </li>
      {:else}<li class="text-content-muted text-small px-2 py-3">No recent activity.</li>{/each}
    {:else}
      {@render folderRows(null)}
      {#each loose.filter((r) => q || filter || !loose.some((p) => r.context === 'handoff:' + p.id)) as c (c.id)}
        <li animate:flip={FLIP} in:land out:depart|global={c.id}>{@render nested(c, loose)}</li>
      {/each}
      {#if q && !shown.length && !archivedShown.length}
        <li class="text-content-muted text-small px-2.5 py-1">No chat holds those words.</li>
      {:else if !chats.list.length && !folders.list.length && !naming}
        <li class="text-content-muted text-small px-2.5 py-1">
          {setup ? 'No chats yet.' : 'Nothing yet. Ask Uuli anything.'}
        </li>
      {/if}
      {#if !filter && (q ? archivedShown.length : archived.length)}
        <li class="mt-1">
          <button
            type="button"
            class="text-small text-content-muted hover:text-content-primary hover:bg-surface-card pressable flex h-7.5 w-full items-center gap-1.5 rounded-8 pe-2 text-start font-medium {shift}"
            aria-expanded={showArchive}
            onclick={() => (archiveOpen = !archiveOpen)}
          >
            <Icon
              name="chevron-right"
              size={13}
              class="ease-out-soft transition-[rotate] duration-(--motion-fast) {showArchive
                ? 'rotate-90'
                : ''}"
            />
            <Icon name="archive" size={14} />
            <span class="min-w-0 flex-1 truncate">Archive</span>
            <span class="text-caption font-normal">
              {q ? archivedShown.length : archived.length}<span class="sr-only"> archived</span>
            </span>
          </button>
          {#if showArchive}
            <ul class="border-border-subtle ms-3 mt-0.5 flex flex-col gap-0.5 border-s ps-1">
              {#each archivedShown as c (c.id)}
                <li animate:flip={FLIP} in:land out:depart|global={c.id}>{@render row(c)}</li>
              {/each}
            </ul>
          {/if}
        </li>
      {/if}
    {/if}
  </ul>
  <BuildLabel />
</div>

{#if menu}
  {#key menu.kind}
    <div class="fixed inset-0 z-[55]">
      <button
        type="button"
        class="absolute inset-0 cursor-default"
        aria-label="Close the menu"
        tabindex="-1"
        onclick={() => closeMenu()}
      ></button>
      <div
        role={picker ? 'dialog' : 'menu'}
        tabindex="-1"
        aria-label={menu.kind === 'sort'
          ? 'Sort chats and change layout'
          : picker
            ? picker.moving
              ? 'Move folder to'
              : 'Move to folder'
            : 'More'}
        class="bg-surface-card border-border-control shadow-3 absolute flex max-h-[min(85vh,max(60vh,14rem))] w-64 max-w-[90vw] flex-col overflow-y-auto rounded-10 border p-1"
        style:inset-inline-start="{menu.start}px"
        style:inset-block-start="{menu.top}px"
        {@attach fromAction(place)}
        onkeydown={menuKey}
        in:land={{ duration: 120 }}
      >
        {#if picker}
          <FolderPicker
            {tree}
            moving={picker.moving}
            current={picker.current}
            choose={(destination) => {
              void picker.move(destination);
              closeMenu();
            }}
            create={(parent) => {
              newFolder(parent, picker.move);
              closeMenu(false);
            }}
          />
        {:else}
          {#each items as it, i (i)}
            {#if 'head' in it}
              {#if it.head}
                <p class="text-content-muted text-caption px-2 pt-1.5 pb-0.5 font-medium">
                  {it.head}
                </p>
              {:else}
                <hr class="border-border-subtle mx-1 my-1" />
              {/if}
            {:else}
              <button
                type="button"
                role="menuitem"
                aria-haspopup={it.picker ? 'dialog' : undefined}
                title={it.label}
                class="text-small flex min-h-7.5 shrink-0 items-center gap-2 rounded-6 px-2 py-1 text-start outline-none {it.danger
                  ? 'text-content-secondary hover:text-status-danger-label hover:bg-status-danger-surface focus-visible:text-status-danger-label focus-visible:bg-status-danger-surface'
                  : 'text-content-secondary hover:text-content-primary hover:bg-surface-card-hover focus-visible:text-content-primary focus-visible:bg-surface-card-hover'}"
                onclick={() => {
                  closeMenu(false);
                  void it.run();
                }}
              >
                {#if it.icon}<Icon name={it.icon} size={15} />{/if}
                <span class="min-w-0 flex-1 wrap-anywhere">{it.label}</span>
                {#if it.picker}<Icon name="chevron-right" size={15} class="rtl:rotate-180" />{/if}
                {#if it.on}
                  <Icon name="check" size={14} class="text-accent-label" /><span class="sr-only">
                    It is here now
                  </span>
                {/if}
              </button>
            {/if}
          {/each}
        {/if}
      </div>
    </div>
  {/key}
{/if}

{#if settings}
  {#key settings}
    <FolderSettings {...settings} close={() => (settings = undefined)} />
  {/key}
{/if}
{#if ask && asked}
  <Confirm
    title={asked.title}
    confirm={work ? 'Stop work and delete' : asked.confirm}
    {busy}
    onconfirm={confirmed}
    oncancel={() => (ask = null)}
  >
    {#each asked.notes as note (note)}<p>{note}</p>{/each}
    {#if ask.kind === 'folder' && asked.n}
      <label class="text-content-primary flex items-center gap-2">
        <input type="checkbox" class={BOX} bind:checked={ask.withChats} />
        Also delete its {chatsWord(asked.n)}
      </label>
      <p class="text-small text-content-muted">Archived chats stay in Archive.</p>
    {/if}
    {#if work}<DeleteWork {work} />{/if}
  </Confirm>
{/if}

<style>
  .chat-row {
    transition: opacity var(--motion-fast);
  }
  .chat-row.checking {
    opacity: 0.6;
  }

  .attention {
    background: var(--color-status-caution-surface);
    color: var(--color-status-caution-label);
    border: 1px solid currentColor;
  }

  .chat-list {
    scrollbar-width: none;
  }
  .chat-list::-webkit-scrollbar {
    display: none;
  }

  @media (hover: hover) {
    .folder-row:has(> :global([data-state='open'])) {
      background-color: var(--color-accent-surface);
    }
    .folder-row:has(> :global([data-state='open'])) > :global(.hide-until-hover) {
      opacity: 1;
    }
    :is(.folder-row, .chat-row):not(:hover, :focus-within, :has(> :global([data-state='open'])))
      > :global(.hide-until-hover:not([data-state='open'])) {
      position: absolute;
      pointer-events: none;
      inset-inline-end: 2rem;
    }
  }
  .view-switch,
  .filters {
    container-type: inline-size;
  }
  .status-symbol {
    display: none;
  }
  @container (width < 17rem) {
    .view-switch button {
      gap: 0.25rem;
    }
    .view-switch button :global(svg) {
      display: none;
    }
    .status-symbol {
      display: inline-flex;
    }
    .status-word {
      display: none;
    }
  }

  :global([data-insert='before']) {
    box-shadow: inset 0 2px var(--color-accent);
  }
  :global([data-insert='after']) {
    box-shadow: inset 0 -2px var(--color-accent);
  }
  :global([data-insert='inside']) {
    background: var(--color-surface-inset);
    outline: 1px solid var(--color-accent-line);
  }
</style>
