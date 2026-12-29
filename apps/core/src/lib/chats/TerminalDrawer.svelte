<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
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
    onFresh,
    onInsert
  }: {
    chat: string;
    session: string;
    onFresh: (project: string) => void;
    openPreferred?: () => void;
    onvisibility?: (open: boolean) => void;
    shown?: boolean;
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
  let panes = $state<string[]>([]);
  let busy = $state(false);
  let message = $state('');
  let shellMenu = $state(false);
  let ended = false;
  const mac = $derived(platform.os === 'darwin');
  const visible = $derived(!ready ? [] : panes.flatMap((id) => tabs.filter((t) => t.ptyId === id)));
  const button =
    'pressable grid size-7 place-items-center rounded-8 text-content-secondary hover:bg-surface-inset hover:text-content-primary disabled:opacity-50';
  const current = $derived(tabs.find((t) => t.ptyId === active));
  const split = $derived(visible.length > 1);
  const splitLabel = $derived(
    split ? 'Show one pane' : 'Split terminal (' + (mac ? '⌘D' : 'Ctrl+D') + ')'
  );

  function select(id: string) {
    if (!panes.includes(id))
      panes = panes.length === 2 ? panes.map((p) => (p === active ? id : p)) : [id];
    active = id;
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
  async function add(divide = false, shell?: string) {
    if (busy || ended || !ready) return;
    if (divide && split) {
      panes = [active];
      return;
    }
    busy = true;
    shellMenu = false;
    message = '';
    try {
      const tab = await client.create(shell);
      tabs.push(tab);
      panes = divide && active ? [active, tab.ptyId] : [tab.ptyId];
      active = tab.ptyId;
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
      tabs = [...listing.tabs, tab];
      ready = true;
      opened = true;
      onvisibility?.(true);
      message = '';
      if (action.runIn === 'terminal' || !listing.tabs.some((t) => t.ptyId === active)) {
        panes = [tab.ptyId];
        active = tab.ptyId;
      }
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
    tabs = tabs.filter((t) => t.ptyId !== id);
    panes = panes.filter((p) => p !== id);
    if (!tabs.length) {
      active = '';
      hide();
    } else if (id === active) select(panes[0] ?? tabs.at(-1)!.ptyId);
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
      tabs = listing.tabs;
      shells = listing.shells;
      panes = [id];
      active = id;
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
    opened = false;
    onvisibility?.(false);
  }
  export function outputs() {
    if (!ready || !opened || original) return [];
    return tabs.map((tab, i) => ({
      id: tab.ptyId,
      label: tab.title + ' ' + (i + 1),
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
    shellMenu = false;
    ready = false;
    opened = true;
    onvisibility?.(true);
    message = '';
    busy = true;
    try {
      const listing = await client.list();
      if (ended || !opened) return;
      ready = true;
      tabs = listing.tabs;
      shells = listing.shells;
      panes = panes.filter((id) => tabs.some((tab) => tab.ptyId === id));
      if (!tabs.some((t) => t.ptyId === active)) select(tabs.at(-1)?.ptyId ?? '');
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
        !e.isTrusted ||
        e.defaultPrevented ||
        document.querySelector('dialog[open],[aria-modal=true],[role="dialog"][data-state="open"]')
      )
        return;
      const action = shortcut(e, mac);
      if (!action || ((!opened || !shown) && action !== 'toggle')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (action === 'toggle') {
        if ((!opened || !shown) && openPreferred) openPreferred();
        else void toggle();
      } else void add(action === 'split');
    }
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  });
</script>

{#if opened}
  <section
    aria-label="Terminal"
    class="flex min-w-0 shrink-0 flex-col border-border-subtle bg-surface-sunken text-small {onvisibility
      ? 'absolute inset-0'
      : 'relative h-[clamp(11rem,34vh,28rem)] border-t'}"
    class:hidden={!shown}
  >
    <div
      class="flex min-h-10 items-center gap-1 border-b border-border-subtle bg-surface-card px-2"
    >
      <div class="flex min-w-0 flex-1 gap-1 overflow-x-auto py-1">
        {#each ready ? tabs : [] as tab, i (tab.ptyId)}
          <div
            class="flex items-center rounded-8 pe-0.5 {active === tab.ptyId
              ? 'bg-accent-surface text-accent-label'
              : 'text-content-secondary hover:bg-surface-inset'}"
          >
            <button
              type="button"
              aria-pressed={active === tab.ptyId}
              class="flex h-7 shrink-0 items-center gap-1.5 px-2 font-medium"
              onclick={() => select(tab.ptyId)}
              title={tab.worktreePath}
            >
              <Icon name="terminal" size={15} />{tab.title}
              {i + 1}
            </button>
            <button
              aria-label={'Close terminal ' + (i + 1)}
              title="Close tab and end its processes"
              class={button}
              disabled={busy}
              onclick={() => close(tab.ptyId)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        {/each}
      </div>
      {#if ready && original}
        <span
          class="shrink-0 rounded-8 bg-accent-surface px-2 py-1 text-caption font-medium text-accent-label"
        >
          Original folder
        </span>
      {/if}
      {#if ready && current}
        <span
          class="hidden max-w-40 truncate font-mono text-caption text-content-muted lg:block"
          title={current.worktreePath}
        >
          {current.worktreePath.split(/[\\/]/).at(-1)}
        </span>
      {/if}
      {#if ready && current && !original}
        {#key chat + '/' + session}
          <TerminalPhone {chat} {session} {tabs} {current} {client} />
        {/key}
      {/if}
      <button
        class={button}
        disabled={busy || !ready}
        title={mac ? 'New terminal (⌘⇧T)' : 'New terminal (Ctrl+Shift+T)'}
        aria-label="New terminal"
        onclick={() => add()}
      >
        <Icon name="plus" size={18} />
      </button>
      {#if ready && shells.length > 1}
        <ToolbarMenu
          label="Choose shell"
          bind:open={shellMenu}
          class="w-5 h-7 rounded-8"
          width="w-52"
        >
          {#snippet trigger()}<Icon name="chevron-down" size={14} />{/snippet}
          {#each shells as shell}
            <button
              class="flex min-h-9 w-full items-center gap-2 rounded-8 px-2.5 hover:bg-surface-inset"
              onclick={() => add(false, shell)}
            >
              <Icon name="terminal" size={16} />{shell}
            </button>
          {/each}
        </ToolbarMenu>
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
    {#if recovery}
      {@const target = recovery}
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
    <div class="flex min-h-0 flex-1 divide-x divide-border-subtle">
      {#each visible as tab (tab.ptyId)}
        <TerminalPane
          {tab}
          {client}
          {onInsert}
          active={shown && tab.ptyId === active}
          activate={() => (active = tab.ptyId)}
          exited={(code) => {
            tab.exitCode = code;
            tab.alive = false;
          }}
        />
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
