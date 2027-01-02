<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { terminalLabel, terminalNames } from './terminal-activity.svelte.ts';
  import { reconcilePanes, type Pane } from './terminal-panes.ts';
  import { onDestroy, onMount, tick } from 'svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import { Refused } from '../api.ts';
  import type { ApprovedAction } from './repo-config.ts';
  import { platform } from '../platform.svelte.ts';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import TerminalPane from './TerminalPane.svelte';
  import TerminalPhone from './TerminalPhone.svelte';
  import {
    MissingWorktree,
    type TerminalRecovery,
    terminalClient,
    shortcut,
    type TerminalTab
  } from './terminal-client.ts';

  let {
    chat,
    session,
    openPreferred,
    onvisibility,
    shown = true,
    shortcuts = true,
    onFresh,
    onInsert
  }: {
    chat: string;
    session: string;
    onFresh: (project: string) => void;
    openPreferred?: () => void;
    onvisibility?: (open: boolean) => void;
    shown?: boolean;
    shortcuts?: boolean;
    onInsert: (text: string) => void;
  } = $props();
  let recovery = $state<TerminalRecovery>();
  let original = $state<string>();
  const client = $derived(terminalClient(chat, session, original));
  let opened = $state(false);
  let ready = $state(false);
  let tabs = $state<TerminalTab[]>([]);
  let shells = $state<string[]>([]);
  let active = $state('');
  let panes = $state<Pane[]>([]);
  let editing = $state('');
  let name = $state('');
  let field = $state<HTMLInputElement>();
  let controls = $state(0);
  let width = $state(0);
  let busy = $state(false);
  let message = $state('');
  let shellMenu = $state<number>();
  let ended = false;
  const mac = $derived(platform.os === 'darwin');
  const byId = $derived(new Map(tabs.map((tab, i) => [tab.ptyId, { tab, number: i + 1 }])));
  const focused = $derived(panes.find((pane) => pane.selected === active));
  const button =
    'pressable grid size-7 shrink-0 place-items-center rounded-8 text-content-secondary hover:bg-surface-inset hover:text-content-primary disabled:opacity-50';
  const current = $derived(tabs.find((t) => t.ptyId === active));
  const split = $derived(panes.length > 1);
  // Reserve space for a selected tab, its buttons and the shell picker.
  const compact = $derived(width / panes.length < controls + 214);
  const splitLabel = $derived(
    split ? 'Show one pane' : 'Split terminal (' + (mac ? '⌘D' : 'Ctrl+D') + ')'
  );

  function reconcile(listing: TerminalTab[]) {
    const next = reconcilePanes(panes, listing, active);
    tabs = [...listing];
    panes = next.panes;
    active = next.active;
    if (editing && !listing.some((tab) => tab.ptyId === editing)) editing = '';
  }
  function select(id: string) {
    const pane = panes.find((p) => p.ids.includes(id));
    if (!pane) return;
    pane.selected = id;
    active = id;
  }
  function reveal(node: HTMLElement, selected: boolean) {
    const strip = node.parentElement!;
    const resize = new ResizeObserver(() => {
      const tab = node.getBoundingClientRect();
      const bounds = strip.getBoundingClientRect();
      if (tab.left < bounds.left) strip.scrollBy(tab.left - bounds.left, 0);
      else if (tab.right > bounds.right) strip.scrollBy(tab.right - bounds.right, 0);
    });
    const update = (show: boolean) => {
      resize.disconnect();
      if (show) {
        resize.observe(node);
        resize.observe(strip);
      }
    };
    update(selected);
    return { update, destroy: () => resize.disconnect() };
  }
  async function rename(tab: TerminalTab, number: number) {
    editing = tab.ptyId;
    name = terminalLabel(tab, number);
    await tick();
    field?.select();
  }
  function finishName(id: string, save: boolean, focus = false) {
    if (editing !== id) return;
    if (save) {
      const alias = name.trim();
      if (alias) terminalNames.set(id, alias);
      else terminalNames.delete(id);
    }
    const row = field?.parentElement;
    editing = '';
    if (focus) void tick().then(() => row?.querySelector('button')?.focus());
  }
  function insert(tab: TerminalTab, target: number | undefined, divide: boolean, activate = true) {
    const pane = panes.find((p) => p.key === target) ?? focused ?? panes[0];
    tabs.push(tab);
    if (divide || !pane) {
      panes.push({ key: pane?.key === 0 ? 1 : 0, ids: [tab.ptyId], selected: tab.ptyId });
      active = tab.ptyId;
    } else {
      pane.ids.push(tab.ptyId);
      if (activate) select(tab.ptyId);
    }
  }
  function problem(e: unknown) {
    if (e instanceof MissingWorktree) {
      ready = false;
      recovery = e.recovery;
      return;
    }
    message =
      e instanceof Refused && e.status === 409
        ? 'Uuli couldn’t verify the previous worktree. Check the session or restore the working copy, then try again.'
        : typeof e === 'string'
          ? e
          : 'Check this chat’s project and file access, then reopen the terminal.';
  }
  async function add(divide = false, shell?: string, target = focused?.key) {
    if (busy || ended || !ready) return;
    if (divide && split) {
      panes = [{ key: focused?.key ?? 0, ids: panes.flatMap((p) => p.ids), selected: active }];
      return;
    }
    busy = true;
    shellMenu = undefined;
    message = '';
    try {
      const tab = await client.create(shell);
      if (!ended) insert(tab, target, divide);
    } catch (e) {
      problem(e);
    } finally {
      busy = false;
    }
  }
  export async function runAction(action: ApprovedAction) {
    if (busy || ended || original) throw Error();
    busy = true;
    try {
      const listing = await client.list();
      if (ended) throw Error();
      const tab = await client.create(undefined, action);
      shells = listing.shells;
      if (ended) return;
      const activate = action.runIn === 'terminal' || !listing.tabs.some((t) => t.ptyId === active);
      reconcile(listing.tabs.filter((t) => t.ptyId !== tab.ptyId));
      insert(tab, focused?.key, false, activate);
      ready = true;
      opened = true;
      onvisibility?.(true);
      message = '';
    } finally {
      busy = false;
    }
  }
  async function close(id: string) {
    if (busy) return;
    busy = true;
    message = '';
    try {
      await client.close(id);
      forget(id);
    } catch (e) {
      problem(e);
    } finally {
      busy = false;
    }
  }
  export function forget(id: string) {
    if (!tabs.some((t) => t.ptyId === id)) return;
    terminalNames.delete(id);
    reconcile(tabs.filter((t) => t.ptyId !== id));
    if (!tabs.length) hide();
  }

  // A status click can only reattach. Never fall back to starting a shell,
  // switching checkouts or opening an external app when the target is gone.
  export async function inspect(id: string) {
    if (busy || ended) return;
    busy = true;
    try {
      const listing = await client.list();
      if (ended) return;
      if (!listing.tabs.some((t) => t.ptyId === id && t.alive)) throw Error();
      reconcile(listing.tabs);
      shells = listing.shells;
      select(id);
      message = '';
      recovery = undefined;
      ready = true;
      opened = true;
      onvisibility?.(true);
    } catch {
      if (!ended)
        toast(
          'This terminal isn’t available in the current workspace. You can still end it from the chat header.'
        );
    } finally {
      busy = false;
    }
  }

  function hide() {
    editing = '';
    opened = false;
    onvisibility?.(false);
  }
  export function outputs() {
    if (!ready || !opened || original) return [];
    return tabs.map((tab, i) => ({
      id: tab.ptyId,
      label: terminalLabel(tab, i + 1),
      activate: () => {
        if (!tabs.includes(tab)) return;
        select(tab.ptyId);
        show();
      }
    }));
  }
  $effect(() => {
    // Reopening an original folder requires the explicit choice again.
    if (!shown && original) opened = false;
  });
  export function show() {
    if (opened) return onvisibility?.(true);
    void openTerminal();
  }
  export function toggle() {
    if (opened && shown) hide();
    else show();
  }
  async function openTerminal(choice?: string) {
    if (busy || ended) return;
    original = choice;
    recovery = undefined;
    shellMenu = undefined;
    ready = false;
    opened = true;
    onvisibility?.(true);
    message = '';
    busy = true;
    try {
      const listing = await client.list();
      if (ended || !opened) return;
      ready = true;
      reconcile(listing.tabs);
      shells = listing.shells;
      if (!tabs.length) {
        busy = false;
        await add();
      }
    } catch (e) {
      problem(e);
    } finally {
      busy = false;
    }
  }
  onDestroy(() => {
    ended = true;
  });
  onMount(() => {
    function keys(e: KeyboardEvent) {
      if (
        !shortcuts ||
        !e.isTrusted ||
        e.defaultPrevented ||
        document.querySelector('dialog[open],[aria-modal=true],[role="dialog"][data-state="open"]')
      )
        return;
      const action = shortcut(e, mac);
      if (
        action === 'new' &&
        onvisibility &&
        !(e.target instanceof Element && e.target.closest('[data-terminal-drawer]'))
      )
        return;
      if (!action || ((!opened || !shown) && action !== 'toggle')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (action === 'toggle') {
        if ((!opened || !shown) && openPreferred) openPreferred();
        else void toggle();
      } else {
        const pane =
          e.target instanceof Element
            ? e.target.closest<HTMLElement>('[data-terminal-pane]')
            : null;
        void add(
          action === 'split',
          undefined,
          pane ? Number(pane.dataset.terminalPane) : focused?.key
        );
      }
    }
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  });
</script>

{#if opened}
  <section
    data-terminal-drawer
    aria-label="Terminal"
    class={[
      `flex min-w-0 shrink-0 flex-col border-border-subtle bg-surface-sunken text-small ${
        onvisibility ? 'absolute inset-0' : 'relative h-[clamp(11rem,34vh,28rem)] border-t'
      }`,
      { hidden: !shown }
    ]}
  >
    {#if recovery}
      {const target = $derived(recovery)}
      <div class="min-h-0 overflow-y-auto px-5 py-4">
        <div class="mx-auto flex max-w-[40rem] flex-col gap-2">
          <h3 class="font-semibold text-content-primary">Your previous work session is closed.</h3>
          <p class="text-content-secondary">
            {target.original
              ? 'Continue working in the primary project folder, or create a new work session?'
              : 'Create a new work session?'}
          </p>
          <div class="mt-1 flex flex-wrap gap-2">
            {#if target.original}
              <Button
                size="sm"
                variant="secondary"
                title={'Continue in ' + target.project}
                disabled={busy}
                onclick={() => void openTerminal(target.original)}
              >
                Continue
              </Button>
            {/if}
            <Button
              size="sm"
              disabled={busy}
              onclick={() => {
                hide();
                onFresh(target.project);
              }}
            >
              Create New Work Session
            </Button>
          </div>
        </div>
      </div>
    {:else if message}
      <p role="alert" class="px-3 py-1.5 text-small text-status-danger-label">{message}</p>
    {:else if busy && (!ready || !tabs.length)}
      <p role="status" class="px-3 py-2 text-small text-content-secondary">Opening terminal…</p>
    {/if}
    {#if ready && original}
      <div class="shrink-0 px-3 py-1 text-caption font-medium bg-accent-surface text-accent-label">
        Original folder
      </div>
    {/if}
    <div
      bind:clientWidth={width}
      class={['relative flex min-h-0 flex-1', { 'pt-8': compact && ready && current }]}
    >
      {#if compact && ready && current}
        <div
          class="absolute inset-x-0 inset-bs-0 flex h-8 items-center gap-1.5 ps-2 border-b border-border-subtle bg-surface-card text-content-muted"
          style:padding-inline-end={controls + 'px'}
          title={current.worktreePath}
        >
          <Icon name="folder" size={14} />
          <span class="truncate font-mono text-caption" dir="auto">{current.worktreePath}</span>
        </div>
      {/if}
      {#if ready && current}
        <div
          bind:clientWidth={controls}
          class="absolute end-0 inset-bs-0 z-10 flex items-center gap-1 pe-1.5 {compact
            ? 'h-8'
            : 'h-10'}"
        >
          {#if !original}
            {#key chat + '/' + session}
              <TerminalPhone {chat} {session} {tabs} {current} {client} />
            {/key}
          {/if}
          <button
            class={button}
            disabled={busy || !active || !ready}
            title={splitLabel}
            aria-label={splitLabel}
            aria-pressed={split}
            onclick={() => add(true)}
          >
            <Icon name="split-terminal" size={17} />
          </button>
          {#if !onvisibility}
            <button
              class={button}
              title={mac ? 'Hide terminal (⌘J)' : 'Hide terminal (Ctrl+J)'}
              aria-label="Hide terminal"
              onclick={toggle}
            >
              <Icon name="chevron-down" size={17} />
            </button>
          {/if}
        </div>
      {/if}
      {#each ready ? panes : [] as pane, i (pane.key)}
        {const tab = $derived(byId.get(pane.selected)!.tab)}
        <div
          role="group"
          aria-label={'Terminal pane ' + (i + 1)}
          data-terminal-pane={pane.key}
          class={[
            '@container flex min-h-0 min-w-0 flex-1 flex-col',
            { 'border-s': i > 0, 'border-border-control': i > 0 }
          ]}
        >
          <div
            class="flex h-10 shrink-0 items-center gap-0.5 border-b border-border-subtle bg-surface-card ps-1"
            style:padding-inline-end={!compact && i === panes.length - 1 ? controls + 'px' : '4px'}
          >
            <div
              class="flex min-w-0 flex-1 gap-1 overflow-x-auto py-1"
              role="group"
              aria-label="Terminal tabs"
            >
              {#each pane.ids as id (id)}
                {const item = $derived(byId.get(id)!)}
                {const label = $derived(terminalLabel(item.tab, item.number))}
                {const selected = $derived(pane.selected === id)}
                <div
                  {@attach fromAction(reveal, () => selected || editing === id)}
                  class="flex items-center shrink-0 rounded-8 {selected
                    ? 'bg-accent-surface text-accent-label'
                    : 'text-content-secondary hover:bg-surface-inset'}"
                >
                  {#if editing === id}
                    <input
                      class="field h-7 w-32 px-2 text-small"
                      type="text"
                      aria-label="Terminal name"
                      maxlength="64"
                      bind:value={name}
                      bind:this={field}
                      placeholder={item.tab.title + ' ' + item.number}
                      onblur={() => finishName(id, true)}
                      onkeydown={(e) => {
                        if (e.isComposing || (e.key !== 'Escape' && e.key !== 'Enter')) return;
                        e.preventDefault();
                        e.stopPropagation();
                        finishName(id, e.key === 'Enter', true);
                      }}
                    />
                  {:else}
                    <button
                      type="button"
                      aria-pressed={selected}
                      class="flex h-7 shrink-0 items-center gap-1.5 ps-2 pe-1 font-medium"
                      title={label +
                        ' · ' +
                        item.tab.worktreePath +
                        ' · Double-click or press F2 to rename'}
                      aria-keyshortcuts="F2"
                      onclick={() => select(id)}
                      ondblclick={() => rename(item.tab, item.number)}
                      onkeydown={(e) => {
                        if (e.key === 'F2' && !e.isComposing) {
                          e.preventDefault();
                          void rename(item.tab, item.number);
                        }
                      }}
                    >
                      <Icon name="terminal" size={15} class="hidden @min-[300px]:block" />
                      <span class="truncate max-w-14 @min-[210px]:max-w-20 @min-[270px]:max-w-32">
                        {label}
                      </span>
                    </button>
                    {#if selected}
                      <button
                        type="button"
                        class={button}
                        title="Rename terminal (F2)"
                        aria-label={'Rename ' + label}
                        onclick={() => rename(item.tab, item.number)}
                      >
                        <Icon name="pencil" size={14} />
                      </button>
                    {/if}
                    <button
                      type="button"
                      class={button}
                      title="Close tab and end its processes"
                      aria-label={'Close terminal ' + item.number}
                      disabled={busy}
                      onclick={() => close(id)}
                    >
                      <Icon name="x" size={14} />
                    </button>
                  {/if}
                </div>
              {/each}
            </div>
            <span
              class="hidden max-w-36 truncate font-mono text-caption text-content-muted @min-[680px]:block"
              title={tab.worktreePath}
            >
              {tab.worktreePath.split(/[\\/]/).at(-1)}
            </span>
            <button
              type="button"
              class={button}
              disabled={busy}
              title={mac ? 'New terminal (⌘⇧T)' : 'New terminal (Ctrl+Shift+T)'}
              aria-label="New terminal"
              onclick={() => add(false, undefined, pane.key)}
            >
              <Icon name="plus" size={18} />
            </button>
            {#if shells.length > 1}
              <ToolbarMenu
                label="Choose shell"
                bind:open={
                  () => shellMenu === pane.key,
                  (value) => (shellMenu = value ? pane.key : undefined)
                }
                class="w-5 h-7 shrink-0 rounded-8"
                width="w-52"
              >
                {#snippet trigger()}<Icon name="chevron-down" size={14} />{/snippet}
                {#each shells as shell}
                  <button
                    class="flex min-h-9 w-full items-center gap-2 rounded-8 px-2.5 hover:bg-surface-inset"
                    onclick={() => add(false, shell, pane.key)}
                  >
                    <Icon name="terminal" size={16} />{shell}
                  </button>
                {/each}
              </ToolbarMenu>
            {/if}
          </div>
          {#key pane.selected}
            <TerminalPane
              {tab}
              {client}
              {onInsert}
              polling={shown && shortcuts}
              active={shown && tab.ptyId === active}
              activate={() => (active = tab.ptyId)}
              exited={(code) => {
                tab.exitCode = code;
                tab.alive = false;
              }}
            />
          {/key}
        </div>
      {/each}
    </div>
  </section>
{:else if shown && onvisibility}
  <!-- Restoring a pane should never grant terminal access or launch a shell. -->
  <div class="absolute inset-0 grid place-items-center">
    <Button variant="secondary" onclick={show}>
      <Icon name="terminal" size={16} />Open terminal
    </Button>
  </div>
{/if}
