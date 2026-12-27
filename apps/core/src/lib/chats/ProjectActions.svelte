<script lang="ts">
  import { untrack } from 'svelte';
  import { send } from '../api.ts';
  import Button from '../ui/Button.svelte';
  import Drawer from '../ui/Drawer.svelte';
  import Dropdown from '../ui/Dropdown.svelte';
  import Toggle from '../ui/Toggle.svelte';
  import Icon from '../ui/Icon.svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import ProjectConfig from './ProjectConfig.svelte';
  import type { ApprovedAction } from './repo-config.ts';
  import type { Workspace, WorkspaceResult } from './workspace.ts';
  import { stackConflict } from './stack-conflict.svelte.ts';

  let {
    chat,
    session,
    onrun,
    onchanges,
    onrefresh
  }: {
    chat: string;
    session: string;
    onrun: (action: ApprovedAction) => Promise<void>;
    onchanges: () => void;
    onrefresh: () => void;
  } = $props();
  const route = $derived('/api/chats/' + encodeURIComponent(chat) + '/work');
  let workspace = $state.raw<Workspace>();
  let screen = $state(''),
    message = $state(''),
    busy = $state(false);
  let branch = $state(''),
    base = $state(''),
    selected = $state<string[]>([]),
    files = $state<string[]>([]);
  let requested = $state.raw<ApprovedAction>();
  let dialog = $state<HTMLDialogElement>();
  let revision = 0;
  const titles: Record<string, string> = {
    'new-session': 'New work session',
    link: 'Linked repositories',
    stack: 'Work sessions',
    actions: 'Project actions',
    confirm: 'Run this action?'
  };
  const companions = $derived(workspace?.companions ?? []);
  const bases = $derived(
    workspace?.bases?.map((b) => ({
      label: b.ref.slice(11) + ' · ' + b.sha.slice(0, 8),
      value: b.ref + '@' + b.sha
    })) ?? []
  );
  const source = $derived(workspace?.source);
  const original = $derived(source ? 'refs/heads/' + source.branch + '@' + source.sha : '');
  const affected = $derived(workspace?.stack?.filter((s) => s.affected) ?? []);
  const valid = $derived(!!base && /^[a-z0-9][a-z0-9-]{0,62}$/.test(branch));
  const action = $derived(workspace?.actions[0]);
  function reset() {
    screen = '';
    message = '';
    requested = undefined;
  }
  function request(workspace: object) {
    return send<WorkspaceResult>(route, 'POST', { workspace });
  }
  async function load(next = '', move = false) {
    const id = ++revision;
    const op =
      next === 'stack' ? 'stack' : next === 'new-session' || next === 'link' ? 'view' : 'actions';
    if (next) {
      busy = true;
      screen = next;
      message = '';
    }
    try {
      const result = await request({ op });
      if (id !== revision) return;
      if (!result.ok) {
        message = result.message;
        if (!next) workspace = undefined;
        return;
      }
      workspace = result.view;
      if (next === 'link' || next === 'new-session') {
        selected = companions.filter((c) => c.linked && next === 'link').map((c) => c.id);
        base = bases.find((b) => b.value === original)?.value ?? bases[0]?.value ?? '';
        files = move && base === original ? (source?.files ?? []) : [];
        if (move && !files.length) message = 'No unstaged text edits are available to move.';
      }
    } catch {
      if (id === revision) message = 'Couldn’t check this project. Try again.';
    } finally {
      if (id === revision) busy = false;
    }
  }
  $effect(() => {
    const current = [chat, session];
    untrack(() => {
      reset();
      workspace = undefined;
      branch = '';
      if (current[0]) void load();
    });
    const refresh = () => {
      if (!screen && !busy) void load();
    };
    window.addEventListener('focus', refresh);
    return () => {
      revision++;
      window.removeEventListener('focus', refresh);
    };
  });
  export function commands(): { id: string; name: string; shortcut?: string }[] {
    if (!workspace) return [];
    return [
      ...workspace.actions.map((a) => ({
        id: 'action:' + a.id,
        name: a.name,
        shortcut: a.shortcut
      })),
      { id: 'actions', name: 'Project actions' },
      { id: 'link', name: 'Link repositories' },
      { id: 'stack', name: 'Rebase stack' },
      ...(session
        ? []
        : [
            { id: 'new-session', name: 'New work session' },
            { id: 'move', name: 'Move uncommitted changes to a new worktree' }
          ])
    ];
  }
  export async function run(id: string) {
    if (busy) return;
    const task = workspace?.actions.find((t) => 'action:' + t.id === id);
    if (task) {
      if (task.confirm) {
        requested = task;
        screen = 'confirm';
        message = '';
        return;
      }
      return execute(task);
    }
    if (id === 'move') return load('new-session', true);
    if (['new-session', 'actions', 'link', 'stack'].includes(id)) await load(id);
  }
  async function execute(task: ApprovedAction) {
    busy = true;
    reset();
    try {
      await onrun(task);
    } catch {
      toast('Check the project and approve its latest settings before running this action.');
      await load('actions');
    } finally {
      busy = false;
    }
  }
  function key(e: KeyboardEvent) {
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.isComposing ||
      screen ||
      busy ||
      e.altKey ||
      !e.shiftKey ||
      e.ctrlKey === e.metaKey ||
      document.querySelector('dialog[open], [role=dialog], [role=menu]')
    )
      return;
    if (
      e.target instanceof HTMLElement &&
      e.target.closest('input,textarea,select,[contenteditable],.xterm')
    )
      return;
    const task = workspace?.actions.find((t) => {
      if (!t.shortcut) return false;
      const modifier = t.shortcut.split('+')[0];
      return (
        (modifier === 'CmdOrCtrl' || modifier === (e.metaKey ? 'Cmd' : 'Ctrl')) &&
        e.code.replace(/^(Key|Digit)/, '') === t.shortcut.at(-1)
      );
    });
    if (task) {
      e.preventDefault();
      void run('action:' + task.id);
    }
  }
  function set(values: string[], id: string, on: boolean) {
    return on ? [...values, id] : values.filter((v) => v !== id);
  }
  async function apply() {
    if (busy || !workspace?.token) return;
    busy = true;
    message = '';
    const id = ++revision;
    const linking = screen === 'link',
      rebase = screen === 'stack';
    try {
      const result = await request({
        token: workspace.token,
        ...(linking
          ? { op: 'link', ids: selected }
          : rebase
            ? { op: 'rebase' }
            : { op: 'start', branch: 'feat/' + branch, base, ids: selected, files })
      });
      if (id !== revision) return;
      if (!result.ok) {
        if (result.conflict) {
          stackConflict.value = result.conflict;
          reset();
          onchanges();
        } else message = result.message;
        return;
      }
      if (rebase) stackConflict.value = undefined;
      toast(
        linking
          ? 'Linked repositories updated.'
          : rebase
            ? 'Stack rebased.'
            : 'Started feat/' + branch + '.'
      );
      if (linking) {
        await load(session ? 'actions' : 'new-session');
        return;
      }
      reset();
      branch = '';
      onrefresh();
    } catch {
      if (id === revision) message = 'Couldn’t finish. Check your project and try again.';
    } finally {
      if (id === revision) busy = false;
    }
  }
