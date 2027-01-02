<script lang="ts">
  import { library as projects, refreshProjects, projectHref } from '#lib/chats/projects.svelte.ts';
  import ProjectIcon from '#lib/chats/ProjectIcon.svelte';
  import type { Project } from '#lib/chats/projects.ts';
  import { goto } from '$app/navigation';
  import { onMount, tick, untrack } from 'svelte';
  import { fade, fly, scale } from 'svelte/transition';
  import { grid } from '#lib/chats/multi.svelte.ts';
  import { chats, startChat } from '#lib/chats/store.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { FIND_HEADING, findable, type FindAnswer, type FindHit, type FindKind } from './find.ts';
  import { findSettings, sectionFor } from '../settings/catalog.ts';
  import { placesFor } from './places.ts';
  import { projects as projectPlace } from './shortcuts.ts';
  import { palette } from './palette.svelte.ts';
  import { folders } from '#lib/chats/folders.svelte.ts';
  import { folderTree } from '#lib/chats/folder-tree.ts';
  import { get } from '#lib/api.ts';
  import {
    chatGroups,
    commandMatches,
    paletteChats,
    paletteChatHint,
    type PaletteAgent,
    paletteDefault,
    findQuestion,
    shortWhen
  } from './palette-words.ts';
  import { setWatch, watch } from './watch.svelte.ts';

  import CommandPalette from '../ui/CommandPalette.svelte';
  import { backToSearch, ranked, matchScore, type Command } from '../ui/commands.ts';
  import { density, chooseDensity } from '../settings/density.svelte.ts';
  import type { ReturningChat } from '../chats/projects.ts';

  let { pair }: { pair: () => void } = $props();
  let local = $state(false);
  let branches = $state.raw<ReturningChat[]>([]);
  const filters = ['All', 'Chats', 'Messages', 'Folders', 'Projects', 'Tasks'] as const;
  type Filter = (typeof filters)[number];
  let filter = $state<Filter>('All');
  let filterRow = $state<HTMLElement>();
  let zone = $state<'input' | 'filters' | 'list'>('input');
  const scope = $derived(local && filter === 'All' ? palette.context : undefined);
  const source = $derived(
    filter === 'Messages' || filter === 'Tasks'
      ? filter.toLowerCase()
      : filter === 'All' && !scope
        ? 'all'
        : ''
  );
  const common = $derived.by<Command[]>(() => {
    const commands: Command[] = [
      {
        id: 'cmd-density',
        icon: 'compact',
        label: 'Toggle compact density',
        hint: density.value === 'compact' ? 'Use comfortable' : 'Use compact',
        run: () => chooseDensity(density.value === 'compact' ? 'comfortable' : 'compact')
      }
    ];
    if (platform.phoneDesktop)
      commands.push({
        id: 'cmd-pair',
        icon: 'phone',
        label: 'Pair mobile device',
        keys: platform.os === 'darwin' ? '⌘⇧L' : 'Ctrl+Shift+L',
        run: pair
      });
    return commands;
  });
  function allChats() {
    local = false;
    filter = 'All';
    zone = 'input';
    highlighted = undefined;
    preview = null;
    void tick().then(() => input?.focus());
  }
  $effect(() => {
    if (!palette.open || !palette.context?.project) return;
    let active = true;
    branches = [];
    void get<{ chats: ReturningChat[] }>('/api/projects?returning')
      .then((data) => {
        if (active) branches = data.chats.filter((c) => c.branch);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  });

  /**
   * Ask or jump (Command K): one box that finds as you type, takes you to any screen or chat by
   * name, or starts a chat with whatever you typed. The fastest way to anything, without leaving
   * the keyboard. It must feel instant: it opens in about a tenth of a second from just above its
   * resting place, and one highlight slides between rows under the arrow keys (rows are all 36 px).
   *
   * What it finds comes from `/api/find`, on this computer: files, pages, messages, mail, list items,
   * people and Memory, grouped. A list item, a person or a Memory line opens its place in Uuli; a
   * file, a page, a message or a mail opens a preview here, with a file manager link for a file and the
   * page's own link, opened in the browser only by a click. "Ask Uuli" is always the last row.
   */
  interface Result {
    id: string;
    icon: IconName;
    label: string;
    hint?: string;
    keys?: string;
    /** A date beside the hint. */
    when?: string;
    /** The heading of the group this row starts. */
    project?: Project;
    heading?: string;
    /** Pressing it opens a preview in the box, so the box stays open. */
    stays?: true;
    run: () => unknown;
  }

  const ICON: Record<FindKind, IconName> = {
    file: 'file',
    page: 'globe',
    message: 'message',
    mail: 'mail',
    item: 'list',
    person: 'people',
    memory: 'memory'
  };

  /** How long typing rests before the box searches. */
  const REST_MS = 90;

  const searchOnly = $derived(!watch.view || !!watch.view.chatSetup);
  let text = $state('');
  let highlighted = $state<string>();
  let agents = $state.raw<PaletteAgent[]>([]);
  onMount(() => {
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      const list = await get<PaletteAgent[]>('/api/agents/faces?palette').catch(() => null);
      if (current === revision && list) agents = list;
    }
    void refresh();
    window.addEventListener('uuli:agents-changed', refresh);
    return () => {
      revision++;
      window.removeEventListener('uuli:agents-changed', refresh);
    };
  });
  const tree = $derived(folderTree(folders.list));
  const paths = $derived(new Map(tree.map(({ f, path }) => [f.id, path])));
  function openChat(id: string) {
    if (!grid.openChat?.(id, 'selected')) return goto('/chats/' + encodeURIComponent(id));
  }
  async function reveal(folder: string) {
    if (location.pathname === '/settings' || location.pathname === '/projects') await goto('/home');
    palette.folder = folder;
  }
  let input = $state<HTMLInputElement | undefined>();
  let found = $state.raw<FindAnswer | null>(null);
  let searchFailed = $state(false);
  /** A file, page, message or mail opened in the box. */
  let preview = $state.raw<FindHit | null>(null);
  let previewBox = $state<HTMLElement | undefined>();
  let listBox = $state<HTMLElement | undefined>();

  // Search as you type, after a short rest; an answer that arrives after newer words is dropped.
  $effect(() => {
    const q = text.trim().slice(0, 200);
    searchFailed = false;
    found = null;
    if (!palette.open || !source || !findable(q)) return;
    const params = new URLSearchParams({ q });
    if (source !== 'all') params.set('filter', source);
    const ctl = new AbortController();
    const wait = setTimeout(async () => {
      const r = await fetch(`/api/find?${params}`, { signal: ctl.signal }).catch(() => null);
      const answer = r?.ok ? ((await r.json().catch(() => null)) as FindAnswer | null) : null;
      if (ctl.signal.aborted) return;
      found = answer;
      searchFailed = !answer;
    }, REST_MS);
    return () => {
      clearTimeout(wait);
      ctl.abort();
    };
  });

  /** One found thing as a row. */
  function hitRow(h: FindHit, heading?: string): Result {
    return {
      id: `${h.kind}-${h.id}`,
      icon: ICON[h.kind],
      label: h.title,
      hint: h.hint,
      when: h.at ? shortWhen(h.at) : undefined,
      heading,
      ...(h.href ? {} : { stays: true as const }),
      run: () => openHit(h)
    };
  }

  // Only explicit navigation and create commands are shared across screens.
  // Never promote repository commands to app-wide shortcuts.
  function destinations(q: string): Command[] {
    const rows: Command[] = [];
    if (!searchOnly)
      rows.push({
        id: 'new',
        icon: 'plus',
        label: 'New chat',
        keys: platform.shortcut.label('N'),
        run: () => {
          palette.newChat = true;
        }
      });
    const overview = palette.projectActions;
    if (overview)
      rows.push({
        id: 'project-actions',
        label: 'Project actions',
        icon: 'branch',
        hint: overview.name,
        run: overview.open
      });
    rows.push(
      { id: 'new-project', label: 'New project', icon: 'plus', run: () => goto('/projects?new=1') },
      { id: 'add-task', label: 'Add task', icon: 'plus', run: () => goto('/list?add=1') }
    );
    for (const p of [projectPlace, ...placesFor(platform.words.system)]) {
      const word = p.words.find((w) => w.includes(q));
      if (!q || word || p.label.toLowerCase().includes(q))
        rows.push({
          id: p.href,
          icon: p.icon,
          label: p.label,
          words: word,
          run: () => goto(p.href)
        });
    }
    return q ? ranked(rows, q) : rows;
  }

  const results = $derived.by<Result[]>(() => {
    const q = text.trim().toLowerCase();
    const has = (s: string) => !q || s.toLowerCase().includes(q);
    const out: Result[] = [];
    if (!palette.open) return out;
    const answered = found?.q === text.trim().slice(0, 200) ? found : null;
    if (filter !== 'All') {
      if (filter === 'Chats') {
        const rows = q
          ? paletteChats(chats.list, q, new Map(), true).titles
          : chats.list.filter((c) => !c.archived_at);
        showChats(rows, 'Chats');
      } else if (filter === 'Folders') showFolders();
      else if (filter === 'Projects') showProjects();
      else if (answered) {
        if (filter === 'Messages') {
          const byId = new Map(chats.list.map((c) => [c.id, c]));
          for (const hit of answered.chats ?? []) {
            const chat = byId.get(hit.id);
            if (!chat) continue;
            out.push({
              id: 'chat-' + chat.id,
              icon: 'chat-bubble',
              label: !chat.private && hit.snippet ? hit.snippet : chat.title,
              hint: !chat.private && hit.snippet ? chat.title : undefined,
              heading: out.length ? undefined : 'In chats',
              run: () => openChat(chat.id)
            });
          }
        }
        const kind = filter === 'Tasks' ? 'item' : 'message';
        answered.groups
          .find((group) => group.kind === kind)
          ?.hits.forEach((h, i) => out.push(hitRow(h, i ? undefined : FIND_HEADING[kind])));
      }
      return out;
    }
    const nav = destinations(q);
    if (scope) {
      if (!q) {
        for (const { heading, rows } of chatGroups(scope.rows, nav))
          rows.forEach((row, i) => out.push(i ? row : { ...row, heading }));
        out.push(...common);
        return out;
      }
      const commands: Command[] = [...nav, ...scope.rows, ...common];
      if (scope.project)
        for (const c of branches) {
          if (c.branch)
            commands.push({
              id: 'branch-' + c.id,
              label: c.branch,
              hint: c.title,
              words: c.title,
              icon: 'branch',
              run: () => openChat(c.id)
            });
        }
      for (const a of agents) {
        const query = new URLSearchParams({ agent: a.id });
        if (a.folderId) query.set('folder', a.folderId);
        commands.push({
          id: 'agent-' + a.id,
          label: a.name,
          words: a.role,
          hint: a.role || 'Agent',
          icon: 'people',
          run: () => goto('/agents?' + query)
        });
      }
      out.push(...commandMatches(commands, q).slice(0, 60));
      // Only match already-visible titles here. Broader searches require going up a level.
      showProjects();
      showChats(
        paletteChats(
          chats.list.filter((c) => !c.private && !c.archived_at),
          q,
          new Map()
        ).titles,
        'Chats'
      );
      showSettings();
      out.push({
        id: 'all',
        label: 'Search everywhere for “' + text.trim() + '”',
        icon: 'search',
        stays: true,
        run: allChats
      });
      return out;
    }
    if (!q) {
      showChats(chats.list.filter((c) => !c.archived_at).slice(0, 4), 'Recent chats');
      projects.projects.slice(0, 3).forEach((p, i) =>
        out.push({
          id: 'project-' + p.id,
          icon: 'box',
          project: p,
          label: p.name,
          heading: i === 0 ? 'Projects' : undefined,
          hint: p.path,
          run: () => goto(projectHref(p.id))
        })
      );
    }
    if (q) {
      const context =
        palette.context?.rows.filter((r) => ['project-actions', 'open-diffs'].includes(r.id)) ?? [];
      out.push(...ranked([...nav, ...context, ...common], q));
    }
    const saidIn = new Map((answered?.chats ?? []).map((c) => [c.id, c.snippet]));
    const matching = q ? paletteChats(chats.list, q, saidIn) : undefined;
    function showChats(
      rows: typeof chats.list,
      label: string,
      snippets?: ReadonlyMap<string, string | undefined>
    ) {
      rows.forEach((c, i) =>
        out.push({
          id: 'chat-' + c.id,
          icon: c.archived_at ? 'archive' : 'chat-bubble',
          label: c.title || 'New chat',
          heading: i === 0 ? label : undefined,
          hint: paletteChatHint(c, q, paths, snippets),
          run: () => openChat(c.id)
        })
      );
    }
    function showProjects() {
      projects.projects
        .filter((p) => has(p.name) || has(p.path) || Number.isFinite(matchScore(p.name, q)))
        .slice(0, filter === 'Projects' ? undefined : 5)
        .forEach((p, i) =>
          out.push({
            id: 'project-' + p.id,
            icon: 'box',
            project: p,
            label: p.name,
            heading: i === 0 ? 'Projects' : undefined,
            hint: p.path,
            run: () => goto(projectHref(p.id))
          })
        );
    }
    function showFolders() {
      tree
        .filter(({ f }) => has(f.name))
        .slice(0, filter === 'Folders' ? undefined : 5)
        .forEach(({ f }, i) =>
          out.push({
            id: 'folder-' + f.id,
            icon: 'chat-folder',
            label: f.name,
            heading: i === 0 ? 'Folders' : undefined,
            hint: f.parent_id ? paths.get(f.parent_id) : undefined,
            run: () => reveal(f.id)
          })
        );
    }
    if (matching) {
      showProjects();
      showChats(matching.titles, 'Chats', saidIn);
      showFolders();
      agents
        .filter((a) => has(a.role) || Number.isFinite(matchScore(a.name, q)))
        .slice(0, 5)
        .forEach((a, i) => {
          const query = new URLSearchParams({ agent: a.id });
          if (a.folderId) query.set('folder', a.folderId);
          out.push({
            id: 'agent-' + a.id,
            icon: 'people',
            label: a.name,
            heading: i === 0 ? 'Agents' : undefined,
            hint: [a.role, a.folderId && paths.get(a.folderId)].filter(Boolean).join(' · '),
            run: () => goto('/agents?' + query)
          });
        });
    }
    if (!q) nav.forEach((row, i) => out.push(i ? row : { ...row, heading: 'Go to' }));
    function showSettings() {
      if (q.length >= 3)
        for (const item of findSettings(
          q,
          import.meta.env.DEV,
          platform.os,
          platform.macDesktop
        ).slice(0, 3)) {
          out.push({
            id: 'setting-' + item.id,
            icon: sectionFor(item.section)[2],
            label: item.title,
            hint: 'Settings',
            run: () => goto('/settings#' + item.id)
          });
        }
    }
    showSettings();
    const v = watch.view;
    if (v?.on && !v.paused && has('take a breather pause'))
      out.push({
        id: 'breather',
        icon: 'pause',
        label: 'Take a breather for 30 minutes',
        run: () => {
          return setWatch({ action: 'pause', minutes: 30 });
        }
      });
    if (v?.paused && has("i'm back resume"))
      out.push({
        id: 'back',
        icon: 'play',
        label: "I'm back: note my day again",
        run: () => {
          return setWatch({ action: 'resume' });
        }
      });
    if (!q) out.push(...common);
    if (matching) showChats(matching.body, 'In chats', saidIn);
    for (const group of answered?.groups ?? []) {
      group.hits
        .slice(0, 4)
        .forEach((h, i) => out.push(hitRow(h, i === 0 ? FIND_HEADING[group.kind] : undefined)));
    }
    if (q && !searchOnly)
      out.push({
        id: 'ask',
        icon: 'sparkle',
        label: `Ask Uuli: “${text.trim()}”`,
        hint: 'New chat',
        run: () => startChat(text.trim())
      });
    return out;
  });

  const restAt = $derived(paletteDefault(text, results));
  const loading = $derived(!!source && findable(text) && !searchFailed && !found);
  const emptyMessage = $derived(
    source && !findable(text)
      ? 'Type at least two characters to search.'
      : searchFailed
        ? 'Search is unavailable. Try again.'
        : loading
          ? 'Searching…'
          : filter === 'All'
            ? 'No matches on this computer.'
            : 'No matching ' + filter.toLowerCase() + '.'
  );

  const at = $derived.by(() => {
    if (zone === 'filters') return -1;
    const index = highlighted ? results.findIndex((r) => r.id === highlighted) : -1;
    return index < 0 ? restAt : index;
  });
  // Pin synchronous hits and deliberate navigation while the local search catches up.
  $effect(() => {
    if (!palette.open || scope || !text.trim() || highlighted) return;
    const first = results[restAt];
    if (first && first.id !== 'ask') highlighted = first.id;
  });

  // Reset the prior query before rendering the newly opened search scope.
  $effect.pre(() => {
    if (palette.open) {
      filter = 'All';
      zone = 'input';
      highlighted = undefined;
      void refreshProjects();
      local = palette.query === undefined && untrack(() => !!palette.context);
      text = palette.query ?? '';
      found = null;
      preview = null;
      void tick().then(() => input?.focus());
    }
  });

  // The highlight sits under the row it marks: a group's heading moves the rows below it down.
  let top = $state(0);
  $effect(() => {
    const r = results[at];
    if (!r || !listBox) return;
    void tick().then(() => {
      const el = listBox?.querySelector<HTMLElement>(`[data-row="${CSS.escape(r.id)}"]`);
      if (!el) return;
      top = el.offsetTop;
      el.scrollIntoView({ block: 'nearest' });
    });
  });

  function close() {
    palette.open = false;
    palette.query = undefined;
  }

  function pick(r: Result | undefined) {
    if (!r) return;
    if (!r.stays) close();
    void r.run();
  }

  /** A list item, a person or a Memory line goes to its place; the rest open a preview here. */
  async function openHit(h: FindHit) {
    if (h.href) return goto(h.href);
    preview = h;
    await tick();
    previewBox?.querySelector<HTMLElement>('[data-acts] :is(button, a)')?.focus();
  }

  function back() {
    preview = null;
    void tick().then(() => input?.focus());
  }

  async function showInFinder(file: string) {
    const r = await fetch('/api/find/finder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file })
    }).catch(() => null);
    const said = r?.ok ? ((await r.json()) as { ok: boolean; said?: string }) : null;
    if (said?.ok) close();
    else toast(said?.said ?? `${platform.words.fileManager} did not open.`);
  }

  function askAbout(h: FindHit) {
    close();
    void startChat(findQuestion(h));
  }

  function chooseFilter(next: Filter) {
    filter = next;
    zone = 'filters';
    highlighted = undefined;
    if (listBox) listBox.scrollTop = 0;
    const button = filterRow?.querySelectorAll('button')[filters.indexOf(next)];
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function key(e: KeyboardEvent) {
    if (!palette.open) return;
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    const editable =
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      (e.target instanceof HTMLElement && e.target.isContentEditable);
    const inFilters = filterRow?.contains(e.target as Node);
    if (!preview && inFilters) {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const rtl = getComputedStyle(filterRow!).direction === 'rtl';
        const step = (e.key === 'ArrowRight') !== rtl ? 1 : -1;
        const index =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? filters.length - 1
              : (filters.indexOf(filter) + step + filters.length) % filters.length;
        chooseFilter(filters[index]);
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key.length === 1 || e.key === 'Backspace')) {
        input?.focus();
        return;
      }
    }
    if (scope && !preview && backToSearch(e, text)) {
      e.preventDefault();
      allChats();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const dialog = e.currentTarget as HTMLElement;
      const stops = Array.from(
        dialog.querySelectorAll<HTMLElement>('input, textarea, button, a[href], [tabindex]')
      ).filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
      const from = stops.indexOf(document.activeElement as HTMLElement);
      const next = from < 0 ? 0 : (from + (e.shiftKey ? -1 : 1) + stops.length) % stops.length;
      (stops[next] ?? input)?.focus();
      return;
    }
    if (
      e.key === 'Escape' ||
      (preview && !editable && (e.key === 'Backspace' || e.key === 'ArrowLeft'))
    ) {
      e.preventDefault();
      if (preview) back();
      else close();
      return;
    }
    if (!editable && e.key === 'Backspace') e.preventDefault();
    if (platform.shortcut.held(e) && ['k', 'n', '[', ']'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'k') close();
      return;
    }
    if (preview) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      const inList = zone === 'list';
      if ((down && !inFilters && !inList) || (!down && inList && at <= 0)) {
        chooseFilter(filter);
        return;
      }
      if ((!down && inFilters) || (down && inList && at === results.length - 1)) {
        highlighted = undefined;
        input?.focus();
        zone = 'input';
        return;
      }
      const next = inList ? at + (down ? 1 : -1) : down ? 0 : results.length - 1;
      if (!results[next] && !loading) return;
      input?.focus();
      zone = 'list';
      highlighted = results[next]?.id;
    } else if (e.key === 'Enter' && e.target === input) {
      e.preventDefault();
      pick(results[at]);
    }
  }
