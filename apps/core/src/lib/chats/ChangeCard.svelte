<script lang="ts">
  import { getContext } from 'svelte';
  import { reviewKey, type OpenChanges } from './diff-review.ts';
  const openReview = getContext<OpenChanges | undefined>(reviewKey);
  import { platform } from '#lib/platform.svelte.ts';
  import Confirm from '#lib/ui/Confirm.svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import MediaPreview from './MediaPreview.svelte';
  import CreationCard from './CreationCard.svelte';
  import { seedName } from './creations.ts';
  import FilePreview from './FilePreview.svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';
  import {
    draftMatches,
    changeCard,
    changeGroups,
    changedSomething,
    discardLabel,
    previewLabel,
    savedFileLabel,
    proposedAction
  } from './change-head.ts';
  import { readAgain } from './store.svelte.ts';
  import { workFor, type WorkItem, type WorkSet } from './work.svelte.ts';

  /**
   * What one answer changed on this Mac: each file with its diff, each check and command, and the
   * commit. Waiting changes have Apply and Discard (the click carries the page's one-time code);
   * applied ones have Undo. After a click the chat is read again, and the card draws its set as that
   * read gives it with its answer; a read that fails says so, with Refresh card.
   * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
   */
  let {
    set,
    chat,
    session,
    wholeSet = true,
    reviewable = false,
    latest = false,
    drafts = []
  }: {
    session?: import('./work.svelte.ts').WorkSession | null;
    wholeSet?: boolean;
    reviewable?: boolean;
    latest?: boolean;
    set: WorkSet;
    chat: string;
    drafts?: { text: string }[];
  } = $props();
  const work = $derived(workFor(chat));

  let open = $state<Record<string, boolean>>({});
  let missing = $state<Record<string, boolean>>({});
  let busy = $state(false);
  /** The chat read after a click failed: the card may be behind, and says so. */
  let behind = $state(false);

  /** Reads the chat again, with this card's set as it is now. */
  async function again() {
    busy = true;
    behind = !(await readAgain(chat));
    busy = false;
  }
  const asks = $derived(set.asks ?? []);
  const blocked = $derived(busy || behind);
  const grouped = $derived(changeGroups(set));
  const card = $derived(changeCard(set.items, asks.length));

  const VERB: Record<WorkItem['kind'], string> = {
    edit: 'Changed',
    write: 'Rewrote',
    create: 'New file',
    delete: `Moved to ${platform.words.trash}`,
    move: 'Moved',
    command: 'Ran',
    check: 'Ran the check',
    commit: 'Committed'
  };

  const STATE: Record<WorkItem['state'], string> = {
    waiting: 'Pending',
    applied: 'Done',
    skipped: 'Left as it was',
    undone: 'Undone',
    discarded: 'Dropped',
    failed: 'Did not work'
  };

  async function act(body: Record<string, unknown>, undo = false) {
    if (blocked) return;
    busy = true;
    const run = () =>
      send<{
        ok: boolean;
        message?: string;
        left?: string[];
        continued?: boolean;
        skipped?: number;
      }>(`/api/changes/${set.id}`, 'POST', body);
    const r = undo ? await runUndo(run, toast) : await runSave(run, toast);
    if (r && !r.value.ok && r.value.message) toast(r.value.message);
    if (r?.value.left?.length) toast(r.value.left.join(' '));
    if (body.continue && r?.value.ok && !r.value.continued)
      toast(
        r.value.skipped
          ? 'Some changes were skipped. Checks did not start.'
          : 'Changes saved. The chat could not resume checks.'
      );
    // Saving or restoring a file changes the session’s Git review even
    // when the chat has the same number of messages. Refresh after partial
    // results too, without replacing a different chat’s work view.
    if (r && work.chat === chat && (body.autoSave || work.view?.session)) {
      await work.load(chat);
      if (
        body.autoSave &&
        r.value.ok &&
        work.chat === chat &&
        work.view?.session?.fileSaving === 'auto'
      )
        toast('Auto-save is on. Change it in Session details.');
    }
    await again();
  }

  /** Opens a file or shows it in Finder: only ever this click (rule 4). */
  async function show(
    body: { open: string } | { show: string } | { browser: string; revision?: string }
  ) {
    if (blocked) return;
    busy = true;
    try {
      const r = await send<{ ok: boolean; message?: string }>(
        `/api/changes/${set.id}`,
        'POST',
        body
      );
      if (!r.ok && r.message) toast(r.message);
    } catch {
      toast('Uuli could not reach that file just now.');
    } finally {
      busy = false;
    }
  }

  /** A size in plain words: 34 KB, 1.2 MB. */
  const size = (n: number) =>
    n < 1024
      ? `${n} bytes`
      : n < 1024 * 1024
        ? `${Math.max(1, Math.round(n / 1024))} KB`
        : `${(n / 1024 / 1024).toFixed(1)} MB`;

  /** "New PDF, 2 pages, 34 KB": what a document came out as. */
  const docWords = (i: WorkItem) =>
    i.doc
      ? [
          `${i.kind === 'create' ? 'New' : i.state === 'applied' ? 'Replaced with a' : 'Replace with a'} ${i.doc.name}`,
          i.doc.pages ? `${i.doc.pages} ${i.doc.pages === 1 ? 'page' : 'pages'}` : '',
          i.doc.detail ?? '',
          size(i.doc.bytes)
        ]
          .filter(Boolean)
          .join(', ')
      : '';

  const ended = (i: WorkItem) =>
    i.timedOut
      ? `stopped at its time limit after ${i.seconds} s`
      : `exit ${i.code ?? 'none'} after ${i.seconds} s`;

  const single = $derived(set.items.length === 1 ? set.items[0] : undefined);
  const saved = $derived(single && savedFileLabel(single));
  const review = $derived(single?.state === 'waiting' && !single.folder ? single : undefined);
  const activeSession = $derived(session ?? (work.chat === chat ? work.view?.session : null));
  const allowSaving = $derived(
    review?.allowSessionSaving &&
      set.sessionId &&
      activeSession?.id === set.sessionId &&
      activeSession.fileSaving !== 'auto'
  );
  const only = $derived(set.items.filter((i) => i.state === 'waiting').map((i) => i.id));
  const resumeChecks = $derived(latest && only.length > 0 && set.checksWaiting === only.length);
  let copying = $state(false);
  async function copyPath(path: string) {
    if (copying) return;
    copying = true;
    try {
      await navigator.clipboard.writeText(path);
      toast('File path copied.');
    } catch {
      toast('Couldn’t copy the file path. Select the path to copy it manually.');
    } finally {
      copying = false;
    }
  }

  const file = $derived(
    single && !['command', 'check', 'commit'].includes(single.kind)
      ? single.shown.split('/').pop()
      : undefined
  );
  const risky = $derived(
    set.items.some((i) => i.state === 'waiting' && (i.kind === 'delete' || i.kind === 'write'))
  );
  const failed = $derived(
    set.items.some((i) => i.state === 'failed' || i.timedOut || (i.code != null && i.code !== 0))
  );
  const ran = $derived(
    set.items.length > 0 && set.items.every((i) => i.kind === 'command' || i.kind === 'check')
  );
  const affected = $derived(
    ran
      ? new Set(set.items.flatMap((i) => (i.state === 'applied' ? (i.changed ?? []) : []))).size
      : 0
  );
  const complete = $derived(
    set.items.length > 0 && set.items.every((i) => i.state === 'applied') && !failed
  );
  const pending = $derived(!!card.button || asks.length > 0);
  const heading = $derived(
    file ||
      (pending
        ? card.head
        : affected
          ? affected + (affected === 1 ? ' file changed' : ' files changed')
          : single
            ? proposedAction(single)
            : ran
              ? 'Commands and checks'
              : 'File changes')
  );
  const label = $derived(
    asks.length
      ? 'Folder access'
      : pending
        ? 'Your review'
        : ran
          ? 'Command activity'
          : failed
            ? 'Change failed'
            : complete
              ? (saved ?? 'Done')
              : 'Activity'
  );
  const icons = {
    create: 'file',
    edit: 'pencil',
    write: 'copy',
    move: 'folder',
    delete: 'trash',
    command: 'app',
    check: 'check',
    commit: 'layers'
  } as const;
  let removal = $state<{ target: string | true; path?: string }>();
  const undoLabel = (i: WorkItem) =>
    i.kind === 'create'
      ? 'Remove saved file'
      : i.kind === 'write' || i.kind === 'edit'
        ? 'Restore previous version'
        : 'Undo';
  function requestUndo(item?: WorkItem) {
    if (item?.kind === 'create') removal = { target: item.id, path: item.shown };
    else if (!item && set.items.some((i) => changedSomething(i) && i.kind === 'create'))
      removal = { target: true };
    else void act({ undo: item?.id ?? true }, true);
  }
  function expanded(i: WorkItem) {
    return (
      open[i.id] ??
      (!i.media &&
        ((single?.id === i.id &&
          i.state === 'waiting' &&
          (i.source !== undefined || i.diff.length > 0)) ||
          drafts.some((d) => draftMatches(d.text, i))))
    );
  }