</script>

<svelte:window onkeydown={key} />
{#if workspace}
  <div class="flex items-center gap-1">
    {#if action}
      <Button
        size="sm"
        variant="secondary"
        class="max-w-40"
        title={action.command}
        disabled={busy}
        onclick={() => run('action:' + action.id)}
      >
        <Icon name="play" size={14} /><span class="truncate">{action.name}</span>
      </Button>
    {/if}
    <Button
      size="sm"
      variant="quiet"
      title="Project actions and work sessions"
      aria-label="Project actions and work sessions"
      disabled={busy}
      onclick={() => run('actions')}
    >
      <Icon name={action ? 'chevron-down' : 'branch'} size={16} />
      {#if workspace.pending}<span class="size-1.5 rounded-full bg-accent"></span>{/if}
    </Button>
  </div>
  {#if screen}
    <Drawer
      bind:element={dialog}
      title={titles[screen]}
      eyebrow={workspace.name}
      locked={busy}
      onclose={reset}
    >
      <div class="space-y-5 text-small">
        {#if busy}
          <p role="status" class="text-content-secondary">Checking project…</p>
        {:else if screen === 'confirm' && requested}
          <p>
            Run <strong>{requested.name}</strong> in your local terminal? This command runs with your
            account’s access.
          </p>
          <div class="rounded-12 bg-surface-inset p-3 font-mono wrap-anywhere">
            <p class="text-content-secondary text-caption">{requested.cwd ?? '.'}</p>
            {requested.command}
          </div>
        {:else if screen === 'actions'}
          {#if workspace.actions.length}
            <div class="divide-y divide-border-subtle">
              {#each workspace.actions as task (task.id)}
                <button
                  type="button"
                  class="flex gap-3 items-center px-2 py-3 rounded-8 w-full text-start pressable hover:bg-surface-card-hover"
                  onclick={() => run('action:' + task.id)}
                >
                  <Icon name="play" size={15} />
                  <span class="flex-1 min-w-0">
                    <strong>{task.name}</strong><code
                      class="block text-caption text-content-secondary truncate"
                    >
                      {task.command}
                    </code>
                  </span>
                  {#if task.shortcut}<kbd class="text-caption text-content-secondary">
                      {task.shortcut}
                    </kbd>{/if}
                </button>
              {/each}
            </div>
          {/if}
          <div class="grid gap-2">
            {#if !session}
              <Button variant="secondary" onclick={() => run('new-session')}>
                <Icon name="branch" size={16} />New work session
              </Button>
              <Button variant="quiet" onclick={() => run('move')}>
                Move uncommitted changes to a new worktree
              </Button>
            {:else}
              <p class="text-content-secondary">
                End this work session to start a new one in this chat.
              </p>
            {/if}
            <Button variant="quiet" onclick={() => run('stack')}>
              Work sessions and rebase stack
            </Button>
            <Button variant="quiet" onclick={() => run('link')}>Linked repositories</Button>
          </div>
          <ProjectConfig
            path={workspace.path}
            name={workspace.name}
            ondone={() => load('actions')}
          />
        {:else if screen === 'stack'}
          {#each workspace.stack ?? [] as item}
            <div class="space-y-1 border-b border-border-subtle pb-3">
              <span class="text-caption text-content-secondary">
                {item.project} · {item.active ? 'In use' : item.affected ? 'Rebase' : 'Up to date'}
              </span>
              <div class="flex flex-wrap gap-2 items-center">
                <Icon name="branch" size={14} /><strong>{item.branch}</strong><span>
                  from {item.parent}
                </span>
              </div>
              {#if item.affected}<code class="text-caption text-content-secondary">
                  {item.head.slice(0, 8)} onto {item.parent}
                </code>{/if}
            </div>
          {:else}
            <p class="text-content-secondary">
              Start a session from another local branch to build a stack.
            </p>
          {/each}
          {#if affected.length}
            <p>
              Rebase {affected.length}
              {affected.length === 1 ? 'branch' : 'branches'} in this order. Uuli keeps a local backup
              of each previous tip. Nothing is pushed.
            </p>
            {#if affected.some((s) => s.active)}<p class="text-status-caution-label">
                End affected sessions first.
              </p>{/if}
          {/if}
        {:else if screen === 'link'}
          <p>Choose up to eight Git projects. You’ll decide which ones to branch each time.</p>
          {#each companions as repo (repo.id)}
            <div class="flex gap-3 items-center">
              <div class="flex-1 min-w-0">
                <strong>{repo.name}</strong>
                <div class="text-caption text-content-secondary truncate">{repo.path}</div>
              </div>
              <Toggle
                label={'Link ' + repo.name}
                checked={selected.includes(repo.id)}
                disabled={selected.length >= 8 && !selected.includes(repo.id)}
                onchange={(value) => (selected = set(selected, repo.id, value))}
              />
            </div>
          {:else}
            <p class="text-content-secondary">Add another Git folder in Projects first.</p>
          {/each}
        {:else if screen === 'new-session'}
          <label class="grid gap-2 font-semibold">
            Feature branch
            <span class="field px-3 h-9 flex items-center font-mono font-normal">
              <span class="text-content-secondary">feat/</span><input
                class="min-w-0 flex-1 bg-transparent"
                maxlength="63"
                placeholder="snooze"
                bind:value={branch}
              />
            </span>
          </label>
          {#if branch && !valid && base}<p class="text-status-caution-label">
              Use lowercase letters, numbers and hyphens.
            </p>{/if}
          <div class="grid gap-2">
            <strong>Start from</strong>
            <Dropdown
              label="Choose a local branch"
              options={bases}
              value={base}
              portal={dialog}
              onchange={(v) => {
                base = v;
                files = [];
              }}
            />
          </div>
          <div class="space-y-3">
            <div class="flex items-center justify-between">
              <strong>Repositories</strong><Button
                size="sm"
                variant="quiet"
                onclick={() => run('link')}
              >
                Manage
              </Button>
            </div>
            <div class="flex justify-between gap-2">
              <span>{workspace.name}</span><span class="text-content-secondary">Primary</span>
            </div>
            {#each companions.filter((c) => c.linked) as repo (repo.id)}
              <div class="flex gap-2 items-center">
                <div class="flex-1 min-w-0">
                  <span>{repo.name}</span>
                  <div class="truncate text-caption text-content-secondary">
                    {repo.ref?.slice(11).replace('@', ' · ') ?? 'No local branch'}
                  </div>
                </div>
                <Toggle
                  label={'Branch ' + repo.name}
                  checked={selected.includes(repo.id)}
                  disabled={!repo.ref}
                  onchange={(v) => (selected = set(selected, repo.id, v))}
                />
              </div>
            {/each}
          </div>
          {#if source && base === original && (source.files.length || source.skipped)}
            <div class="space-y-3">
              <strong>Move uncommitted changes</strong>
              <p class="text-content-secondary">
                Selected edits move to the new copy. Uuli restores the originals in {source.branch} and
                removes selected new files there.
              </p>
              {#each source.files as path}
                <div class="flex gap-2 items-center">
                  <code class="flex-1 min-w-0 truncate" title={path}>{path}</code><Toggle
                    label={'Move ' + path}
                    checked={files.includes(path)}
                    onchange={(v) => (files = set(files, path, v))}
                  />
                </div>
              {/each}
              {#if source.skipped}<p class="text-caption text-content-secondary">
                  Staged or unsupported edits stay in this folder.
                </p>{/if}
            </div>
          {/if}
          <p class="text-caption text-content-secondary">
            Creates {1 + selected.length} isolated {selected.length ? 'copies' : 'copy'} in ~/Uuli Worktrees.
            Setup commands stay off. {#if selected.length}Your AI works in the primary copy. Review
              each repository in Changes.{/if}
          </p>
        {/if}
        {#if message}<p role="alert" class="text-status-caution-label">{message}</p>{/if}
      </div>
      {#snippet footer()}
        {#if screen !== 'actions'}
          <Button variant="quiet" disabled={busy} onclick={() => run('actions')}>Back</Button>
          {#if screen === 'confirm' && requested}
            <Button {busy} onclick={() => requested && execute(requested)}>Run in terminal</Button>
          {:else if screen === 'link'}
            <Button {busy} onclick={apply}>Save links</Button>
          {:else if screen === 'stack'}
            <Button
              {busy}
              disabled={!affected.length || affected.some((s) => s.active)}
              onclick={apply}
            >
              Rebase stack
            </Button>
          {:else}
            <Button {busy} disabled={!valid || !!session} onclick={apply}>
              {files.length ? 'Move edits and start' : 'Start session'}
            </Button>
          {/if}
        {/if}
      {/snippet}
    </Drawer>
  {/if}
{/if}
