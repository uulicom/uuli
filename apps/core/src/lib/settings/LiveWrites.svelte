<script lang="ts">
  import { fileWritePrerequisite, writeSwitch } from '#lib/capabilities.ts';
  import { READ_FAILED, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Worktrees from './Worktrees.svelte';
  import FileSaving from '#lib/chats/FileSaving.svelte';
  import { runSave } from '#lib/ui/undo.ts';
  import { platform } from '#lib/platform.svelte.ts';

  /**
   * "Let Uuli change files when you ask": a chat may change, create, move and delete files in the
   * folders added here: what the user asked for in their own words at once, with Undo, anything
   * else waiting for Apply; in a repo, a work session started in the
   * chat lets changes apply as made and runs the repo's checks and commands in a box. On for a new
   * setup. On the access screen it reports the choice through `checked`; in Settings (`save`) it
   * saves at once and lists the folders. docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
   */
  let {
    checked = $bindable(true),
    readsOn = true,
    save = false,
    compact = false
  }: { checked?: boolean; readsOn?: boolean; save?: boolean; compact?: boolean } = $props();

  type Folder = { path: string; shown: string; kind: 'code' | 'everyday' };
  let storage = $state('');
  async function measure() {
    storage = 'Measuring…';
    try {
      const response = await fetch('/api/live-writes?storage=1');
      if (!response.ok) throw new Error();
      const { bytes, days } = await response.json();
      if (typeof bytes !== 'number') throw new Error();
      const mb = bytes / 1_000_000;
      storage =
        (mb < 0.1 ? 'Under 0.1' : mb.toFixed(1)) +
        ' MB of change history. Undo backups last ' +
        days +
        ' days. Shared files can take less space on disk.';
    } catch {
      storage = 'Couldn’t measure change history.';
    }
  }
  let isolated = $state(false);
  let create = $state(false);
  let edit = $state(false);
  let failed = $state(false);
  let folders = $state<Folder[]>([]);
  let adding = $state('');
  let busy = $state(false);
  let refused = $state('');
  const w = $derived(platform.words);
  const permissionHelp = $derived(
    fileWritePrerequisite(readsOn, checked, false, platform.can('live-commands'))
  );

  async function load() {
    try {
      const r = await fetch('/api/live-writes');
      if (!r.ok) throw new Error(`live writes: ${r.status}`);
      const j = (await r.json()) as {
        on: boolean;
        folders: Folder[];
        isolated: boolean;
        create: boolean;
        edit: boolean;
      };
      isolated = j.isolated;
      create = j.create;
      edit = j.edit;
      checked = j.on;
      folders = j.folders;
      failed = false;
    } catch {
      failed = true;
    }
  }

  $effect(() => {
    if (save) void load();
  });

  async function changed(on: boolean) {
    if (save && !(await runSave(() => send('/api/live-writes', 'POST', { on }), toast)))
      checked = !on;
  }

  async function remember(action: 'create' | 'edit', allow: boolean) {
    busy = true;
    if (!(await runSave(() => send('/api/live-writes', 'POST', { action, allow }), toast))) {
      if (action === 'create') create = !allow;
      else edit = !allow;
    }
    busy = false;
  }

  async function isolation(value: boolean) {
    busy = true;
    if (!(await runSave(() => send('/api/live-writes', 'POST', { isolated: value }), toast)))
      isolated = !value;
    busy = false;
  }

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (!adding.trim()) return;
    busy = true;
    refused = '';
    const r = await runSave(
      () =>
        send<{ ok: boolean; message?: string }>('/api/live-writes', 'POST', { add: adding.trim() }),
      toast
    );
    if (r?.value.ok) {
      adding = '';
      await load();
    } else if (r) refused = r.value.message ?? '';
    busy = false;
  }

  async function remove(path: string) {
    if (await runSave(() => send('/api/live-writes', 'POST', { remove: path }), toast))
      await load();
  }

  const MORE = $derived(
    platform.can('live-commands')
      ? 'Review changes in chat. Turn on a shortcut for changes you regularly ask for. You can undo changes under the answer or in What Uuli changed. Work sessions ask separately before running checks and commands.'
      : 'Review changes in chat. You can undo them under the answer or in What Uuli changed.'
  );
</script>