</script>

{#if removal}
  <Confirm
    title={removal.path
      ? `Remove this saved file from your ${platform.words.computer}?`
      : 'Undo these changes and remove newly saved files?'}
    confirm={removal.path ? 'Remove saved file' : 'Undo changes'}
    oncancel={() => (removal = undefined)}
    onconfirm={() => {
      const target = removal?.target;
      removal = undefined;
      if (target && !blocked) void act({ undo: target }, true);
    }}
  >
    {#if removal.path}<p class="wrap-anywhere">{removal.path}</p>{/if}
    <p>Uuli skips files that have changed since it saved them.</p>
  </Confirm>
{/if}

{#snippet pathLine(shown: string, path?: string, compact = false)}
  <button
    type="button"
    class="pressable inline-flex min-h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-6 px-1 text-start align-middle text-small text-content-secondary hover:bg-accent-surface hover:text-accent-label focus-visible:bg-accent-surface focus-visible:text-accent-label"
    aria-label={'Copy file path ' + shown}
    title={'Copy file path · ' + (path ?? shown)}
    onclick={() => void copyPath(path ?? shown)}
  >
    <bdi
      class="copyable cursor-pointer! min-w-0 {compact
        ? 'truncate'
        : 'wrap-anywhere whitespace-pre-wrap'}"
    >
      {shown}
    </bdi>
    <span class="shrink-0"><Icon name="copy" size={15} /></span>
  </button>
{/snippet}

<ActionCard
  busy={busy || copying}
  approval={pending}
  icon={asks.length ? 'folder-plus' : ran ? 'terminal' : single ? icons[single.kind] : 'layers'}
  tone={risky || (failed && !ran) ? 'danger' : pending ? 'review' : complete ? 'done' : 'neutral'}
  {label}
  title={heading}
  meta={review?.why ??
    (file && pending ? card.head : saved && single?.doc ? docWords(single) : undefined)}
>
  {#snippet headerEnd()}
    {#if saved && single}
      <div class="min-w-0 @md:ms-auto @md:max-w-1/2 @md:text-end">
        {@render pathLine(single.shown, single.path, true)}
      </div>
    {/if}
  {/snippet}
  {#if review?.dirty && set.mode === 'session'}
    <p class="text-status-caution-label text-caption">
      This file already has uncommitted changes. Check the diff before saving.
    </p>
  {/if}
  {#if set.expired && grouped.completed}
    <p class="text-caption text-content-muted">Undo history has expired.</p>
  {/if}
  {#each grouped.groups as group (group.label + ('folder' in group ? group.folder.path : ''))}
    {#if grouped.groups.length > 1}
      <h4 class="text-small font-semibold">{group.label}</h4>
    {/if}
    {#if 'folder' in group}
      {const f = $derived(group.folder)}
      <div class="flex flex-wrap items-center gap-2">
        <p class="text-small w-full">
          Allow Uuli to save in <span class="font-medium">{f.shown}</span>? Uuli will remember this
          permission. You’ll review these changes before saving.
        </p>
        <Button
          variant="secondary"
          size="sm"
          disabled={blocked}
          onclick={() => void act({ saveIn: f.path, yes: true })}
        >
          Allow folder access
        </Button>
        <Button
          variant="quiet"
          size="sm"
          disabled={blocked}
          onclick={() => void act({ saveIn: f.path, yes: false })}
        >
          {discardLabel(group.items.length)}
        </Button>
      </div>
    {/if}
    <ul class="flex flex-col gap-1.5">
      {#each group.items as i (i.id)}
        {const preview = $derived(i.kind === 'create')}
        {const draft = $derived(seedName(i.shown.split('.').at(-1)?.toLowerCase() ?? ''))}
        {const showPath = $derived(
          !saved && i.kind !== 'command' && i.kind !== 'check' && i.kind !== 'commit'
        )}
        {const toggle = $derived(
          i.media?.type === 'html' && i.diff.length && i.kind === 'create'
            ? expanded(i)
              ? 'Hide code'
              : 'Show code'
            : previewLabel(i, expanded(i))
        )}
        <li class="flex min-w-0 flex-col gap-2 {saved ? '' : 'action-detail'}">
          {#if !saved || (i.kind !== 'create' && !i.doc && !i.binary)}
            <div class="text-small flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span class="font-medium">
                {i.doc ? docWords(i) : i.state === 'applied' ? VERB[i.kind] : proposedAction(i)}
              </span>
              {#if i.kind === 'command' || i.kind === 'check' || i.kind === 'commit'}
                <code class="bg-surface-inset min-w-0 whitespace-pre-wrap rounded-4 px-1">
                  {i.command}
                </code>
                {#if i.kind !== 'commit' && i.seconds !== undefined}<span
                    class="text-content-muted"
                  >
                    {ended(i)}
                  </span>{/if}
                {#if i.sha}<span class="text-content-muted">
                    {i.sha.slice(0, 8)}, not pushed
                  </span>{/if}
                {#if i.changed?.length && i.kind !== 'commit' && !single}
                  <span class="text-content-muted">
                    {i.changed.length}
                    {i.changed.length === 1 ? 'file' : 'files'} changed
                  </span>
                {/if}
              {:else if !i.doc && !i.binary && (i.kind === 'edit' || i.kind === 'write')}
                {#if reviewable && openReview && i.state === 'applied'}
                  <button
                    class="inline-flex gap-1 rounded-6 px-1 hover:bg-surface-card-hover"
                    title="Review changes"
                    onclick={() => openReview({ turnId: set.message ?? undefined, file: i.path })}
                  >
                    <span class="text-code-added">+{i.added}</span>
                    <span class="text-code-removed">−{i.removed}</span>
                  </button>
                {:else}
                  <span class="text-status-success-label">+{i.added}</span>
                  <span class="text-status-danger-label">−{i.removed}</span>
                {/if}
              {:else if preview && !i.doc && !i.binary && i.state === 'applied'}
                <span class="text-content-muted">{i.added} {i.added === 1 ? 'line' : 'lines'}</span>
              {/if}
              {#if i.state !== 'applied' || (!complete && !changedSomething(i))}
                <span class="text-content-muted text-caption ms-auto">
                  {i.state !== 'waiting'
                    ? STATE[i.state]
                    : i.folder
                      ? 'Needs folder access'
                      : i.kind === 'create' || i.kind === 'edit'
                        ? 'Not saved yet'
                        : STATE.waiting}
                </span>
              {/if}
              {#if showPath}
                <div class="ms-auto min-w-0 max-w-full text-end">
                  {@render pathLine(i.shown, i.path)}
                </div>
              {/if}
            </div>
          {/if}
          {#if (i.kind === 'command' || i.kind === 'check') && i.changed?.length}
            {#if i.changed.length === 1}
              <div class="min-w-0 self-start font-mono">
                {@render pathLine(i.changed[0])}
              </div>
            {:else}
              <details class="text-caption text-content-secondary">
                <summary class="cursor-pointer">View affected files</summary>
                <ul class="max-h-48 overflow-auto font-mono copyable">
                  {#each i.changed as path}<li>{@render pathLine(path)}</li>{/each}
                </ul>
              </details>
            {/if}
          {/if}
          {#if showPath && i.toShown}
            <div class="ms-auto flex min-w-0 max-w-full items-center gap-2 text-end">
              <span class="text-caption text-content-muted">to</span>
              {@render pathLine(i.toShown, i.to)}
            </div>
          {/if}
          {#if i.media}
            {#key i.media.revision}
              <MediaPreview
                setId={set.id}
                itemId={i.id}
                name={i.shown.split('/').at(-1) ?? i.shown}
                media={i.media}
              />
            {/key}
          {:else if i.picture && !set.expired}
            {#if missing[i.id]}
              <p class="text-small text-content-muted">Image preview unavailable.</p>
            {:else}
              <img
                class="max-h-[28rem] max-w-full self-start rounded-10 object-contain"
                src={`/api/changes/${encodeURIComponent(set.id)}?picture=${encodeURIComponent(i.id)}`}
                alt={i.shown.split('/').at(-1)}
                loading="lazy"
                decoding="async"
                onerror={() => (missing[i.id] = true)}
              />
            {/if}
          {/if}
          {#if i.opens || toggle || changedSomething(i)}
            <div class="action-footer">
              {#if i.browser}
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={blocked}
                  title="Opens the saved file outside Uuli’s offline preview"
                  onclick={() => void show({ browser: i.id, revision: i.media?.revision })}
                >
                  <Icon name="external" size={14} /> Open in browser
                </Button>
              {/if}
              {#if i.opens === 'open' && !(i.browser && /[.]html?$/i.test(i.shown))}
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={blocked}
                  onclick={() => void show({ open: i.id })}
                >
                  <Icon name="external" size={14} /> Open
                </Button>
              {/if}
              {#if i.opens}
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={blocked}
                  onclick={() => void show({ show: i.id })}
                >
                  <Icon name="folder" size={15} /> Show in {platform.words.fileManager}
                </Button>
              {/if}
              {#if toggle}
                <Button
                  variant="secondary"
                  size="sm"
                  aria-expanded={expanded(i)}
                  onclick={() => (open[i.id] = !expanded(i))}
                >
                  <Icon name={expanded(i) ? 'chevron-down' : 'chevron-right'} size={14} />
                  {toggle}
                </Button>
              {/if}
              {#if !set.expired && changedSomething(i)}
                <Button
                  variant="quiet"
                  size="sm"
                  class="ms-auto"
                  disabled={blocked}
                  onclick={() => requestUndo(i)}
                >
                  <Icon name="undo" size={14} />
                  {undoLabel(i)}
                </Button>
              {/if}
            </div>
          {/if}
          {#if draft && !set.expired && set.mode === 'ask' && !i.previewOnly && i.state === 'applied' && ['create', 'edit', 'write'].includes(i.kind) && /[\\/]Uuli Drafts[\\/]/i.test(i.shown) && work.chat === chat}
            <CreationCard {chat} item={i.id} file={draft} />
          {/if}
          {#if i.why && i.state === 'waiting' && !review}
            <p class="text-status-caution-label text-caption">{i.why}</p>
          {/if}
          {#if i.note}<p class="text-content-muted text-caption">{i.note}</p>{/if}
          {#if expanded(i) && i.source !== undefined}
            <pre
              class="bg-surface-page text-small max-h-80 overflow-auto rounded-8 px-2 py-1.5 font-mono whitespace-pre-wrap">{i.source}</pre>
          {:else if expanded(i) && preview && !i.media}
            <FilePreview item={i} />
          {:else if expanded(i)}
            <pre
              class="bg-surface-page text-small max-h-80 overflow-auto rounded-8 px-2 py-1.5 font-mono"><code
                >{#each i.diff as d, k (k)}<span
                    class="block {d.op === '+'
                      ? 'text-code-added'
                      : d.op === '-'
                        ? 'text-code-removed'
                        : d.op === '…'
                          ? 'text-content-muted'
                          : ''}">{d.op === '…' ? `⋯ ${d.text}` : `${d.op} ${d.text}`}</span
                  >{/each}</code
              ></pre>
          {/if}
        </li>
      {/each}
    </ul>
  {/each}
  {#if allowSaving}
    <p class="text-caption text-content-secondary">
      Auto-save includes this file, new files and edits in this checkout, even large changes or
      changes after reading other sources. Sensitive changes still need review.
    </p>
  {/if}
  {#if resumeChecks}
    <p class="text-caption text-content-muted">
      Continue with the requested tests or checks after saving. Command permissions stay the same.
    </p>
  {/if}
  {#if card.button || (wholeSet && !set.expired && grouped.completed > 1)}
    <div class="action-footer">
      {#if card.button && set.code}
        {#if resumeChecks}
          <Button
            size="sm"
            disabled={blocked}
            onclick={() => void act({ apply: set.code, only, continue: true })}
          >
            Apply &amp; continue
          </Button>
        {/if}
        <Button
          size="sm"
          variant={resumeChecks ? 'secondary' : 'primary'}
          disabled={blocked}
          onclick={() => void act({ apply: set.code, only })}
        >
          {allowSaving && review?.kind !== 'write' ? 'Save once' : card.button}
        </Button>
        {#if allowSaving}
          <Button
            variant="secondary"
            size="sm"
            disabled={blocked}
            onclick={() => void act({ apply: set.code, only, autoSave: true })}
          >
            <Icon name="rocket" size={15} /> Auto-save this session
          </Button>
        {/if}
        <Button
          variant="quiet"
          size="sm"
          disabled={blocked}
          onclick={() => void act({ discard: set.code, only })}
        >
          {set.items.length > 1 ? discardLabel(grouped.pending) : 'Discard'}
        </Button>
      {/if}
      {#if wholeSet && !set.expired && grouped.completed > 1}
        <Button variant="quiet" size="sm" disabled={blocked} onclick={() => requestUndo()}>
          <Icon name="undo" size={14} /> Undo {grouped.completed} completed changes
        </Button>
      {/if}
    </div>
  {/if}
  {#if behind}
    <p class="text-content-muted text-caption flex flex-wrap items-center gap-2" role="status">
      Uuli couldn’t reload this card. Refresh it to see what changed.
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void again()}>
        Refresh card
      </Button>
    </p>
  {/if}
</ActionCard>
