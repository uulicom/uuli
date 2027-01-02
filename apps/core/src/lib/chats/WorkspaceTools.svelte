<script lang="ts">
  import { builtInTerminal } from './worktree-apps.ts';
  import { platform } from '../platform.svelte.ts';
  import type { WorkSession } from './work.svelte.ts';
  import { onMount } from 'svelte';
  import { send } from '../api.ts';
  import Icon from '../ui/Icon.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import {
    choices,
    defaults,
    preferences,
    discoverApps,
    launchers,
    launcherOptions,
    loadDefaults
  } from './worktree-apps.svelte.ts';

  let {
    chat,
    session,
    fallback,
    project,
    compact = false,
    switchProject,
    soon = false,
    children,
    openMenu = $bindable(false),
    toggleTerminal
  }: {
    chat: string;
    session?: WorkSession | null;
    fallback?: string;
    project?: string;
    compact?: boolean;
    switchProject?: () => void;
    soon?: boolean;
    children: import('svelte').Snippet;
    openMenu?: boolean;
    toggleTerminal: () => void;
  } = $props();
  let open = $state({ terminal: false, editor: false });
  let busy = $state(false);
  onMount(() => {
    loadDefaults();
    if (platform.os !== 'darwin') discoverApps();
  });
  const item = 'flex w-full min-h-9 px-2.5 gap-2.5 items-center rounded-8 hover:bg-surface-inset';
  const branch = $derived(session?.branch || fallback || session?.folder.split(/[\\/]/).at(-1));
  async function copy(value: string | undefined, label: string) {
    openMenu = false;
    if (!value) return toast('Check the session’s file access.');
    try {
      await navigator.clipboard.writeText(value);
      toast(label + ' copied.');
    } catch {
      toast('Couldn’t copy to the clipboard.');
    }
  }
  export function openTerminal() {
    if (!busy) void launch(defaults.terminal);
  }
  async function launch(worktreeTool: string) {
    if (busy) return;
    open = { terminal: false, editor: false };
    openMenu = false;
    if (!session?.isolated) return;
    if (worktreeTool === builtInTerminal) return toggleTerminal();
    busy = true;
    try {
      const r = await send<{ ok: boolean }>(
        '/api/chats/' + encodeURIComponent(chat) + '/work',
        'POST',
        { session: session.id, worktreeTool }
      );
      if (!r.ok)
        toast(
          'Couldn’t open this worktree in ' +
            worktreeTool +
            '. Check the session and installed apps.'
        );
    } catch {
      toast('Couldn’t access the worktree. Try again.');
    } finally {
      busy = false;
    }
  }
</script>

<ToolbarMenu
  label="Workspace options"
  bind:open={openMenu}
  width="w-80"
  align="start"
  class="gap-1.5 h-8 px-2 rounded-8 text-small min-w-0 max-w-full"