</script>

{#if palette.open}
  <div
    class="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[14vh]"
    transition:fade={{ duration: ms(120) }}
  >
    <button
      type="button"
      class="bg-surface-window/70 absolute inset-0 cursor-default"
      aria-label="Close"
      tabindex="-1"
      onclick={close}
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-label={searchOnly
        ? 'Find something or jump to a screen'
        : 'Ask Uuli, find something, or jump to a screen'}
      tabindex="-1"
      class="bg-surface-card border-border-control shadow-3 relative flex w-full max-h-[82vh] max-w-[40rem] flex-col overflow-hidden rounded-16 border"
      in:fly={{ y: -8, duration: ms(140) }}
      out:scale={{ start: 0.98, duration: ms(90) }}
      onkeydown={key}
    >
      {#if local && palette.context}
        <CommandPalette label={palette.context.label} back={allChats} />
      {/if}
      <div class="border-border-subtle flex items-center gap-3 border-b px-4">
        <Icon name="search" class="text-content-muted" />
        <input
          bind:this={input}
          bind:value={text}
          role="combobox"
          aria-expanded={!preview}
          aria-controls="palette-results"
          aria-activedescendant={!preview && results[at] ? `palette-${results[at].id}` : undefined}
          aria-label={searchOnly
            ? 'Find something or jump to a screen'
            : 'Ask Uuli, find something, or jump to a screen'}
          placeholder={filter !== 'All'
            ? 'Search ' + filter.toLowerCase()
            : scope
              ? 'Find a command, chat, project or setting'
              : searchOnly
                ? 'Search on this computer'
                : 'Find a chat, project or command'}
          class="text-reading placeholder:text-content-muted h-13 min-w-0 flex-1 bg-transparent outline-none"
          onfocus={() => (zone = 'input')}
          onpointerdown={() => (zone = 'input')}
          oninput={() => {
            zone = 'input';
            highlighted = undefined;
            preview = null;
          }}
        />
      </div>
      {#if preview}
        {const p = $derived(preview)}
        <div bind:this={previewBox} class="flex max-h-[26rem] flex-col gap-3 overflow-y-auto p-4">
          <div class="flex items-center gap-2">
            <Button variant="quiet" size="sm" onclick={back}>
              <Icon name="chevron-right" size={14} class="rotate-180 rtl:rotate-0" />
              Back
            </Button>
            <span class="text-content-muted text-caption">{FIND_HEADING[p.kind]}</span>
          </div>
          <div class="flex flex-col gap-1">
            <h2 class="text-body text-content-primary font-semibold break-words">{p.title}</h2>
            {#if p.hint || p.at}
              <p class="text-content-muted text-small">
                {[p.hint, p.at ? shortWhen(p.at) : null].filter(Boolean).join(' · ')}
              </p>
            {/if}
            {#if p.where}
              <p class="text-content-secondary text-small break-all">{p.where}</p>
            {/if}
            {#if p.url}
              <p class="text-content-secondary text-small break-all">{p.url}</p>
            {/if}
          </div>
          {#if p.text && p.text !== p.title}
            <p
              class="bg-surface-inset text-content-secondary text-small rounded-10 px-3 py-2.5 whitespace-pre-wrap"
            >
              {p.text}
            </p>
          {/if}
          <div data-acts class="flex flex-wrap items-center gap-2">
            {#if p.file}
              {const file = $derived(p.file)}
              <Button variant="secondary" size="sm" onclick={() => showInFinder(file)}>
                <Icon name="chat-folder" size={14} />
                Show in {platform.words.fileManager}
              </Button>
            {/if}
            {#if p.url}
              <a
                href={p.url}
                target="_blank"
                rel="noopener noreferrer"
                class="pressable border-border-control text-action-secondary-label hover:bg-surface-card-hover hover:border-border-strong text-small inline-flex h-7 items-center gap-1.5 rounded-8 border px-2.5 font-medium"
              >
                <Icon name="external" size={14} />
                Open the page
              </a>
            {/if}
            {#if !searchOnly}<Button variant="quiet" size="sm" onclick={() => askAbout(p)}>
                <Icon name="sparkle" size={14} />
                Ask Uuli about it
              </Button>{/if}
          </div>
        </div>
      {:else}
        <div
          bind:this={filterRow}
          role="radiogroup"
          aria-label="Search filters"
          aria-orientation="horizontal"
          class="border-border-subtle flex shrink-0 items-center gap-1 overflow-x-auto border-b px-3 py-2"
        >
          {#each filters as name}
            <button
              type="button"
              role="radio"
              aria-checked={filter === name}
              aria-controls="palette-results"
              tabindex={filter === name ? 0 : -1}
              class="text-small h-8 shrink-0 rounded-8 px-3 font-medium focus-visible:outline-2 focus-visible:outline-focus-ring {filter ===
              name
                ? 'bg-accent-surface text-accent-label'
                : 'text-content-secondary hover:bg-accent-surface hover:text-content-link'}"
              onfocus={() => (zone = 'filters')}
              onclick={() => chooseFilter(name)}
            >
              {name}
            </button>
          {/each}
        </div>
        <ul
          id="palette-results"
          role="listbox"
          bind:this={listBox}
          class="relative flex flex-col overflow-y-auto p-1.5 {scope && !text.trim()
            ? 'max-h-[24.75rem]'
            : 'max-h-[26rem]'}"
        >
          {#if at >= 0}
            <li
              role="presentation"
              class="bg-surface-card-hover ease-out-soft pointer-events-none absolute inset-x-1.5 top-0 h-9 rounded-8 transition-[translate] duration-[calc(var(--motion-fast)*0.6)]"
              style:translate="0 {top}px"
              aria-hidden="true"
            ></li>
          {/if}
          {#if restAt < 0}
            <li
              role="presentation"
              class="text-content-muted text-small px-3 py-2"
              aria-live="polite"
            >
              {emptyMessage}
            </li>
          {/if}
          {#each results as r, i (r.id)}
            {#if r.heading}
              <li
                role="presentation"
                class="text-content-muted text-caption shrink-0 px-2.5 pt-2.5 pb-1 font-medium"
              >
                {r.heading}
              </li>
            {/if}
            <li
              id="palette-{r.id}"
              data-row={r.id}
              role="option"
              aria-selected={i === at}
              class="text-body hover:bg-surface-card-hover relative flex h-9 shrink-0 cursor-default items-center gap-3 rounded-8 px-2.5 {i ===
              at
                ? 'text-content-primary'
                : 'text-content-secondary'}"
              onpointermove={() => {
                // Moving the pointer over a search result must not arm a new chat.
                if (r.id === 'ask' && restAt !== i) return;
                highlighted = r.id;
              }}
              onclick={() => pick(r)}
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  pick(r);
                }
              }}
            >
              {#if r.project}<ProjectIcon
                  name={r.project.name}
                  icon={r.project.icon || r.project.repoIcon}
                  size={20}
                />{:else}<Icon
                  name={r.icon}
                  size={16}
                  class={i === at ? 'text-accent-label' : ''}
                />{/if}
              <span class="min-w-0 flex-1 truncate">{r.label}</span>
              {#if r.keys}
                <kbd
                  class="rounded-6 border border-border-subtle bg-surface-inset px-1.5 py-0.5 font-sans text-caption text-content-secondary"
                >
                  {r.keys}
                </kbd>
              {/if}
              {#if r.hint}
                <span class="text-content-muted text-caption max-w-[11rem] shrink-0 truncate">
                  {r.hint}
                </span>
              {/if}
              {#if r.when}
                <span class="text-content-muted text-caption shrink-0 tabular-nums">{r.when}</span>
              {/if}
            </li>
          {/each}
        </ul>
        <div
          class="flex items-center gap-2 px-4 py-2 text-caption text-content-muted border-t border-border-subtle"
        >
          <span>↑ ↓ Navigate</span><span>← → Filter</span><span>↵ Select</span>
          <span class="ms-auto">Esc Close</span>
        </div>
      {/if}
    </div>
  </div>
{/if}
