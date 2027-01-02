<script lang="ts">
  import { longDayWords } from '@uuli/contract';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { goto } from '$app/navigation';
  import { send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  type Tree = {
    expires?: number;
    shared?: boolean;
    name: string;
    chat?: string;
    session?: string | null;
  };
  type State = {
    ok: boolean;
    branch?: string;
    dirty?: boolean;
    bytes?: number;
    session?: string | null;
  };
  type Removal = Tree & { token: string; dirty: boolean; active: boolean };
  let expanded = $state(false);
  let rows = $state<Tree[]>();
  let details = $state<Record<string, State>>({});
  let review = $state<Removal>();
  let note = $state('');
  let busy = $state(false);
  let permanent = $state(false);
  let shortcut = $state(false);
  async function saveShortcut(enabled: boolean) {
    busy = true;
    shortcut = enabled;
    try {
      await request('archive-shortcut', undefined, { scope: 'global', enabled });
      permanent = false;
    } catch {
      shortcut = !enabled;
      toast('Couldn’t save your archive preference. Try again.');
    } finally {
      busy = false;
    }
  }
  let days = $state(7);
  async function saveDays(value: number) {
    busy = true;
    try {
      await request('retention', undefined, { days: value });
      days = value;
      await load();
    } catch {
      toast('Couldn’t save retention. Try again.');
      await load();
    } finally {
      busy = false;
    }
  }
  let version = 0;
  const request = <T,>(action: string, chat?: string, properties: Record<string, unknown> = {}) =>
    send<T>('/api/chats/bulk', 'POST', { action, ids: chat ? [chat] : [], ...properties });
  const inspect = (row: Tree) => request<State>('worktrees', row.chat, { name: row.name });
  async function load() {
    const current = ++version;
    rows = undefined;
    details = {};
    note = '';
    try {
      const result = await request<{
        rows: Tree[];
        days: number;
        shortcut: boolean;
        permanent: boolean;
      }>('worktrees');
      if (current !== version || !expanded) return;
      days = result.days;
      shortcut = result.shortcut;
      permanent = result.permanent;
      rows = result.rows;
      const queue = rows.slice();
      async function worker() {
        while (current === version && expanded) {
          const row = queue.shift();
          if (!row) break;
          const status = await inspect(row).catch(() => ({ ok: false }));
          if (current === version) details[row.name] = status;
        }
      }
      await Promise.all([worker(), worker(), worker()]);
    } catch {
      if (current === version) note = 'Couldn’t read the worktrees. Try refreshing.';
    }
  }
  async function act(action: 'open' | 'pull' | 'review' | 'trash', tree: Tree) {
    if (busy) return;
    busy = true;
    note = '';
    try {
      const { chat, name } = tree;
      if (action === 'open') {
        if (!(await request<State>('worktrees', chat, { name, open: true })).ok)
          toast('Couldn’t open this folder.');
      } else if (chat && action === 'pull') {
        const current = await inspect(tree);
        if (
          !tree.session ||
          tree.session !== current.session ||
          !current.branch ||
          current.branch !== details[name].branch
        ) {
          toast('The worktree changed. Refresh the list and try again.');
          return;
        }
        const draft = unfinished('chat:' + chat);
        if (draft.entry) toast('Finish your existing message before requesting a pull request.');
        else
          draft.text =
            'Create a draft pull request for the committed changes in this worktree. Show me the branch and changes before publishing. Do not merge.';
        await goto('/chats/' + encodeURIComponent(chat));
      } else if (!chat && action === 'review') {
        const result = await request<Removal & { ok: boolean; message: string }>(
          'review-kept',
          undefined,
          { name }
        );
        if (result.ok) review = result;
        else toast(result.message);
      } else if (chat && action === 'review') {
        const { trees } = await request<{ trees: (Removal | { name: string; reason: string })[] }>(
          'review-trees',
          chat
        );
        const selected = trees.find((r) => r.name === name);
        if (!selected || 'reason' in selected)
          toast(selected?.reason ?? 'Couldn’t verify this worktree.');
        else review = selected;
      } else if (action === 'trash' && review) {
        const result = await request<{ ok: boolean; message?: string; warning?: string }>(
          chat ? 'clean-tree' : 'trash-kept',
          chat,
          { token: review.token, name, mode: 'trash' }
        );
        review = undefined;
        toast(
          result.ok
            ? result.warning || 'Worktree moved to ' + platform.words.trash + '.'
            : result.message || 'Couldn’t move this worktree.'
        );
        void load();
      }
    } catch {
      review = undefined;
      toast('Couldn’t complete this action. Refresh the worktree list.');
    } finally {
      busy = false;
    }
  }
  const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  function size(bytes: number) {
    const unit = bytes >= 1e9 ? 1e9 : bytes >= 1e6 ? 1e6 : 1e3;
    return sizeFormat.format(bytes / unit) + (unit === 1e9 ? ' GB' : unit === 1e6 ? ' MB' : ' KB');
  }
</script>

<div>
  <Button
    variant="quiet"
    size="sm"
    aria-expanded={expanded}
    onclick={() => {
      expanded = !expanded;
      if (expanded) void load();
      else version++;
    }}
  >
    {expanded ? 'Hide worktrees' : 'Manage worktrees'}
  </Button>
  {#if expanded}
    <div class="mt-2 border-t border-border-subtle pt-2">
      <div class="flex items-center gap-3 text-small">
        <span class="flex-1 font-medium">~/Uuli Worktrees</span>
        <Button size="sm" variant="quiet" disabled={busy} onclick={() => void load()}>
          Refresh
        </Button>
      </div>
      {#if rows}
        <div class="my-3 flex items-start gap-4">
          <div class="flex-1">
            <p class="text-small font-medium">Skip archive review globally</p>
            <p class="mt-1 text-caption text-content-muted leading-relaxed">
              {#if permanent}<span class="text-status-danger-label">
                  Archiving anywhere permanently deletes worktree files, including ignored files and
                  uncommitted edits, without confirmation.
                </span>
              {:else}Applies to all folders and chats outside folders. Stop work and move worktree
                files to {platform.words.trash}, including ignored files and uncommitted edits.
                Restoring a chat won’t restore its files.{/if}
              {#if shortcut}
                Turning this off restores folder preferences, including permanent deletion where
                enabled.{/if}
            </p>
          </div>
          <Toggle
            label="Skip archive review globally"
            checked={shortcut}
            disabled={busy}
            onchange={saveShortcut}
          />
        </div>
        <div class="my-3 flex flex-wrap items-start gap-4">
          <div class="flex-1 basis-56">
            <p class="text-small font-medium">Keep remaining files after archive or deletion</p>
            <p class="mt-1 text-caption text-content-muted leading-relaxed">
              {#if days}
                Uuli checks daily and moves clean, unused worktrees to {platform.words.trash} after
                {days === 1 ? '1 day' : days + ' days'}, including ignored files. Shared worktrees
                and those with changes stay for review.
              {:else}
                Files stay until you remove them manually.
              {/if}
            </p>
          </div>
          <Dropdown
            class="w-32"
            label="Keep remaining files after archive or deletion"
            disabled={busy}
            value={days}
            options={[1, 7, 14, 30, 90, 0].map((value) => ({
              value,
              label: value === 0 ? 'Indefinitely' : value === 1 ? '1 day' : value + ' days'
            }))}
            onchange={saveDays}
          />
        </div>
      {/if}
      {#if note || !rows || !rows.length}
        <p class="text-caption text-content-muted" role="status">
          {note || (rows ? 'No worktrees here yet.' : 'Reading folders…')}
        </p>
      {:else}
        <ul class="divide-y divide-border-subtle max-h-[55vh] overflow-auto">
          {#each rows as row (row.name)}
            {const status = $derived(details[row.name])}
            <li class="grid gap-1 py-3 px-1 text-small">
              <div class="flex items-baseline gap-2">
                <span class="font-medium wrap-anywhere me-auto">{status?.branch || row.name}</span>
                {#if status?.dirty !== undefined}<span
                    class="text-caption {status.dirty
                      ? 'text-status-caution-label'
                      : 'text-content-secondary'}"
                  >
                    {status.dirty ? 'Changes' : 'Clean'}
                  </span>{/if}
                {#if status?.bytes !== undefined}<span
                    class="text-content-muted text-caption tabular-nums"
                  >
                    {size(status.bytes)}
                  </span>{/if}
              </div>
              {#if row.expires || row.shared}
                <p class="text-caption text-content-secondary">
                  {row.shared
                    ? 'Shared copy. Select all linked chats to clean up.'
                    : row.expires && row.expires <= Date.now()
                      ? 'Retention expired. Review files.'
                      : 'Eligible for cleanup ' + longDayWords(new Date(row.expires!))}
                </p>
              {/if}
              {#if status?.branch}<code class="text-caption text-content-muted wrap-anywhere">
                  {row.name}
                </code>{/if}
              <div class="flex flex-wrap gap-1 items-center">
                {#if row.chat}
                  <a
                    class="me-auto text-accent-label truncate hover:underline"
                    href={'/chats/' + encodeURIComponent(row.chat)}
                  >
                    {chats.list.find((c) => c.id === row.chat)?.title || 'Open chat'}
                  </a>
                {:else}<span class="me-auto text-caption text-content-muted">
                    No linked chat in this profile
                  </span>{/if}
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={busy}
                  onclick={() => void act('open', row)}
                >
                  Open
                </Button>
                {#if platform.macDesktop && row.session && status?.branch}
                  <Button
                    size="sm"
                    variant="quiet"
                    title="Prepare a pull request prompt in this chat"
                    disabled={busy}
                    onclick={() => void act('pull', row)}
                  >
                    Create PR
                  </Button>
                {/if}
                {#if !row.shared && status?.ok}<Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    onclick={() => void act('review', row)}
                  >
                    Clean up
                  </Button>{/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>
{#if review}
  <Confirm
    title="Move this worktree to {platform.words.trash}?"
    confirm="Move to {platform.words.trash}"
    {busy}
    oncancel={() => (review = undefined)}
    onconfirm={() => review && act('trash', review)}
  >
    <code class="wrap-anywhere">{review.name}</code>
    <p>
      {review.active ? 'This ends its work session. ' : ''}{review.dirty
        ? 'The worktree has uncommitted changes. '
        : ''}The whole folder, including ignored files, goes to {platform.words.trash}. Git keeps
      the branch and commits.
    </p>
  </Confirm>
{/if}