>
  {#snippet trigger()}<Icon name="branch" size={16} /><span class="min-w-0 truncate">
      {project ||
        branch ||
        'Workspace'}{#if project && branch && branch !== project && !compact}<span class="branch">
          <span class="text-content-muted"> / </span>{branch}
        </span>{/if}
    </span>
    {#if soon}<span
        class="size-2 shrink-0 rounded-full bg-status-caution-label"
        title="Session expires soon"
      ></span>{/if}<Icon name="chevron-down" size={13} />{/snippet}
  {#if switchProject}
    {#if project || branch}<p
        class="px-2.5 py-1.5 text-caption text-content-secondary wrap-anywhere"
      >
        {project}{#if project && branch && branch !== project}
          /
        {/if}{branch !== project ? (branch ?? '') : ''}
      </p>{/if}
    <button
      class={item}
      onclick={() => {
        openMenu = false;
        switchProject?.();
      }}
    >
      <Icon name="box" size={17} />Switch project…
    </button>
    <hr class="my-1 border-border-subtle" />
  {/if}
  {#if session?.isolated}
    <p class="px-2.5 py-1.5 text-caption font-semibold text-content-muted">Worktree</p>
    <p class="flex items-center gap-2 px-2.5 py-2 font-mono text-caption wrap-anywhere">
      <Icon name="branch" size={16} />{branch}
    </p>
    {#if session.base}<p
        class="flex items-center gap-2 px-2.5 py-2 font-mono text-caption wrap-anywhere"
        title="Started from"
      >
        <Icon name="commit" size={16} />{session.base}
      </p>{/if}
    <hr class="my-1 border-border-subtle" />
    {#if session.branch}<button class={item} onclick={() => copy(session?.branch, 'Branch name')}>
        <Icon name="copy" size={17} />Copy branch name
      </button>{/if}
    <button class={item} disabled={busy} onclick={() => launch('Finder')}>
      <Icon name="folder" size={17} />Show in {platform.words.fileManager}
    </button>
    <div class="launchers flex items-center gap-1.5">
      {#each launchers as kind}
        {const name = $derived(defaults[kind])}
        {const terminal = $derived(kind === 'terminal')}
        {const title = $derived(
          terminal
            ? (name === builtInTerminal ? 'Toggle built-in terminal' : 'Open in ' + name) +
                ' (' +
                platform.shortcut.label('J') +
                ')'
            : name
              ? 'Open in ' + name
              : 'No supported ' + kind + ' found'
        )}
        {const list = $derived(launcherOptions(kind))}
        <div class="flex rounded-8 {open[kind] ? 'bg-accent-surface text-accent-label' : ''}">
          <button
            type="button"
            {title}
            onpointerenter={discoverApps}
            onfocus={discoverApps}
            aria-label={title}
            disabled={busy || (!terminal && (!preferences.ready || !name))}
            class="pressable grid size-8 place-items-center rounded-s-8 hover:bg-accent-surface hover:text-accent-label disabled:opacity-50"
            onclick={() => (terminal ? openTerminal() : launch(name))}
          >
            <Icon
              name={kind === 'terminal' ? 'terminal' : name === 'Finder' ? 'folder' : 'code'}
              size={19}
            />
          </button>
          <ToolbarMenu
            label={'Choose ' + kind}
            bind:open={open[kind]}
            onopen={discoverApps}
            disabled={busy}
            class="w-5 h-8 rounded-e-8"
            width="w-52"
          >
            {#snippet trigger()}<Icon name="chevron-down" size={13} stroke={2} />{/snippet}
            <p class="px-2.5 py-1.5 text-caption font-semibold text-content-muted">Open in</p>
            {#each list as option}
              <button class={item} disabled={busy} onclick={() => launch(option)}>
                {option}{#if option === name}<span class="ms-auto text-caption text-content-muted">
                    Default
                  </span>{/if}
              </button>
            {/each}
            {#if choices.failed}
              <button class={item} onclick={discoverApps}>Check installed apps again</button>
            {:else if !choices.apps}
              <p role="status" class="px-2.5 py-2 text-content-muted">Checking installed apps…</p>
            {:else if !list.length}
              <p class="px-2.5 py-2 text-content-muted">No supported apps found.</p>
            {/if}
            <hr class="my-1 border-border-subtle" />
            <a class="{item} text-accent-label" href="/settings#developer-tools">
              <Icon name="settings" size={16} />Change default…
            </a>
          </ToolbarMenu>
        </div>
      {/each}
      <button
        title="Copy worktree path"
        aria-label="Copy worktree path"
        class="pressable grid size-8 place-items-center rounded-8 hover:bg-accent-surface hover:text-accent-label"
        onclick={() => copy(session?.absolutePath, 'Worktree path')}
      >
        <Icon name="copy" size={18} />
      </button>
    </div>
    <hr class="my-1 border-border-subtle" />
  {/if}
  {@render children()}
</ToolbarMenu>

<style>
  @container chat-header (max-width: 42rem) {
    .branch {
      display: none;
    }
  }
</style>
