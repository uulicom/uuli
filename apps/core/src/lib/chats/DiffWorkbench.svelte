<script lang="ts">
  import { Portal } from 'bits-ui';
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import Button from '../ui/Button.svelte';
  import Dropdown from '../ui/Dropdown.svelte';
  import Confirm from '../ui/Confirm.svelte';
  import Icon from '../ui/Icon.svelte';
  import DiffViewControls from './DiffViewControls.svelte';
  import { innerWidth } from 'svelte/reactivity/window';
  import InlineResize from '../ui/InlineResize.svelte';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import { filePane, minFiles } from './workbench.ts';
  import CommitComposer from './CommitComposer.svelte';
  import type WorkBar from './WorkBar.svelte';
  import DiffCanvas from './DiffCanvas.svelte';
  import { stackConflict } from './stack-conflict.svelte.ts';
  import type { OpenChanges } from './diff-review.ts';
  import type { DiffDetail, DiffFile, DiffPage, DiffScope, RevertPreview } from './diff-types.ts';

  let {
    chat,
    secondary = false,
    request,
    active,
    completed,
    header,
    commit,
    oninsert,
    onchange
  }: {
    chat: string;
    secondary?: boolean;
    request: NonNullable<Parameters<OpenChanges>[0]>;
    active: boolean;
    completed: string | null;
    header?: Snippet;
    commit?: ReturnType<WorkBar['commitProps']>;
    oninsert: (s: string) => void;
    onchange: () => void;
  } = $props();
  const root = $derived('/api/chats/' + encodeURIComponent(chat));

  let listing = $state.raw<DiffPage>();
  let member = $state(''),
    folded = $state(false);
  const conflict = $derived(stackConflict.value?.chat === chat ? stackConflict.value : undefined);
  const label = $derived(listing?.members?.find((m) => m.id === member)?.name);
  let file = $state.raw<DiffFile>();
  let detail = $state.raw<DiffDetail>();
  let scope = $state<DiffScope>('working'),
    turn = $state(''),
    query = $state('');
  let mode = $state<'unified' | 'split'>('unified');
  const previews = getPreviewTabs()!;
  let width = $state(0);
  const measureFiles = (preferred?: number) =>
    filePane(preferred, width, innerWidth.current ?? width);
  const widthKey = $derived(secondary ? 'secondaryFileWidth' : 'fileWidth');
  const pane = $derived(measureFiles(previews.layout.right[widthKey]));
  function resizeFiles(next?: number) {
    previews.layout.right[widthKey] = next === undefined ? undefined : measureFiles(next).size;
  }
  const narrow = $derived(width < 680);
  let filesVisible = $state(true);
  let overlayOpen = $state(false);
  const showFiles = $derived(narrow ? overlayOpen : filesVisible);
  $effect(() => {
    if (!narrow) overlayOpen = false;
  });
  let collapsed = $state<string[]>([]);
  let editing = $state(false),
    busy = $state(false),
    loading = $state(false);
  let failure = $state(''),
    detailFailure = $state(''),
    notice = $state('');
  let preview = $state.raw<RevertPreview>();
  let discard = $state(false),
    overwrite = $state(false);
  let recheck = $state(false);
  let focusPath: string | undefined;
  let controller: AbortController | undefined;
  const manual = $derived(preview?.files.some((f) => f.manual));
  const revertPath = $derived(root + '/checkpoints/' + encodeURIComponent(turn) + '/revert');
  const matched = $derived(
    (listing?.files ?? []).filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase()))
  );
  const groups = $derived.by(() => {
    const output = new Map<string, DiffFile[]>();
    for (const f of matched) {
      const dir = f.path.slice(0, f.path.lastIndexOf('/') + 1);
      if (!output.has(dir)) output.set(dir, []);
      output.get(dir)!.push(f);
    }
    return output;
  });
  const keys = { M: 'Modified', A: 'Added', D: 'Deleted', U: 'Untracked' };
  const base = $derived(root + '/diffs');
  const pending = $derived(busy || editing || !!preview || discard);
  function search() {
    const params = new URLSearchParams({ scope });
    if (member && scope !== 'turn') params.set('member', member);
    if (scope === 'turn') params.set('turnId', turn);
    return params;
  }
  async function fetchData<T>(url: string, body?: object): Promise<T> {
    controller?.abort();
    controller = new AbortController();
    const r = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      ...(body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
          }
        : {})
    });
    if (!r.ok)
      throw new Error(
        (await r.json().catch(() => null))?.message ||
          'Couldn’t read these changes. Refresh and try again.'
      );
    return await r.json();
  }
  function problem(e: unknown) {
    return e instanceof Error && !(e instanceof TypeError)
      ? e.message
      : 'Couldn’t reach your project. Refresh to try again.';
  }
  function aborted(e: unknown) {
    return e instanceof Error && e.name === 'AbortError';
  }
  async function select(f: DiffFile) {
    if (pending || loading) return;
    file = f;
    detail = undefined;
    detailFailure = '';
    const params = search();
    params.set('path', f.path);
    params.set('revision', f.revision);
    try {
      detail = await fetchData<DiffDetail>(base + '?' + params);
    } catch (e) {
      if (!aborted(e)) detailFailure = problem(e);
    }
  }
  async function refresh(
    next: DiffScope = scope,
    id = turn,
    target = file?.path,
    update: 'replace' | 'more' | 'check' = 'replace'
  ) {
    if (pending || loading) return;
    const more = update === 'more';
    const background = update === 'check';
    loading = true;
    failure = '';
    detailFailure = '';
    if (!more && !background) {
      if (next === 'turn') member = '';
      if (next !== scope || id !== turn) query = '';
      listing = undefined;
      file = undefined;
      detail = undefined;
      scope = next;
      turn = next === 'turn' ? id : '';
    }
    const params = search();
    if (background && listing && listing.files.length > 100) focusPath = target;
    else if (!more && !background) focusPath = request.file === target ? target : undefined;
    if (focusPath) params.set('focus', focusPath);
    if (more) params.set('offset', String(listing?.files.length ?? 0));
    try {
      const page = await fetchData<DiffPage>(base + '?' + params);
      // A comment can start while the previous revision is still on screen.
      if (background && pending) {
        loading = false;
        recheck = true;
        return;
      }
      if (
        more &&
        listing &&
        (listing.total !== page.total ||
          listing.files.some((f) => page.files.some((n) => n.path === f.path)))
      ) {
        throw new Error('The file list changed. Refresh to see the latest changes.');
      }
      listing = more && listing ? { ...page, files: [...listing.files, ...page.files] } : page;
      loading = false;
      if (!listing.git && scope === 'working' && listing.turns.length) {
        await refresh('turn', listing.turns[0].turnId, target);
        return;
      }
      const choice = listing.files.find((f) => f.path === target) ?? listing.files[0];
      if (!choice) {
        file = undefined;
        detail = undefined;
      } else if (
        background &&
        detail &&
        file?.path === choice.path &&
        file.revision === choice.revision
      ) {
        // Keep the mounted canvas and its scroll position when the file is unchanged.
        file = choice;
      } else if (!more || !detail) await select(choice);
    } catch (e) {
      loading = false;
      if (!aborted(e)) failure = problem(e);
    }
  }
  async function prepare() {
    busy = true;
    failure = '';
    overwrite = false;
    try {
      const plan = await fetchData<RevertPreview>(revertPath);
      if (plan.files.length) preview = plan;
      else notice = 'These files already match the start of this turn.';
    } catch (e) {
      if (!aborted(e)) failure = problem(e);
    } finally {
      busy = false;
    }
  }
  async function apply(action: 'stage' | 'unstage' | 'discard' | 'revert') {
    if (busy || (action === 'revert' && manual && !overwrite)) return;
    busy = true;
    failure = '';
    try {
      const result =
        action === 'revert'
          ? await fetchData<{ ok: true; setAside?: string }>(revertPath, {
              revision: preview!.revision,
              confirm: true,
              overwrite
            })
          : await fetchData<{ ok: true; setAside?: string }>(base, {
              action,
              member: member || undefined,
              path: file!.path,
              revision: file!.revision
            });
      if (!result.ok) throw new Error('Refresh to check your files before trying again.');
      notice = {
        stage: 'File staged.',
        unstage: 'File unstaged.',
        discard: 'Changes discarded.',
        revert: 'Turn reverted.'
      }[action];
      if (result.setAside) notice += ' Previous files saved in ' + result.setAside + '.';
      preview = undefined;
      discard = false;
      busy = false;
      onchange();
      await refresh('working', '');
    } catch (e) {
      preview = undefined;
      discard = false;
      busy = false;
      if (!aborted(e)) failure = problem(e);
    }
  }
  // Revalidate on return and after a turn finishes in the open tab. Coalesce
  // events while a review comment, confirmation or earlier request is active.
  let previousRequest: typeof request | undefined;
  $effect(() => {
    const next = request;
    const visible = active;
    const answer = completed;
    if (previousRequest === next) {
      if (!visible || answer !== null) recheck = true;
    } else {
      previousRequest = next;
      recheck = false;
    }
  });
  $effect(() => {
    if (!active || !recheck || pending || loading) return;
    recheck = false;
    untrack(() => void refresh(scope, turn, file?.path, 'check'));
  });
  $effect(() => {
    const next = request;
    untrack(() => {
      if (editing) {
        notice = 'Add or cancel your comment before opening another change.';
        return;
      }
      if (busy || loading) {
        notice = 'Wait for this review to finish loading, then try the change again.';
        return;
      }
      notice = '';
      query = '';
      member = next.member ?? '';
      folded = false;
      collapsed = [];
      void refresh(
        next.turnId ? 'turn' : next.branch ? 'branch' : 'working',
        next.turnId ?? '',
        next.file
      ).then(() => {
        if (
          next.revert &&
          !member &&
          !listing?.remote &&
          next.turnId &&
          active &&
          previousRequest === next &&
          turn === next.turnId &&
          !failure &&
          !pending &&
          listing
        )
          void prepare();
      });
    });
  });
  onDestroy(() => controller?.abort());
