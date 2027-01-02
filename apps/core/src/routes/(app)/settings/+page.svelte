<script lang="ts">
  import { refreshWatch } from '#lib/shell/watch.svelte.ts';
  import { page } from '$app/state';
  import { goto, afterNavigate } from '$app/navigation';
  import {
    CATEGORY_WORDS,
    availableSetting,
    findSettings,
    highlighted,
    sectionFor,
    settingGroup,
    settingsFor
  } from '#lib/settings/catalog.ts';
  import Diagnostics from '#lib/settings/Diagnostics.svelte';
  import Overview from '#lib/settings/Overview.svelte';
  import { AGENT_CONTEXT } from '#lib/agent-context.ts';
  import ProviderInstall from '#lib/flow/ProviderInstall.svelte';
  import SignInCommand from '#lib/flow/SignInCommand.svelte';
  import SignInProgress from '#lib/flow/SignInProgress.svelte';
  import { ProviderConnection } from '#lib/flow/provider-connection.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import type { AgentChoice, DetectedAgent, Guardrail, ReaderGroup } from '@uuli/contract';
  import { getAbortSignal, tick, onDestroy } from 'svelte';
  import { flip } from 'svelte/animate';
  import { api, READ_FAILED, saveRule, type WelcomeAgent } from '#lib/api.ts';
  import Background from '#lib/settings/Background.svelte';
  import Updates from '#lib/settings/Updates.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { FLIP, land, leave, settle } from '#lib/ui/motion.ts';

  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import CollectionSettings from '#lib/settings/CollectionSettings.svelte';
  import Notices from '#lib/settings/Notices.svelte';
  import VoiceSettings from '#lib/settings/VoiceSettings.svelte';
  import Microphone from '#lib/voice/Microphone.svelte';
  import DictationModels from '#lib/settings/DictationModels.svelte';
  import Vocabulary from '#lib/settings/Vocabulary.svelte';
  import Setup from '#lib/flow/Setup.svelte';
  import ChatPreview from '#lib/settings/ChatPreview.svelte';
  import AppPermissions from '#lib/settings/AppPermissions.svelte';
  import LiveReads from '#lib/settings/LiveReads.svelte';
  import AgentConcurrency from '#lib/settings/AgentConcurrency.svelte';
  import DeveloperTools from '#lib/settings/DeveloperTools.svelte';
  import HostPicker from '#lib/chats/HostPicker.svelte';
  import LiveWrites from '#lib/settings/LiveWrites.svelte';
  import Credentials from '#lib/settings/Credentials.svelte';
  import LiveInstalls from '#lib/settings/LiveInstalls.svelte';
  import LiveCalendar from '#lib/settings/LiveCalendar.svelte';
  import FloatingHud from '#lib/settings/FloatingHud.svelte';
  import HeadsUpDisplay from '#lib/settings/HeadsUpDisplay.svelte';
  import PillSees from '#lib/settings/PillSees.svelte';
  import AnswersWith from '#lib/settings/AnswersWith.svelte';
  import AiKnowsNames from '#lib/settings/AiKnowsNames.svelte';
  import AiSeesList from '#lib/settings/AiSeesList.svelte';
  import ProfileGrants from '#lib/settings/ProfileGrants.svelte';
  let profileRevision = $state(0);
  import AiAccess from '#lib/settings/AiAccess.svelte';
  import Vault from '#lib/settings/Vault.svelte';
  import YourData from '#lib/settings/YourData.svelte';
  import Reactions from '#lib/settings/Reactions.svelte';
  import Slipping from '#lib/settings/Slipping.svelte';
  import ChatDebug from '#lib/settings/ChatDebug.svelte';
  import ReadChoices from '#lib/settings/ReadChoices.svelte';
  import ReadSources from '#lib/settings/ReadSources.svelte';
  import FolderModes from '#lib/settings/FolderModes.svelte';
  import KeptPrivate from '#lib/settings/KeptPrivate.svelte';
  import RuleReaders from '#lib/settings/RuleReaders.svelte';
  import AcpProviders from '#lib/settings/AcpProviders.svelte';
  import OwnSetup from '#lib/settings/OwnSetup.svelte';
  import WhatLeft from '#lib/settings/WhatLeft.svelte';
  import WhatUuliLearns from '#lib/settings/WhatUuliLearns.svelte';
  import WhatChanged from '#lib/settings/WhatChanged.svelte';
  import WritingStudy from '#lib/settings/WritingStudy.svelte';

  /** The computer's own words: "this Mac", "this PC". */
  const connection = new ProviderConnection();
  onDestroy(connection.cancel);
  const w = $derived(platform.words);
  const settings = $derived(settingsFor(platform.os));

  let builtins = $state<Guardrail[]>([]);
  let rules = $state<Guardrail[]>([]);
  /** A new rule: its topic, who it is kept from, and who may still know. */
  let phrase = $state('');
  let groups = $state<ReaderGroup[]>(['anyone I write to']);
  let keptFrom = $state('');
  let mayKnow = $state('');
  let adding = $state(false);

  /** The groups a new rule can keep its topic from, a box each. */
  const GROUPS: { key: ReaderGroup; label: string }[] = [
    { key: 'anyone I write to', label: 'Anything written for someone else' },
    { key: 'work', label: 'Work people' },
    { key: 'family', label: 'Family' },
    { key: 'clients', label: 'Clients' },
    { key: 'friends', label: 'Friends' }
  ];

  /** Names typed with commas between, each once. */
  const names = (typed: string): string[] => [
    ...new Set(
      typed
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
    )
  ];
  let agents = $state<DetectedAgent[]>([]);
  let status = $state<
    Record<
      string,
      {
        connected?: boolean;
        keyNote?: boolean;
        busy?: boolean;
        message?: string;
        loginCommand?: string;
      }
    >
  >({});
  /** Set once the AI logins have been looked for, so "none found" is not said too early. */
  let provider = $state<WelcomeAgent>();
  let installing = $state(false);
  let clients = $state<WelcomeAgent[]>([]);
  let privateMode = $state(false);
  let fullText = $state(false);
  let switching = $state(false);
  async function setPrivate(enter: boolean) {
    if (switching) return;
    switching = true;
    try {
      const res = await fetch('/api/private-mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(enter ? { enterPrivate: true } : { leavePrivate: true })
      });
      if (!res.ok) throw Error();
      privateMode = enter;
      void refreshWatch();
      profileRevision++;
      if (enter) {
        connection.cancel();
        saved = undefined;
        savedLogin = null;
        status = {};
        toast('Private mode is on. AI sharing has stopped.');
      } else await loadClients();
    } catch {
      toast('Could not change your mode. Try again.');
    } finally {
      switching = false;
    }
  }
  let agentsLoaded = $state(false);
  let liveReads = $state(true);
  /** The AI Uuli answers with, as stored when the logins were looked for. */
  let saved = $state<AgentChoice | undefined>();
  let savedLogin = $state<string | null>(null);

  let query = $state('');
  let search: HTMLInputElement;
  let panel: HTMLElement;
  let content: HTMLElement;
  let tail: HTMLElement;
  const destination = $derived(page.url.hash.slice(1));
  const topic = $derived(sectionFor(destination));
  const section = $derived(topic[0]);
  const direct = $derived(
    findSettings(query, import.meta.env.DEV, platform.os, platform.projectDesktop)
  );
  const searchText = $derived(query.trim());
  const useMeaning = $derived(
    !direct.length &&
      searchText.length >= 4 &&
      searchText.length <= 256 &&
      /[\p{L}\p{N}]/u.test(searchText)
  );
  let suggestions = $state<{ searchText: string; rows: typeof settings }>();
  const related = $derived(
    useMeaning && suggestions?.searchText === searchText ? suggestions.rows : undefined
  );
  const searching = $derived(useMeaning && !related);

  $effect(() => {
    if (!useMeaning) return;
    const text = searchText;
    const os = platform.os;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let rows: typeof settings = [];
      try {
        const response = await fetch('/api/settings/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: text }),
          signal: controller.signal
        });
        if (response.ok) {
          const { ids }: { ids: string[] } = await response.json();
          rows = ids
            .filter((id) => availableSetting(id, import.meta.env.DEV, os, platform.projectDesktop))
            .flatMap((id) => settingsFor(os).filter((row) => row.id === id));
        }
      } catch {
        // Local search is optional while the model is loading.
      }
      if (!controller.signal.aborted) suggestions = { searchText: text, rows };
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  // Keep each group together in the same order as its strongest match.
  const results = $derived.by(() => {
    const groups = new Map<string, typeof settings>();
    for (const item of related ?? direct) {
      const group = settingGroup(item, platform.os);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(item);
    }
    return [...groups.values()].flat();
  });
  let revisit = $state(0);
  let selected = $state(0);
  let failed = $state(false);
  $effect(() => settle());
  afterNavigate(() => {
    query = '';
    selected = 0;
  });
  let screen: AbortSignal;
  $effect(() => {
    screen = getAbortSignal();
    failed = false;
    if (section === 'connect') void loadClients();
    if (section === 'privacy') void load();
  });
  function choose(id: string) {
    query = '';
    if (id === destination) revisit++;
    else void goto('/settings#' + id, { reset: false });
  }

  $effect(() => {
    const id = destination;
    revisit;
    const item = settings.find((row) => row.id === id);
    const fallback = section === 'connect' && privateMode ? 'private-mode' : item?.parent;
    const controller = new AbortController();
    let active = true;
    let observer: MutationObserver | undefined;
    let target: HTMLElement | undefined;
    let resize: ResizeObserver | undefined;

    // Account cards and other saved settings can resize the page after navigation.
    // Stop following the result when the person moves on.
    function stopFollowing() {
      target?.removeAttribute('data-setting-match');
      resize?.disconnect();
      observer?.disconnect();
    }

    function center() {
      if (!target || document.activeElement !== target) return;
      const rect = target.getBoundingClientRect();
      const view = panel.getBoundingClientRect();
      if (!item?.parent) {
        const top = rect.top - content.getBoundingClientRect().top - 24;
        tail.style.blockSize =
          Math.max(0, Math.ceil(top + panel.clientHeight - content.offsetHeight)) + 'px';
        panel.scrollTop = top;
        return;
      }
      const gap = view.height - rect.height;
      panel.scrollTop += rect.top - view.top - (gap < view.height * 0.3 ? 16 : gap / 2);
    }

    function show(anchor: string) {
      const el = document.getElementById(anchor);
      if (!el || !panel.contains(el)) return false;
      for (let node: HTMLElement | null = el; node && node !== panel; node = node.parentElement) {
        if (node instanceof HTMLDetailsElement) node.open = true;
      }
      const fold = anchor === 'choices' && el.querySelector('details');
      if (fold) fold.open = true;
      target = el;
      if (!el.hasAttribute('tabindex') && el.tabIndex < 0) el.tabIndex = -1;
      target.focus({ preventScroll: true });
      center();
      resize?.disconnect();
      resize = new ResizeObserver(center);
      resize.observe(content);
      resize.observe(panel);
      el.addEventListener('blur', stopFollowing, { once: true });
      return true;
    }

    void tick().then(() => {
      if (!active) return;
      tail.style.blockSize = '0px';
      panel.scrollTop = 0;
      for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
        panel.addEventListener(event, stopFollowing, { signal: controller.signal, passive: true });
      }
      if (!item || show(id)) return;
      // Some controls arrive with the saved preferences, or need a parent switch first.
      if (fallback) show(fallback);
      observer = new MutationObserver(() => {
        if ((target && document.activeElement !== target) || show(id)) observer?.disconnect();
      });
      observer.observe(panel, { childList: true, subtree: true });
    });
    return () => {
      active = false;
      stopFollowing();
      controller.abort();
      target?.removeEventListener('blur', stopFollowing);
    };
  });
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      query = '';
      return;
    }
    if (!query.trim() || !results.length) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      choose(results[selected].id);
      return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    selected = (selected + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length;
    document.getElementById('result-' + selected)?.scrollIntoView({ block: 'nearest' });
  }

  /** "Money: banks, bills" as a name and what it covers. */
  function category(g: Guardrail): { name: string; covers: string } {
    return nameAndCovers(CATEGORY_WORDS[g.category ?? ''] ?? g.phrase);
  }

  /** A category's short name ("Money"), for what a request held back. */
  const heldName = (c: string) => nameAndCovers(CATEGORY_WORDS[c] ?? c).name;

  function nameAndCovers(words: string): { name: string; covers: string } {
    const i = words.indexOf(': ');
    if (i < 0) return { name: words, covers: '' };
    const rest = words.slice(i + 2);
    return { name: words.slice(0, i), covers: rest[0].toUpperCase() + rest.slice(1) };
  }

  async function load() {
    if (section !== 'privacy') return;
    const signal = screen;
    failed = false;
    try {
      const g = await api.guardrails(signal);
      if (signal.aborted) return;
      builtins = g.builtins;
      rules = g.rules;
    } catch {
      if (!signal.aborted) failed = true;
    }
  }

  async function loadClients() {
    if (section !== 'connect') return;
    const signal = screen;
    failed = false;
    try {
      const s = await api.sources(signal);
      if (signal.aborted) return;
      privateMode = s.saved?.privateMode === true;
      if (privateMode) {
        agentsLoaded = true;
        return;
      }
      agents = s.agents.filter((a) => a.path);
      saved = s.saved?.agent;
      savedLogin = s.savedLogin;
      const detected = await api.detectedAgents(signal);
      if (signal.aborted) return;
      clients = detected.filter((a) => a.install || (a.path && a.profiles.length));
      for (const client of clients) {
        const agent = agents.find((a) => a.cli === client.cli);
        for (const profile of client.profiles)
          profile.account = agent?.profiles.find((p) => p.dir === profile.dir)?.account ?? null;
      }
      // Keep first-time logins on the setup card until there is a usable profile.
      if (platform.os === 'linux' || clients.some((a) => a.profiles.some((p) => p.issue))) {
        agents = agents.map((agent) => ({
          ...agent,
          profiles: agent.profiles.filter((p) =>
            clients.some(
              (c) =>
                c.cli === agent.cli &&
                !c.install &&
                c.profiles.some(
                  (q) => q.dir === p.dir && !q.issue && (platform.os !== 'linux' || !q.setup)
                )
            )
          )
        }));
      }
      agentsLoaded = true;
      for (const a of clients)
        for (const p of a.profiles) {
          status[`${a.cli}|${p.dir}`] = {};
          if (!a.install && !p.setup && !p.issue) check(a.cli, p.dir);
        }
    } catch {
      if (!signal.aborted) failed = true;
    }
  }

  /**
   * A Claude login whose settings file still holds Uuli's key asks for Connect again. An
   * answer without `keyInFile` (a server that does not read the file) is no note: the answer is
   * typed as maybe missing it, and the `boolean` return makes passing that on a type error.
   */
  function keyNote(cli: string, r: Partial<Awaited<ReturnType<typeof api.connected>>>): boolean {
    return cli === 'claude' && r.keyInFile === true;
  }

  function check(cli: string, dir: string) {
    const key = `${cli}|${dir}`;
    const before = status[key];
    void api
      .connected(cli, dir)
      .then((r) => {
        if (status[key] !== before) return;
        status[key] = {
          ...status[key],
          message: r.message ?? before?.message,
          loginCommand: r.loginCommand,
          connected: r.connected,
          keyNote: keyNote(cli, r)
        };
      })
      // Not knowing is not a fault to show: the card stays as it is while unknown, with Connect.
      .catch(() => {});
  }

  /** Every save of a rule goes through here, so each one that deleted something says how many. */
  async function save(g: Partial<Guardrail>) {
    const line = await saveRule(g);
    if (line) toast(line);
  }

  /**
   * The switch shows the press at once, and a refused save puts back what is stored. Reading the
   * rules again alone would not move it back: the stored value is the one it showed before.
   */
  async function toggleBuiltin(g: Guardrail, enabled: boolean) {
    g.enabled = enabled;
    if (!(await runSave(() => save({ id: g.id, enabled }), toast))) g.enabled = !enabled;
    await load();
  }

  /** A refused rule says so and keeps what was typed in the boxes, to try again. */
  async function add() {
    if (!phrase.trim()) return;
    adding = true;
    const rule = {
      phrase: phrase.trim(),
      groups,
      people: names(keptFrom),
      except: names(mayKnow)
    };
    if (await runSave(() => save(rule), toast)) {
      phrase = '';
      keptFrom = '';
      mayKnow = '';
      groups = ['anyone I write to'];
    }
    adding = false;
    await load();
  }

  async function remove(id: string) {
    await runSave(() => api.deleteGuardrail(id), toast);
    await load();
  }

  let repairing = $state('');
  async function fixPermissions(cli: WelcomeAgent['cli'], dir: string, revision: string) {
    if (repairing) return;
    repairing = cli + '|' + dir;
    try {
      const result = await api.repairProfile(cli, dir, revision).catch(() => null);
      await loadClients();
      if (result?.ok) {
        profileRevision++;
        window.dispatchEvent(new Event('uuli-chat-models'));
        toast('Folder permissions fixed.');
      } else toast('Uuli couldn’t fix this folder. Check its permissions and try again.');
    } finally {
      repairing = '';
    }
  }

  async function connect(cli: WelcomeAgent['cli'], dir: string) {
    const key = `${cli}|${dir}`;
    status[key] = { ...status[key], busy: true, message: '', loginCommand: undefined };
    const done = await runSave(() => connection.connect(cli, dir), toast);
    status[key] = done
      ? {
          connected: done.value.ok,
          busy: false,
          message: done.value.message,
          loginCommand: done.value.loginCommand
        }
      : { ...status[key], busy: false };
    // Read again, so the note goes only once the settings file no longer holds the key.
    if (done?.value.ok) {
      profileRevision++;
      if (platform.os === 'linux') {
        await loadClients();
        await refreshWatch();
        window.dispatchEvent(new Event('uuli-chat-models'));
      } else check(cli, dir);
    }
  }
  const devProfile = import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV;