{#if compact}
  <div class="bg-surface-inset/50 flex items-start justify-between gap-4 rounded-12 px-3 py-2">
    <div class="min-w-0">
      <div class="text-small font-semibold">{writeSwitch}</div>
      <div class="text-content-muted text-caption mt-0.5 max-w-[40rem]">
        Uuli can change files in folders you allow{platform.can('live-commands')
          ? ' and in a repo during a work session'
          : ''}. You can review pending changes in chat and undo completed ones.
      </div>
    </div>
    <Toggle bind:checked label={writeSwitch} onchange={changed} />
  </div>
{:else}
  <div class="flex flex-col gap-2 px-4 py-3">
    <div class="flex items-center gap-4">
      <div class="min-w-0 flex-1">
        <div class="text-body flex items-center gap-1 font-medium">
          {writeSwitch}
          <button
            type="button"
            class="pressable text-content-muted hover:text-content-primary grid size-6 place-items-center rounded-6"
            aria-label="More about this: {MORE}"
            title={MORE}
          >
            <Icon name="info" size={14} />
          </button>
        </div>
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          {#if failed}
            {READ_FAILED}
          {:else}
            Uuli can make changes you request in the folders below{platform.can('live-commands')
              ? ' and in a repo during a work session'
              : ''}. When a change needs your approval, you can review it in chat first.
            {permissionHelp}
          {/if}
        </div>
      </div>
      <Toggle bind:checked disabled={failed} label={writeSwitch} onchange={changed} />
    </div>
    {#if save}
      <div class="text-caption text-content-muted flex flex-wrap items-center gap-2">
        <Button size="sm" variant="quiet" disabled={storage === 'Measuring…'} onclick={measure}>
          Measure change history
        </Button>
        <span role="status">{storage}</span>
      </div>
    {/if}
    {#if checked && !failed}
      {#if save}
        {#if platform.macDesktop}
          <div class="bg-surface-inset/50 flex flex-col gap-2 rounded-12 px-3 py-2">
            <div class="text-small flex items-center justify-between gap-3">
              <div>
                <div class="font-medium">Start work sessions in isolated worktrees</div>
                <p class="text-caption text-content-muted">
                  Give each chat a separate Git branch and folder. You can override this in folder
                  settings or when starting work.
                </p>
              </div>
              <Toggle
                bind:checked={isolated}
                label="Start work sessions in isolated worktrees"
                disabled={busy}
                onchange={isolation}
              />
            </div>
            {#if readsOn}<Worktrees />{/if}
          </div>
        {:else if (platform.os === 'win32' || platform.os === 'linux') && platform.worktreeHandoffs && readsOn}
          <div class="bg-surface-inset/50 flex flex-col gap-2 rounded-12 px-3 py-2">
            <div class="text-small font-medium">Team worktrees</div>
            <p class="text-caption text-content-muted">
              Each ordered handoff starts on a separate Git branch. Review its files before cleaning
              up.
            </p>
            <Worktrees />
          </div>
        {/if}
        <div class="bg-surface-inset/50 flex flex-col gap-2 rounded-12 px-3 py-2">
          <div class="text-small font-medium">Shortcuts for direct requests</div>
          <p class="text-caption text-content-muted">
            These shortcuts apply before reading outside content. Use automatic file saving below
            for research chats.
          </p>
          <div
            id="create-files"
            tabindex="-1"
            class="text-small flex items-center justify-between gap-3"
          >
            Create new files
            <Toggle
              bind:checked={create}
              disabled={busy}
              label="Create new files without Apply"
              onchange={(v) => remember('create', v)}
            />
          </div>
          <div
            id="edit-files"
            tabindex="-1"
            class="text-small flex items-center justify-between gap-3"
          >
            Edit existing files
            <Toggle
              bind:checked={edit}
              disabled={busy}
              label="Edit existing files without Apply"
              onchange={(v) => remember('edit', v)}
            />
          </div>
        </div>
      {/if}
      {#if save && readsOn}
        {#key JSON.stringify([folders, create, edit])}<FileSaving />{/key}
      {/if}
      <ul class="flex flex-col gap-1">
        {#each folders as f (f.path)}
          <li class="text-small flex items-center gap-2">
            <Icon name="folder" size={14} />
            <span class="min-w-0 flex-1 truncate">{f.shown}</span>
            <span class="text-content-muted text-caption">
              {f.kind === 'code' ? 'Code folder' : 'Everyday folder'}
            </span>
            <Button variant="quiet" size="sm" onclick={() => void remove(f.path)}>Remove</Button>
          </li>
        {/each}
      </ul>
      <form class="flex items-center gap-2" onsubmit={add}>
        <input
          class="field text-small h-8 min-w-0 flex-1 px-2"
          placeholder="A folder, such as ~/Documents/Notes"
          aria-label="A folder Uuli may change files in"
          bind:value={adding}
        />
        <Button variant="secondary" size="sm" type="submit" disabled={busy || !adding.trim()}>
          Add folder
        </Button>
      </form>
      {#if refused}<p class="text-content-muted text-caption" role="status">{refused}</p>{/if}
    {/if}
  </div>
{/if}