</script>

{#snippet stats(item: { added: number; removed: number })}
  <span class="text-caption inline-flex gap-1 font-medium tabular-nums">
    <span class="text-code-added">+{item.added}</span><span class="text-code-removed">
      −{item.removed}
    </span>
  </span>
{/snippet}
<section
  aria-label="Review changes"
  bind:clientWidth={width}
  inert={!active}
  class="absolute inset-0 z-10 bg-surface-page text-body text-content-primary flex flex-col overflow-hidden"
  class:invisible={!active}
>
  {#if header}<div class="max-h-[30%] shrink-0 overflow-y-auto">{@render header()}</div>{/if}
  <header
    class="change-summary flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.25 border-b border-border-subtle"
  >
    <Button
      size="sm"
      variant="quiet"
      aria-label="Files"
      aria-expanded={showFiles}
      title={showFiles ? 'Hide files' : 'Show files'}
      onclick={() => {
        if (narrow) overlayOpen = !overlayOpen;
        else filesVisible = !filesVisible;
      }}
    >
      <Icon name="list" size={18} />
    </Button>
    {#if listing}
      {#if listing.remote}<span class="text-caption text-content-secondary">
          {listing.remote} · read only
        </span>{/if}
      <Dropdown
        label="Compare changes"
        class="w-auto max-w-[min(100%,17rem)]"
        disabled={pending || loading}
        value={scope === 'turn' ? turn : scope}
        options={[
          ...(listing.git
            ? [
                { value: 'working', label: 'Working tree' },
                { value: 'branch', label: 'Branch' + (listing.base ? ' vs ' + listing.base : '') }
              ]
            : listing.turns.length
              ? []
              : [{ value: 'working', label: 'No turns yet' }]),
          ...listing.turns.map((t, i, turns) => ({
            value: t.turnId,
            label: 'Turn ' + (turns.length - i) + ' · +' + t.added + ' −' + t.removed
          }))
        ]}
        onchange={(choice) => {
          notice = '';
          void (choice === 'working' || choice === 'branch'
            ? refresh(choice, '')
            : refresh('turn', choice));
        }}
      />
      <div class="flex items-center gap-2 text-small text-content-secondary">
        {listing.total}
        {listing.total === 1 ? 'file' : 'files'}
        {@render stats(listing)}
      </div>
    {/if}
    <div class="ms-auto flex items-center gap-1">
      {#if scope === 'turn' && listing?.total && !listing.remote}
        <Button variant="quiet" size="sm" disabled={pending || loading} onclick={prepare}>
          <Icon name="undo" size={14} />Revert to before this turn
        </Button>
      {/if}
      <Button
        size="sm"
        variant="quiet"
        aria-label="Refresh"
        title="Refresh"
        disabled={pending || loading}
        onclick={() => {
          notice = '';
          void refresh();
        }}
      >
        <Icon name="refresh" size={16} />
      </Button>
    </div>
  </header>
  {#if conflict && !listing?.remote}
    <div
      role="status"
      class="px-4 py-3 bg-surface-card border-b border-border-subtle text-small space-y-1"
    >
      <div class="flex items-center gap-2">
        <strong class="flex-1">Rebase paused · {conflict.branch}</strong><Button
          size="sm"
          variant="quiet"
          onclick={() => (stackConflict.value = undefined)}
        >
          Dismiss
        </Button>
      </div>
      <p>
        These files changed on both {conflict.parent} and {conflict.branch}. Resolve the overlap in
        Git before trying again. No branches moved.
      </p>
      <ul class="text-caption text-content-secondary font-mono max-h-28 overflow-y-auto">
        {#each conflict.files as path}<li>{path}</li>{/each}
      </ul>
    </div>
  {/if}
  {#if failure || detailFailure}
    <div
      role="alert"
      class="flex items-center gap-3 px-4 py-2 text-small text-status-caution-label"
    >
      {failure || detailFailure}
      {#if member}<Button
          size="sm"
          variant="secondary"
          onclick={() => {
            member = '';
            folded = false;
            void refresh('working', '');
          }}
        >
          Primary repository
        </Button>{/if}
      {#if scope !== 'working'}<Button
          size="sm"
          variant="secondary"
          disabled={pending}
          onclick={() => refresh('working', '')}
        >
          View working tree
        </Button>{/if}
    </div>
  {:else if recheck && editing}
    <div role="status" class="px-4 py-2 text-small text-content-secondary">
      Changes will refresh when you finish your comment.
    </div>
  {:else if notice}
    <div role="status" class="px-4 py-2 text-small text-content-secondary wrap-anywhere">
      {notice}
    </div>
  {/if}
  {#if listing && (listing.total || listing.members?.length)}
    <div class="relative flex flex-1 min-h-0">
      {#if showFiles}
        <aside
          class="relative flex shrink-0 min-w-0 flex-col gap-2 border-e border-border-subtle p-3"
          class:overlay={narrow}
          style:inline-size={narrow ? undefined : pane.size + 'px'}
        >
          {#if listing.total > 1 || query}
            <input
              class="field text-small w-full h-8 px-3"
              type="search"
              aria-label="Filter files"
              placeholder="Filter files…"
              bind:value={query}
            />
          {/if}
          <div class="flex-1 overflow-y-auto overscroll-contain">
            {#snippet fileList()}
              {#each groups as [folder, items] (folder)}
                {#if folder}
                  <button
                    class="flex w-full items-center gap-1 truncate py-2 px-1 text-caption text-content-secondary hover:text-content-primary"
                    aria-expanded={!collapsed.includes(folder) || !!query}
                    title={folder}
                    onclick={() =>
                      (collapsed = collapsed.includes(folder)
                        ? collapsed.filter((v) => v !== folder)
                        : [...collapsed, folder])}
                  >
                    <Icon
                      name={collapsed.includes(folder) && !query ? 'chevron-right' : 'chevron-down'}
                      size={13}
                      class="shrink-0"
                    />
                    <span class="truncate">{folder.slice(0, -1)}</span>
                  </button>
                {/if}
                {#if !collapsed.includes(folder) || query}
                  {#each items as item (item.path)}
                    <button
                      class="entry change-file text-small pressable hover:bg-surface-card-hover flex w-full items-center gap-2 px-2 py-2 rounded-8 text-start"
                      aria-current={item.path === file?.path ? 'true' : undefined}
                      disabled={pending || loading}
                      title={item.path}
                      onclick={() => {
                        if (narrow) overlayOpen = false;
                        void select(item);
                      }}
                    >
                      <span
                        title={keys[item.status]}
                        class="text-caption font-mono text-content-secondary"
                      >
                        {item.status}
                      </span>
                      <span class="min-w-0 flex-1 truncate">{item.path.slice(folder.length)}</span>
                      {#if item.staged}<Icon
                          name="check"
                          size={13}
                          class="text-status-success-label"
                        />{/if}
                      {#if !item.binary}{@render stats(item)}{/if}
                    </button>
                  {/each}
                {/if}
              {/each}
              {#if !matched.length}<p class="p-2 text-small text-content-secondary">
                  {listing?.total ? 'No matches in these files.' : 'No changes in this view.'}
                </p>{/if}
              {#if listing && listing.files.length < listing.total}
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={pending}
                  busy={loading}
                  onclick={() => refresh(scope, turn, file?.path, 'more')}
                >
                  Load more ({listing.files.length} of {listing.total})
                </Button>
              {/if}
            {/snippet}
            {#if listing.members && !listing.remote}
              {#each listing.members as repo (repo.id)}
                {@const open = member === repo.id && !folded}
                <button
                  type="button"
                  class="pressable hover:bg-surface-card-hover text-small rounded-8 w-full flex gap-2 items-center p-2 font-semibold text-start"
                  aria-expanded={open}
                  disabled={pending || loading}
                  onclick={() => {
                    if (member === repo.id) {
                      folded = !folded;
                      return;
                    }
                    member = repo.id;
                    folded = false;
                    query = '';
                    collapsed = [];
                    void refresh(scope, '');
                  }}
                >
                  <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} /><span
                    class="truncate flex-1"
                  >
                    {repo.name}
                  </span>
                  {#if open}<span class="text-caption text-content-secondary tabular-nums">
                      {listing.total}
                    </span>{/if}
                </button>
                {#if open}<div class="ps-2 mb-2 border-s border-border-subtle">
                    {@render fileList()}
                  </div>{/if}
              {/each}
            {:else}
              {@render fileList()}
            {/if}
          </div>
          {#if !narrow}
            <InlineResize
              label="Resize changed files"
              minimum={minFiles}
              limit={pane.limit}
              width={pane.size}
              resize={resizeFiles}
              grip
            />
          {/if}
        </aside>
      {/if}
      <section class="@container bg-surface-card min-w-0 flex flex-1 flex-col overflow-y-auto">
        {#if file}
          <div
            class="border-b border-border-subtle flex shrink-0 flex-wrap items-center gap-2 px-2.5 py-1.25"
          >
            <div class="flex min-w-0 flex-1 basis-16 items-center gap-2">
              <Icon
                name={file.binary ? 'image' : 'file'}
                size={16}
                class="shrink-0 text-content-secondary"
              />
              <span class="copyable text-small truncate font-medium" title={file.path}>
                {file.path}
              </span>
            </div>
            {#if scope === 'working' && listing.git && !listing.remote}
              {#if file.staged}<Button
                  size="sm"
                  variant="quiet"
                  disabled={pending || loading || !detail}
                  onclick={() => apply('unstage')}
                >
                  Unstage
                </Button>{/if}
              {#if file.unstaged}
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={pending || loading || !detail}
                  onclick={() => (discard = true)}
                >
                  Discard
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={pending || loading || !detail}
                  onclick={() => apply('stage')}
                >
                  {file.staged ? 'Stage all changes' : 'Stage'}
                </Button>
              {/if}
            {/if}
            {#if !file.binary}
              <DiffViewControls
                bind:mode
                comment={!!(!listing.remote && detail?.lines.length && !detail.binary)}
              />
            {/if}
          </div>
          {#if detail}
            {#if detail.truncated}<p class="text-caption text-status-caution-label px-4 py-2">
                Only part of this file is shown.
              </p>{/if}
            {#if detail.binary}
              {#if detail.beforeImage || detail.afterImage}
                <div class="grid grid-cols-2 gap-4 overflow-auto p-4">
                  {#each [detail.beforeImage, detail.afterImage] as image, i}
                    <div class="space-y-3 text-small text-content-secondary">
                      <p>{i ? 'After' : 'Before'}</p>
                      {#if image && /^data:image\/(png|jpeg|gif|webp);base64,/.test(image)}<img
                          src={image}
                          alt={i ? 'Updated version' : 'Original version'}
                          class="max-w-full rounded-8"
                        />
                      {:else}No preview{/if}
                    </div>
                  {/each}
                </div>
              {:else}<p class="m-auto text-small text-content-secondary">
                  Binary file. No text preview.
                </p>{/if}
            {:else if detail.lines.length}
              {#key detail}<DiffCanvas
                  file={file.path}
                  lines={detail.lines}
                  readOnly={!!listing.remote}
                  split={mode === 'split'}
                  bind:editing
                  oninsert={(s) => oninsert(label ? 'Repository ' + label + '\n' + s : s)}
                />{/key}
            {:else}
              <p class="m-auto text-small text-content-secondary">No text changes to show.</p>
            {/if}
          {:else if !detailFailure}<p role="status" class="m-auto text-content-muted">
              Loading file…
            </p>{/if}
        {:else if listing.members}
          <p class="m-auto text-small text-content-secondary">No changes in {label}.</p>
        {/if}
      </section>
    </div>
  {:else if !failure}
    <div class="m-auto flex flex-col items-center gap-2 p-5 text-content-secondary" role="status">
      <Icon name={loading ? 'refresh' : 'check'} size={22} />
      {loading
        ? 'Checking changes…'
        : listing?.git || turn
          ? 'No changes in this view.'
          : 'Your first saved turn will appear here.'}
    </div>
  {/if}
  {#if commit}
    {#key commit.session.id}
      <CommitComposer
        {chat}
        {...commit}
        active={active && scope === 'working' && !member && !listing?.remote}
        committed={() => void refresh()}
      />
    {/key}
  {/if}
  {#if active && preview && !listing?.remote}
    <Portal>
      <Confirm
        wide
        contained
        title="Revert to before this turn?"
        confirm="Revert turn"
        disabled={!!manual && !overwrite}
        {busy}
        oncancel={() => (preview = undefined)}
        onconfirm={() => apply('revert')}
      >
        <p>These files will return to their earlier versions. New files will be set aside.</p>
        <ul class="overflow-y-auto text-small divide-y divide-border-subtle">
          {#each preview.files as item}
            <li class="py-2 wrap-anywhere">
              {item.status === 'A' ? 'Set aside' : item.status === 'D' ? 'Restore' : 'Replace'}
              <strong>{item.path}</strong>{#if item.manual}
                <span class="ms-2 inline-block text-status-caution-label">
                  Changed since this turn
                </span>{/if}
            </li>
          {/each}
        </ul>
        {#if manual}
          <label class="flex items-center gap-2 text-status-caution-label">
            <input type="checkbox" bind:checked={overwrite} /> Replace later edits too
          </label>
        {/if}
      </Confirm>
    </Portal>
  {:else if active && discard && file}
    <Portal>
      <Confirm
        title="Discard unstaged changes?"
        confirm="Discard changes"
        {busy}
        oncancel={() => (discard = false)}
        onconfirm={() => apply('discard')}
      >
        <p class="wrap-anywhere">{file.path}</p>
        <p>
          {file.status === 'U'
            ? 'This new file will be set aside.'
            : 'The file will return to the staged version.'}
        </p>
      </Confirm>
    </Portal>
  {/if}
</section>

<style>
  .entry[aria-current] {
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
    font-weight: 600;
  }
  aside.overlay {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    z-index: 10;
    background: var(--color-surface-page);
  }
</style>