</script>

{#snippet heading(title: string, about: string)}
  <div>
    <h2 class="text-heading font-semibold">{title}</h2>
    <p class="text-content-muted text-small mt-0.5 max-w-[38rem]">{about}</p>
  </div>
{/snippet}

{#snippet match(text: string)}
  {#each highlighted(text, query) as part}
    {#if part.hit}<mark class="bg-accent-surface text-accent-label rounded-4">
        {part.text}
      </mark>{:else}{part.text}{/if}
  {/each}
{/snippet}

<div class="flex h-full flex-col">
  <header
    class="border-border-subtle flex shrink-0 justify-center border-b px-6 pt-6 pb-5 max-sm:px-12"
  >
    <div
      class="bg-surface-window border-border-control focus-within:border-accent-label flex h-12 w-full max-w-[36rem] items-center gap-3 rounded-12 border px-4"
    >
      <Icon name="search" class="text-content-secondary" size={20} />
      <input
        id="settings-search"
        bind:this={search}
        bind:value={query}
        oninput={() => (selected = 0)}
        onkeydown={key}
        type="search"
        class="text-body min-w-0 flex-1 bg-transparent outline-none placeholder:text-content-secondary focus-visible:outline-none"
        placeholder="Search settings"
        aria-label="Search settings"
        aria-controls="matches"
        role="combobox"
        aria-expanded={!!query.trim()}
        aria-activedescendant={query.trim() && results.length ? 'result-' + selected : undefined}
      />
      {#if query}<button
          aria-label="Clear search"
          onclick={() => {
            query = '';
            search.focus();
          }}
        >
          <Icon name="x" />
        </button>
      {/if}
    </div>
  </header>
  {#if query.trim()}
    <div class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto max-w-[60rem] px-6 py-8 md:px-9">
        <h1 class="text-heading mb-4 font-semibold" aria-live="polite">
          {searching
            ? 'Searching settings…'
            : related?.length
              ? 'Related settings'
              : results.length
                ? results.length + ' ' + (results.length === 1 ? 'result' : 'results')
                : 'No matching settings'}
        </h1>
        <div
          id="matches"
          role="listbox"
          aria-label="Matching settings"
          class="card divide-border-subtle divide-y overflow-hidden"
        >
          {#each results as r, i (r.id)}
            {const group = $derived(settingGroup(r, platform.os))}
            {#if i === 0 || group !== settingGroup(results[i - 1], platform.os)}
              <div
                role="presentation"
                class="bg-surface-inset text-caption text-content-secondary flex items-center gap-2 px-4 py-2 font-semibold"
              >
                <Icon name={sectionFor(r.section)[2]} size={16} />
                <span>{@render match(group)}</span>
              </div>
            {/if}
            <a
              href="/settings#{r.id}"
              id="result-{i}"
              role="option"
              aria-label={r.title + ', ' + group + '. ' + r.about}
              aria-selected={selected === i}
              onclick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                choose(r.id);
              }}
              class="hover:bg-surface-card-hover flex items-center gap-4 px-4 py-3 {i === selected
                ? 'bg-accent-surface'
                : ''}"
            >
              <span class="flex flex-1 flex-col gap-0.5">
                <strong class="text-body font-semibold">{@render match(r.title)}</strong>
                <span class="text-content-secondary text-small">{@render match(r.about)}</span>
              </span>
              <Icon name="chevron-right" size={16} />
            </a>
          {/each}
        </div>
        {#if !results.length && !searching}<p class="text-content-secondary mt-2">
            Try “writing”, “folders” or “permissions”.
          </p>{/if}
      </div>
    </div>
  {/if}
  <main bind:this={panel} hidden={!!query.trim()} class="min-h-0 flex-1 overflow-y-auto">
    <div
      bind:this={content}
      class="mx-auto flex w-full max-w-[60rem] flex-col gap-7 px-6 pt-8 pb-14 md:px-9"
    >
      <div>
        <h1 class="text-title font-bold">{section === 'overview' ? 'Your settings' : topic[1]}</h1>
        <p class="text-content-secondary text-body mt-1">
          {platform.os === 'linux' && section === 'voice'
            ? 'Choose how Uuli sounds and learn how to dictate in chat.'
            : topic[3] || 'Personalize Uuli and check what’s working on this ' + w.computer + '.'}
        </p>
      </div>
      {#if failed}
        <p role="alert">
          {READ_FAILED}
          <button class="underline" onclick={section === 'privacy' ? load : loadClients}>
            Reload
          </button>
        </p>
      {/if}
      {#if section === 'overview'}
        <Overview />
      {:else if section === 'memory'}
        <section class="grid gap-3">
          {@render heading(
            'Write like me',
            'For example, “Please confirm whether Friday works for you” could become “Friday still good?”'
          )}
          <div id="writing" tabindex="-1" class="card">
            <WritingStudy guideOpen={destination === 'guide'} />
          </div>
        </section>
        <section id="learns" tabindex="-1" class="grid gap-3">
          {@render heading(
            'What Uuli learns',
            'Decide what to keep from your conversations with Uuli.'
          )}
          <WhatUuliLearns />
          <a href="/matters" class="text-status-busy text-small justify-self-start hover:underline">
            Review saved notes in What matters ›
          </a>
        </section>
      {:else if section === 'day'}
        <section class="grid gap-3">
          {@render heading(
            'Noting your day',
            'Choose whether Uuli checks for new activity in the background.'
          )}
          <CollectionSettings />
          <a
            href={platform.os === 'linux' ? '/settings#choices' : '/settings#messages'}
            class="text-status-busy text-small justify-self-start hover:underline"
          >
            {platform.os === 'win32'
              ? 'Manage chat app alerts'
              : 'Manage Messages, Calendar and Mail'} ›
          </a>
        </section>
        <section class="grid gap-3">
          <h2 class="text-heading font-semibold">Promises & reminders</h2>
          {#if platform.os === 'darwin'}<div id="due" tabindex="-1"><Notices /></div>{/if}
          <div id="late" tabindex="-1"><Slipping /></div>
        </section>
      {:else if section === 'sources'}
        <section class="grid gap-3">
          {@render heading(
            platform.os === 'win32' ? 'Chat app alerts' : 'Conversations & calendar',
            'Chat alerts include available notification previews. Uuli cannot read a full Slack workspace from alerts.'
          )}
          <CollectionSettings sources />
          <div id="prompts" tabindex="-1"><WhatUuliLearns prompts /></div>
        </section>
        <section class="grid gap-3">
          <h2 class="text-heading font-semibold">On this {w.computer}</h2>
          <div id="choices" tabindex="-1"><ReadChoices /></div>
          <div id="folders" tabindex="-1">
            <h3 class="text-body mb-2 font-semibold">Your folders</h3>
            <FolderModes />
          </div>
        </section>
        <section id="read" tabindex="-1" class="grid gap-3">
          {@render heading(
            'What Uuli has read',
            'Forget removes what Uuli read from a source and what it worked out from it. Your chats and list keep what was said in them.'
          )}
          <ReadSources />
        </section>
      {:else if section === 'connect'}
        {#if platform.sample}
          <section id="private-mode" tabindex="-1" class="grid gap-3">
            {@render heading(
              'Private mode',
              'The garden sample uses local search and fictional files. Open regular Uuli to choose an AI provider and chat with Mira or another agent.'
            )}
          </section>
        {:else if privateMode}
          <section id="private-mode" tabindex="-1" class="grid gap-3">
            <h2 class="text-heading font-semibold">Private mode</h2>
            <p class="text-content-secondary max-w-[36rem]">
              Uuli uses local memory and search. AI providers and chat are off. Leaving Private mode
              lets you pick an AI. Nothing connects until you choose one.
            </p>
            <div>
              <Button variant="secondary" disabled={switching} onclick={() => setPrivate(false)}>
                Leave Private mode
              </Button>
            </div>
          </section>
        {:else}
          <section class="grid gap-3">
            <div
              id="private-mode"
              tabindex="-1"
              class="flex flex-wrap items-center justify-between gap-3"
            >
              <h2 class="text-heading font-semibold">Your AI</h2>
              <Button variant="secondary" disabled={switching} onclick={() => setPrivate(true)}>
                Switch to Private mode
              </Button>
            </div>
            <p class="text-small text-content-muted">
              Switching to Private mode stops AI sharing and cancels active requests. Your memory
              and sign-ins stay here. You choose what to reconnect later.
            </p>
            <div id="primary" tabindex="-1" class="card">
              {#if !failed && agentsLoaded}<AnswersWith
                  {agents}
                  {saved}
                  {savedLogin}
                  onpick={() => profileRevision++}
                />{:else if !failed}<p class="text-content-muted p-4">Checking accounts…</p>{/if}
            </div>
          </section>
          <section id="profiles" tabindex="-1" class="grid gap-3">
            <div class="mt-3">
              <h3 class="text-body font-semibold">Connect your AI</h3>
              <p class="text-content-muted text-small mt-0.5 max-w-[38rem]">
                {#if devProfile}
                  Dev uses your existing sign-in. Other AI sessions can only ask the installed Uuli
                  for context.
                {:else if platform.os === 'linux'}
                  This optional connection lets another AI app ask Uuli for context over MCP. To
                  chat inside Uuli, choose a signed-in profile under <a
                    href="/settings#primary"
                    class="text-accent-label underline"
                  >
                    Uuli answers with
                  </a>. Review Profile access before sharing saved text.
                {:else}
                  Connect your agent to Uuli's local MCP server so it can look up your work,
                  commitments and preferences. Your agent can check your sharing rules before
                  writing for someone else. After connecting, allow reading under Profile access. If
                  an open session can’t see Uuli, reload its tools or start a new session.
                {/if}
              </p>
            </div>
            <ProviderInstall
              bind:provider
              bind:busy={installing}
              refresh={loadClients}
              ready={(agent) => {
                if (!privateMode && !failed) void connect(agent.cli, agent.profiles[0].dir);
              }}
            />
            {#if clients.length}
              <ul class="card divide-border-subtle divide-y">
                {#each clients as a (a.cli)}
                  {#each a.profiles as p (p.dir)}
                    {const s = $derived(status[`${a.cli}|${p.dir}`] ?? {})}
                    {const manual = $derived(
                      !platform.interactiveSignIn && (p.setup || s.loginCommand)
                    )}
                    <li class="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                      <div class="min-w-0 flex-1 basis-40">
                        <div class="text-body font-medium">{a.label}</div>
                        <div class="text-content-muted text-small mt-0.5 truncate">
                          {a.install ? 'Not installed' : p.issue ? p.dir : p.label}{!p.issue &&
                          p.account
                            ? ` · ${p.account}`
                            : ''}
                        </div>
                      </div>
                      {#if p.issue}
                        {#if p.issue.revision}
                          {const revision = $derived(p.issue.revision)}
                          <Button
                            size="sm"
                            variant="secondary"
                            busy={repairing === a.cli + '|' + p.dir}
                            disabled={!!repairing ||
                              installing ||
                              Object.values(status).some((s) => s.busy)}
                            onclick={() => fixPermissions(a.cli, p.dir, revision)}
                          >
                            Fix permissions
                          </Button>
                          <p class="text-content-secondary text-small w-full">
                            This folder allows group changes. Fixing permissions removes group write
                            access from this folder only. Your files and sign-in stay the same.
                          </p>
                        {:else}
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={!!repairing}
                            onclick={loadClients}
                          >
                            Check again
                          </Button>
                          <p class="text-content-secondary text-small w-full">
                            Check folder access. Use a profile folder you own that others can’t
                            change.
                          </p>
                        {/if}
                      {:else if a.install}
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!!repairing ||
                            installing ||
                            Object.values(status).some((s) => s.busy)}
                          onclick={() => (provider = a)}
                        >
                          {a.installing ? 'Continue setup' : 'Install'}
                        </Button>
                      {:else if p.setup && !platform.interactiveSignIn}
                        <Button size="sm" variant="secondary" onclick={loadClients}>Retry</Button>
                      {:else}
                        {#if s.connected}
                          <span
                            class="text-status-success-label text-small flex shrink-0 items-center gap-1.5 font-medium"
                          >
                            <Icon name="check" size={14} stroke={2.2} /> Connected
                          </span>
                        {/if}
                        <Button
                          size="sm"
                          variant={s.connected ? 'quiet' : 'secondary'}
                          busy={s.busy}
                          disabled={!!repairing ||
                            installing ||
                            Object.values(status).some((s) => s.busy)}
                          onclick={() => connect(a.cli, p.dir)}
                        >
                          {s.connected ? 'Reconnect' : p.setup ? 'Sign in' : 'Connect'}
                        </Button>
                      {/if}
                      {#if s.busy}<SignInProgress {connection} />{/if}
                      {#if manual && manual !== 'Sign in'}
                        <SignInCommand command={manual} />
                      {:else if manual}
                        <p class="text-content-secondary text-small w-full">
                          Sign in to this profile in your AI app, then try again.
                        </p>
                      {:else if s.message}
                        <p class="text-content-secondary text-small w-full">{s.message}</p>
                      {/if}
                      {#if s.keyNote}
                        <p class="text-content-secondary text-small w-full">
                          Press Connect again so your AI app stops keeping Uuli's key in its
                          settings file.
                        </p>
                      {/if}
                    </li>
                  {/each}
                {/each}
              </ul>
            {:else if agentsLoaded}
              <Empty icon="chat" title="No AI found on this {w.computer} yet.">
                {#if platform.os === 'linux'}
                  Install and sign in to Codex, Claude Code, Antigravity or Grok Build, or start a
                  local model.
                  <button type="button" class="text-accent-label underline" onclick={loadClients}>
                    Check again
                  </button>
                {:else}
                  Install and sign in to one, then come back here to connect it.
                {/if}
              </Empty>
            {/if}
            <details id="agent-instructions" tabindex="-1" class="text-small">
              <summary class="text-content-secondary cursor-pointer">
                Instructions for your agent
              </summary>
              <p class="text-content-muted mt-2">
                Add this to the project instructions your agent reads, such as AGENTS.md for Codex
                or CLAUDE.md for Claude Code.
              </p>
              <pre
                class="text-content-secondary my-2 whitespace-pre-wrap select-all">{AGENT_CONTEXT}</pre>
              <Button
                variant="quiet"
                onclick={async () => {
                  try {
                    await navigator.clipboard.writeText(AGENT_CONTEXT);
                    toast('Agent instructions copied.');
                  } catch {
                    toast('Select the instructions above to copy them.');
                  }
                }}
              >
                Copy instructions
              </Button>
            </details>
          </section>
          <AcpProviders onchange={() => profileRevision++} />
          <section class="grid gap-3">
            <h2 class="text-heading font-semibold">Sharing & tools</h2>
            <div id="names" tabindex="-1"><AiKnowsNames /></div>
            <div id="list" tabindex="-1"><AiSeesList /></div>
            <div id="access" tabindex="-1">
              <AiAccess dev={!!devProfile} ontext={(value) => (fullText = value)} />
            </div>
            <div id="tools" tabindex="-1" class="card divide-border-subtle divide-y">
              {#if platform.os !== 'linux' && (!devProfile || devProfile === 'daily')}
                {#key profileRevision}<ChatPreview {fullText} legacy={!devProfile} />{/key}
              {/if}
              <OwnSetup />
            </div>
          </section>
        {/if}
        <section class="grid gap-3" id="agent-concurrency" tabindex="-1">
          <h2 class="text-heading font-semibold">Agents &amp; workflows</h2>
          <AgentConcurrency />
        </section>
        {#key profileRevision}<ProfileGrants {fullText} {privateMode} refresh={loadClients} />{/key}
      {:else if section === 'actions'}
        <section class="grid gap-3">
          <h2 class="text-heading font-semibold">
            {platform.os === 'win32' ? 'Files' : 'Files, installs & calendar'}
          </h2>
          <div class="card divide-border-subtle divide-y">
            {#if platform.os === 'darwin'}<AppPermissions />{/if}
            <div id="files" tabindex="-1"><LiveReads bind:checked={liveReads} save /></div>
            <div id="write" tabindex="-1"><LiveWrites readsOn={liveReads} save /></div>
            <HostPicker />
            {#if platform.os === 'darwin'}
              <div id="install" tabindex="-1"><LiveInstalls /></div>
              <div id="events" tabindex="-1"><LiveCalendar /></div>
            {/if}
          </div>
        </section>
        {#if platform.projectDesktop}<DeveloperTools />{/if}
        {#if platform.projectDesktop}<div id="project-credentials" tabindex="-1">
            <Credentials />
          </div>{/if}
        {#if platform.can('setup-permissions')}
          <section id="permissions" tabindex="-1" class="grid gap-3">
            {@render heading(
              w.computer + ' permissions',
              'Review system access in ' + w.settingsApp + '.'
            )}
            <Setup target={destination} />
          </section>
        {/if}
      {:else if section === 'voice'}
        {#if platform.os !== 'darwin' && !platform.sample}<FloatingHud />{/if}
        {#if platform.os === 'win32'}
          <section id="pill" tabindex="-1" class="grid gap-3">
            {@render heading(
              'Ask Uuli from another app',
              platform.sample
                ? 'Only regular Uuli uses the Ctrl+Alt+U shortcut. The garden sample stays separate from your other apps.'
                : 'Press Ctrl+Alt+U to open the floating panel. In supported apps, select text first to ask about it. You can review the selection before you send it.'
            )}
          </section>
        {/if}
        {#if platform.os !== 'darwin'}
          <section id="microphone" tabindex="-1" class="grid gap-3">
            {@render heading('Chat and HUD input', 'Test the volume level without saving audio.')}
            <div class="card p-4"><Microphone chatOnly /></div>
          </section>
        {:else if platform.os === 'darwin'}
          <section id="pill" tabindex="-1" class="grid gap-3">
            {@render heading(
              'Heads-up display',
              devProfile
                ? 'These settings apply only to this Dev profile. Sharing a window is a separate choice.'
                : 'Choose how to reach Uuli from other apps. Sharing a window is a separate choice.'
            )}
            <a
              href="/settings#choices"
              class="text-status-busy text-small justify-self-start hover:underline"
            >
              Review sources and folders ›
            </a>
            <div class="card divide-border-subtle divide-y">
              <HeadsUpDisplay /><PillSees />
            </div>
          </section>
        {/if}
        {#if !platform.sample}
          <section id="dictation-models" tabindex="-1" class="grid gap-3">
            {@render heading(
              'Dictation models',
              platform.os === 'darwin'
                ? 'Choose one model for Dictation, Ask Uuli and live previews. Audio stays on this Mac. Your downloads and choice stay in this profile through app updates.'
                : 'Choose a model for voice input. Audio stays on this computer. Your downloads and choice stay in this profile through app updates.'
            )}
            <DictationModels />
          </section>
        {/if}
        {#if platform.os === 'darwin'}
          <section id="vocabulary" tabindex="-1" class="grid gap-3">
            {@render heading(
              'Custom vocabulary',
              'Choose how Dictation spells names and phrases. Corrections stay on this Mac and apply only to the Dictation shortcut.'
            )}
            <Vocabulary />
          </section>
        {/if}
        <section id="speech" tabindex="-1" class="grid gap-3">
          {@render heading(
            'Uuli’s voice',
            'Use Uuli’s local voice or connect ElevenLabs with your own key.'
          )}
          <VoiceSettings />
          {#if platform.os === 'linux'}<p class="text-small text-content-muted">
              <a href="/home/voice" class="text-accent-label font-semibold hover:underline">
                Learn how to dictate in chat
              </a>. The floating voice controls and system-wide dictation shortcut are unavailable
              on Linux.
            </p>{/if}
        </section>
        <section id="updates" tabindex="-1" class="grid gap-3">
          {#if platform.os !== 'linux' && platform.projectDesktop && !platform.sample}<Background
            />{/if}
          <Updates />
        </section>
        <div id="reactions" tabindex="-1"><Reactions /></div>
      {:else if section === 'privacy'}
        <section
          id="rules"
          tabindex="-1"
          class="flex scroll-mt-6 flex-col gap-3"
          aria-label="Your rules"
        >
          {@render heading(
            'Your rules',
            'A topic, in your own words, and who must not learn it. Your AI reads every rule and leaves the topic out of what it writes for them. It still reads the topic itself, so it can help you with it.'
          )}
          <div class="card divide-border-subtle divide-y">
            <form
              class="flex flex-col gap-2 px-4 py-3"
              onsubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <div class="flex flex-wrap items-center gap-2">
                <input
                  bind:value={phrase}
                  placeholder="For example: anything about my kids"
                  aria-label="The topic, in your own words"
                  class="field copyable text-body h-8.5 min-w-0 flex-1 basis-56 px-3"
                />
                <Button type="submit" busy={adding} disabled={!phrase.trim()}>Add</Button>
              </div>
              <fieldset class="flex flex-wrap gap-x-3 gap-y-1">
                <legend class="text-content-muted text-small mb-1">Kept from</legend>
                {#each GROUPS as g (g.key)}
                  <label class="text-content-secondary text-small flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      class="size-3.5 accent-(--color-accent)"
                      checked={groups.includes(g.key)}
                      onchange={(e) =>
                        (groups = e.currentTarget.checked
                          ? [...groups, g.key]
                          : groups.filter((x) => x !== g.key))}
                    />
                    {g.label}
                  </label>
                {/each}
              </fieldset>
              <div class="flex flex-wrap items-center gap-2">
                <input
                  bind:value={keptFrom}
                  placeholder="And by name, such as Sam, Ana"
                  aria-label="People it is kept from by name, separated by commas"
                  class="field copyable text-small h-8 min-w-0 flex-1 basis-48 px-3"
                />
                <input
                  bind:value={mayKnow}
                  placeholder="Who may still know"
                  aria-label="People who may still know, separated by commas"
                  class="field copyable text-small h-8 min-w-0 flex-1 basis-48 px-3"
                />
              </div>
            </form>
            {#each rules as r, ri (r.id)}
              <div class="flex flex-col gap-2 px-4 py-2.5" animate:flip={FLIP} in:land out:leave>
                <div class="flex items-center gap-3">
                  <span class="copyable text-body min-w-0 flex-1">{r.phrase}</span>
                  <Button size="sm" variant="quiet" onclick={() => remove(r.id)}>Remove</Button>
                </div>
                <RuleReaders bind:rule={rules[ri]} />
              </div>
            {:else}
              <p class="text-content-muted text-small px-4 py-3">No rules of your own yet.</p>
            {/each}
          </div>
          <KeptPrivate onmade={() => void load()} />
        </section>

        <section
          id="look"
          tabindex="-1"
          class="flex scroll-mt-6 flex-col gap-3"
          aria-label="Private topics"
        >
          {@render heading(
            'Private topics',
            'Turn a topic on and your AI leaves it out of anything it writes for someone else. Your AI still reads it, so it can help you with it.'
          )}
          {#if builtins.some((g) => g.enabled)}
            <p class="text-content-muted text-small">
              If you chose “Keep from your AI” during setup, review those choices here. Your AI can
              receive those topics in private answers. The switches below cover drafts for other
              people.
            </p>
          {/if}
          <p class="text-content-muted text-small">
            Uuli can save text from enabled sources and share it with your AI, including passwords
            and codes. Review which sources Uuli can read.
          </p>
          <div class="card overflow-hidden">
            <div class="-mt-px grid grid-cols-1 md:grid-cols-2">
              {#each builtins as g, i (g.id)}
                {const c = $derived(category(g))}
                <div
                  id="topic-{g.category}"
                  tabindex="-1"
                  class="border-border-subtle flex items-center gap-4 border-t px-4 py-2.5 {i %
                    2 ===
                  0
                    ? 'md:border-e'
                    : ''}"
                >
                  <div class="min-w-0 flex-1">
                    <div class="text-body font-medium">{c.name}</div>
                    {#if c.covers}
                      <div class="text-content-muted text-small mt-0.5">{c.covers}</div>
                    {/if}
                  </div>
                  <Toggle
                    checked={g.enabled}
                    label={CATEGORY_WORDS[g.category ?? ''] ?? g.phrase}
                    onchange={(v) => toggleBuiltin(g, v)}
                  />
                </div>
              {/each}
            </div>
          </div>
        </section>

        <section
          id="data"
          tabindex="-1"
          class="flex scroll-mt-6 flex-col gap-3"
          aria-label="Your data"
        >
          {@render heading(
            'Your data',
            'Bring in what you kept in Open Brain, or save everything you told Uuli to a file only your password opens.'
          )}
          {#if platform.os === 'darwin'}<Vault />{/if}
          <YourData />
        </section>
      {:else if section === 'help'}
        <Diagnostics />
      {:else if section === 'activity'}
        <section
          id="left"
          tabindex="-1"
          class="flex scroll-mt-6 flex-col gap-3"
          aria-label="What left this {w.computer}"
        >
          <h2 class="text-heading font-semibold">What left this {w.computer}</h2>
          <WhatLeft {heldName} />
        </section>

        <section
          id="changed"
          tabindex="-1"
          class="flex scroll-mt-6 flex-col gap-3"
          aria-label="What Uuli changed"
        >
          <h2 class="text-heading font-semibold">What Uuli changed</h2>
          <WhatChanged />
        </section>

        {#if import.meta.env.DEV}<div id="debug" tabindex="-1"><ChatDebug /></div>{/if}
      {/if}
    </div>
    <div bind:this={tail} aria-hidden="true"></div>
  </main>
</div>

<style>
  /* Jump targets set the starting point for Tab. Only controls need a focus ring. */
  main :global(:is(section, div, details)[id][tabindex='-1']:not([role])) {
    scroll-margin-block: 1rem;
    outline: none;
  }
</style>
