<script lang="ts">
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { getContext } from 'svelte';
  import { reviewKey, type OpenChanges } from './diff-review.ts';
  const openReview = getContext<OpenChanges | undefined>(reviewKey);
  import { platform } from '#lib/platform.svelte.ts';
  import { send } from '../api.ts';
  import CheckoutFile from './CheckoutFile.svelte';
  import { renderFilePreview } from '../ui/markdown.ts';
  import CommandApproval from './CommandApproval.svelte';
  import { tick, type Snippet } from 'svelte';
  import { clock } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { WorkSession } from './work.svelte.ts';

  let {
    chat,
    canContinue = false,
    session,
    post,
    busy,
    activity,
    answering,
    read
  }: {
    chat: string;
    canContinue?: boolean;
    session: WorkSession;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    busy: boolean;
    activity?: Snippet;
    answering: boolean;
    read: (ending?: boolean) => Promise<void>;
  } = $props();

  const uid = $props.id();
  let now = $state(Date.now());
  const deadline = $derived(Date.parse(session.ends));
  const remaining = $derived(session.developerSession ? Infinity : deadline - now);
  const soon = $derived(remaining <= 30 * 60_000);
  const until = $derived(clock(new Date(session.ends)));
  const when = $derived(
    until + (new Date(deadline).toDateString() !== new Date(now).toDateString() ? ' tomorrow' : '')
  );
  $effect(() => {
    if (session.developerSession) return;
    const end = deadline;
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      const current = Date.now();
      now = current;
      const left = end - current;
      if (left <= 0) {
        void read();
        return;
      }
      timer = setTimeout(update, Math.min(left, 30_000));
    }
    update();
    window.addEventListener('focus', updateOnFocus);
    function updateOnFocus() {
      clearTimeout(timer);
      update();
    }
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', updateOnFocus);
    };
  });
  const grant = $derived(!answering && !session.requestId ? session.grant : undefined);
  const pending = $derived(
    !!grant || (!!session.requestId && session.commands && !session.commandsFine)
  );
  const folder = $derived(session.folder.split('/').at(-1));
  const count = $derived(session.files.length);
  const total = $derived(count + session.excluded);
  let panel = $state<'details' | 'changes' | null>(null);
  let message = $state('');
  const native = $derived(session.native === 'Native tools');
  let diff = $state('');
  let loadingDiff = $state(false);
  async function viewDiff() {
    const version = revision;
    const review = session.review;
    loadingDiff = true;
    try {
      const result = await send<{ patch?: string; error?: string }>(
        `/api/chats/${encodeURIComponent(chat)}/work`,
        'POST',
        { viewDiff: true, session: session.id, files: [...selected], review }
      );
      if (revision === version && review === session.review)
        diff = result.patch || result.error || 'No changes to show.';
    } catch {
      if (revision === version) diff = 'Couldn’t load the diff. Refresh and try again.';
    } finally {
      loadingDiff = false;
    }
  }
  $effect(() => {
    if (!native || busy) return;
    const refresh = () => void read();
    window.addEventListener('focus', refresh);
    const timer = answering || panel === 'changes' ? setInterval(refresh, 5000) : undefined;
    return () => {
      window.removeEventListener('focus', refresh);
      clearInterval(timer);
    };
  });

  const optional = $derived(session.exclusions.filter((g) => g.selectable).flatMap((g) => g.paths));
  const eligible = $derived([...session.files, ...optional]);
  let choice = $state.raw<{ review: string; files: Set<string> }>();
  const stale = $derived(!!choice && choice.review !== session.review);
  const selected = $derived(
    stale ? new Set<string>() : (choice?.files ?? new Set(native ? [] : session.files))
  );
  const extra = $derived(optional.filter((f) => selected.has(f)));
  let confirmingReview = $state<string>();
  const commitLabel = $derived(
    selected.size
      ? `Commit ${selected.size.toLocaleString()} ${selected.size === 1 ? 'file' : 'files'} locally`
      : 'Commit locally'
  );

  let generating = $state(false);
  let draftError = $state('');
  let revision = 0;
  let generated = '';
  function invalidateDraft() {
    revision++;
    draftError = '';
    if (generated && message === generated) message = '';
    generated = '';
  }
  async function suggest() {
    if (generating || busy || stale || !selected.size || message.trim()) return;
    const snapshot = { session: session.id, review: session.review, files: [...selected] };
    const id = chat;
    const version = revision;
    generating = true;
    draftError = '';
    try {
      const result = await send<{ message?: string; error?: string }>(
        `/api/chats/${encodeURIComponent(id)}/work/message`,
        'POST',
        snapshot
      );
      if (id !== chat || session.id !== snapshot.session || version !== revision || message.trim())
        return;
      if (snapshot.review !== session.review || stale) {
        draftError = 'The files changed. Review them and try again.';
        return;
      }
      if (result.message) message = generated = result.message;
      else draftError = result.error ?? 'Couldn’t draft a message. Try again.';
    } catch {
      if (version === revision)
        draftError = 'Couldn’t draft a message. Try again or write your own.';
    } finally {
      generating = false;
    }
  }
  function choose(paths: string[], include: boolean) {
    invalidateDraft();
    diff = '';
    const files = new Set(selected);
    for (const path of paths) {
      if (include) files.add(path);
      else files.delete(path);
    }
    confirmingReview = undefined;
    choice = { review: session.review, files };
  }

  function showChanges() {
    if (!choice) choice = { review: session.review, files: new Set(native ? [] : session.files) };
    panel = 'changes';
  }
  let detailsButton: HTMLButtonElement;
  let changesButton = $state<HTMLButtonElement>();
  let confirming = $state(false);
  let cleanup = $state<WorkSession['cleanup']>();
  let cleanupEnabled = $state(false);
  let method = $state<'trash' | 'permanent'>('trash');
  const permanent = $derived(cleanupEnabled && method === 'permanent');
  const removeToken = $derived(
    cleanupEnabled && cleanup && 'token' in cleanup && !answering
      ? permanent
        ? cleanup.deleteToken
        : cleanup.token
      : undefined
  );
  let checking = $state(false);

  // Never change a pending cleanup confirmation into a different action.
  $effect(() => {
    if (answering && confirming && cleanupEnabled && !busy) confirming = false;
  });

  async function checkBeforeEnding() {
    checking = true;
    try {
      cleanupEnabled = false;
      method = 'trash';
      await read(session.isolated);
      await tick();
      cleanup = session.cleanup;
      confirming = true;
    } finally {
      checking = false;
    }
  }

  function close() {
    const trigger = panel === 'changes' ? changesButton : detailsButton;
    panel = null;
    (trigger ?? detailsButton).focus();
  }

  async function commit(confirmed = false) {
    if (busy || generating || stale || session.unavailable || !selected.size) return;
    if (confirmed && confirmingReview !== session.review) return;
    if (extra.length && !confirmed) {
      confirmingReview = session.review;
      return;
    }
    if (
      await post({
        session: session.id,
        review: session.review,
        files: [...selected],
        ...(extra.length ? { confirmUnverified: true } : {}),
        commit: message.trim() || 'Changes made with Uuli'
      })
    ) {
      invalidateDraft();
      message = '';
      diff = '';
      choice = undefined;
      panel = null;
    }
    confirmingReview = undefined;
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (
      panel &&
      e.key === 'Escape' &&
      !e.defaultPrevented &&
      !e.isComposing &&
      !document.querySelector('dialog[open], [aria-modal="true"]')
    )
      close();
  }}
/>

{#snippet paths(files: string[], disabled = false)}
  <ul
    class="text-caption border-border-subtle bg-surface-page rounded-10 divide-border-subtle max-h-[15vh] overflow-y-auto divide-y border"
  >
    {#each files as path (path)}
      <li class="flex items-center gap-1">
        <label
          class="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 {disabled
            ? 'text-content-muted'
            : 'hover:bg-accent-surface cursor-pointer'}"
        >
          {#if !disabled}<input
              type="checkbox"
              class="accent-(--color-accent) size-4 shrink-0"
              disabled={busy}
              checked={selected.has(path)}
              onchange={(e) => choose([path], e.currentTarget.checked)}
            />{/if}
          <bdi class="copyable min-w-0 font-mono break-all whitespace-pre-wrap">{path}</bdi>
        </label>
        {#if native && !disabled}<CheckoutFile {chat} session={session.id} file={path} />{/if}
      </li>
    {/each}
  </ul>
{/snippet}

{#if confirmingReview && confirmingReview === session.review && !stale}
  <Confirm
    title="Include all edits in these files?"
    confirm={commitLabel}
    {busy}
    danger={false}
    oncancel={() => (confirmingReview = undefined)}
    onconfirm={() => commit(true)}
  >
    <p>
      These files may contain earlier edits or partial command results. The commit includes their
      current contents.
    </p>
    <ul
      class="text-caption bg-surface-page rounded-10 max-h-[25vh] overflow-y-auto p-3 font-mono break-all"
    >
      {#each extra as path (path)}<li><bdi>{path}</bdi></li>{/each}
    </ul>
  </Confirm>
{/if}

{#if confirming}
  <Confirm
    title={permanent ? 'Permanently delete this worktree?' : 'End this work session?'}
    confirm={permanent ? 'Delete Permanently' : removeToken ? 'Move to Trash' : 'End session'}
    danger={permanent}
    {busy}
    oncancel={() => {
      if (!busy) confirming = false;
    }}
    onconfirm={async () => {
      if (busy || (cleanupEnabled && !removeToken)) return;
      if (
        (await post({
          stop: true,
          session: session.id,
          ...(removeToken
            ? permanent
              ? { deletePermanently: removeToken }
              : { trash: removeToken }
            : {})
        })) ||
        removeToken
      )
        confirming = false;
    }}
  >
    {#if session.unavailable}
      <p>Uuli couldn’t check Git for uncommitted changes.</p>
    {:else if total}
      <p class="font-medium text-content-primary">
        {total.toLocaleString()}
        {total === 1 ? 'file has' : 'files have'} uncommitted changes.
      </p>
    {/if}
    {#if session.excluded > optional.length}
      <p>Some files need separate review in Git.</p>
    {/if}
    {#if session.isolated}
      {#if !total && cleanup && 'dirty' in cleanup && cleanup.dirty}
        <p class="text-content-primary font-medium">This worktree has uncommitted changes.</p>
      {/if}
      <p class="text-caption break-all font-mono">{session.folder}</p>
      {#if answering}
        <p>Finish or stop the answer before cleaning up this worktree.</p>
      {:else if cleanup && 'token' in cleanup}
        <div class="flex flex-wrap items-center justify-between gap-2 py-1">
          <label
            class="text-content-primary text-small flex cursor-pointer items-center gap-2 font-medium"
          >
            <input
              type="checkbox"
              disabled={busy}
              class="accent-(--color-accent) size-4 shrink-0"
              bind:checked={cleanupEnabled}
              onchange={() => (method = 'trash')}
            />
            Cleanup worktree
          </label>
          <fieldset
            aria-label="Cleanup method"
            disabled={busy || !cleanupEnabled}
            class="border-border-subtle bg-surface-sunken text-caption flex min-w-0 rounded-10 border p-0.5 font-medium disabled:opacity-60"
          >
            {#each ['trash', 'permanent'] as option}
              <label class="flex min-w-0 cursor-pointer has-disabled:cursor-default">
                <input
                  type="radio"
                  class="peer sr-only"
                  name="{uid}-cleanup"
                  value={option}
                  bind:group={method}
                />
                <span
                  class="grid place-content-center rounded-8 px-2 py-1.5 text-center peer-focus-visible:outline-2 peer-focus-visible:outline-accent
                  {option === 'permanent'
                    ? 'peer-checked:bg-status-danger-surface peer-checked:text-status-danger-label peer-checked:inset-ring-1 peer-checked:inset-ring-status-danger'
                    : 'peer-checked:bg-surface-page peer-checked:text-accent-label peer-checked:shadow-1'}"
                >
                  {option === 'trash' ? 'Move to Trash' : 'Delete Permanently'}
                </span>
              </label>
            {/each}
          </fieldset>
        </div>
      {:else}
        <p>{cleanup?.reason ?? 'Uuli couldn’t verify this worktree for cleanup.'}</p>
      {/if}
      {#if permanent}
        <p role="alert" class="text-status-danger-label font-medium">
          This ends the session and permanently deletes the folder, including uncommitted and
          ignored files. You can’t undo this.
        </p>
        <p>Your branch and commits stay in Git.</p>
      {:else if removeToken}
        <p>
          This ends the session and moves the whole folder to Trash, including uncommitted and
          ignored files. Your branch and commits stay in Git.
        </p>
      {:else}
        <p>Your worktree, branch and edits stay on this {platform.words.computer}.</p>
      {/if}
    {:else}
      <p>Session permissions end. Your files stay in this folder.</p>
      {#if answering}<p>To interrupt the current answer, use Stop answering.</p>{/if}
    {/if}
    {#if count || session.excluded || session.unavailable}
      <button
        type="button"
        disabled={busy}
        class="text-accent-label self-start font-medium hover:underline"
        onclick={() => {
          confirming = false;
          showChanges();
        }}
      >
        Review changes first
      </button>
    {/if}
  </Confirm>
{/if}

{#snippet endSession()}
  <Button
    variant="quiet"
    size="sm"
    disabled={busy}
    title={session.isolated ? 'Choose whether to keep this worktree' : undefined}
    busy={checking}
    onclick={checkBeforeEnding}
  >
    End session
  </Button>
{/snippet}

<section
  aria-label="Work session"
  aria-busy={busy}
  class="text-small mx-auto mb-2 w-full max-w-[44rem] {pending || panel ? 'card' : ''}"
>
  {#if grant}
    {@const allow = { session: session.id, [grant.kind]: true, answerId: grant.answerId }}
    <div class="border-border-subtle flex flex-wrap items-center gap-2 border-b px-3.5 py-3">
      <div class="min-w-0 flex-[1_1_17rem]">
        <h3 class="font-semibold">
          {grant.kind === 'commandsFine'
            ? 'Allow checks and commands?'
            : grant.kind === 'fetchesFine'
              ? 'Allow package and Git downloads?'
              : 'Allow local commits?'}
        </h3>
        <p class="text-content-secondary">
          {grant.kind === 'commandsFine'
            ? 'Commands can read and edit files here.'
            : grant.kind === 'fetchesFine'
              ? 'Package managers and Git can use the internet.'
              : 'Uuli can commit its changes here without asking again. This does not allow pushing.'}
          Access lasts until {session.developerSession
            ? 'you end the session or turn off Developer Mode'
            : when}.
        </p>
      </div>
      <div class="ms-auto flex flex-wrap gap-1">
        {#if canContinue}
          <Button size="sm" disabled={busy} onclick={() => void post({ ...allow, continue: true })}>
            {scopeLabels.continue}
          </Button>
          <Button variant="secondary" size="sm" disabled={busy} onclick={() => void post(allow)}>
            Allow only
          </Button>
        {:else}
          <Button size="sm" disabled={busy} onclick={() => void post(allow)}>Allow</Button>
        {/if}
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          onclick={() => void post({ session: session.id, dismissGrant: grant.answerId })}
        >
          {scopeLabels.no}
        </Button>
      </div>
    </div>
  {:else if pending}
    <CommandApproval {session} {post} {busy} />
  {/if}

  <div
    class="text-content-muted flex flex-wrap items-center gap-x-2 gap-y-1 {pending || panel
      ? 'p-1.5'
      : ''}"
  >
    <div
      class="flex min-w-0 {answering && soon
        ? 'flex-[1_1_15rem]'
        : 'flex-[1_1_19rem]'} items-center gap-1"
    >
      <button
        type="button"
        bind:this={detailsButton}
        class="pressable row flex min-w-0 items-center gap-1.5 px-2 py-1.5 text-start font-medium hover:text-content-primary {panel ===
        'details'
          ? 'bg-surface-inset text-content-primary'
          : ''}"
        aria-expanded={panel === 'details'}
        aria-label={'Session details for ' + session.folder}
        title={panel ? undefined : [session.folder, session.branch].filter(Boolean).join(' · ')}
        onclick={() => (panel = panel === 'details' ? null : 'details')}
      >
        {#if busy}<span class="text-accent-label" role="status">Updating…</span>{:else}<Icon
            name={session.isolated ? 'layers' : 'folder'}
            size={15}
            class="shrink-0"
          />{/if}
        <span class="truncate">{folder}</span>
        <Icon
          name={panel === 'details' ? 'chevron-down' : 'chevron-right'}
          size={14}
          class="shrink-0"
        />
      </button>
      {#if count || session.excluded || session.unavailable || panel === 'changes'}
        <button
          type="button"
          bind:this={changesButton}
          class="pressable row text-accent-label text-caption shrink-0 px-2 py-1.5 font-medium {panel ===
          'changes'
            ? 'bg-accent-surface'
            : ''}"
          aria-expanded={panel === 'changes'}
          onclick={() => (panel === 'changes' ? close() : showChanges())}
        >
          {panel === 'changes'
            ? 'Hide changes'
            : session.blocked || session.unavailable
              ? 'Check files'
              : 'Review changes'}
        </button>
      {/if}
    </div>
    {#if activity}{@render activity()}{/if}
    {#if (!answering && !pending) || soon}
      <button
        type="button"
        class="row pressable text-caption ms-auto flex items-center gap-1.5 px-2 py-1.5 {soon
          ? 'bg-status-caution-surface text-status-caution-label'
          : 'hover:text-content-primary'}"
        title={session.developerSession
          ? 'Review session access'
          : 'Review and renew session access'}
        aria-expanded={panel === 'details'}
        onclick={() => (panel = panel === 'details' ? null : 'details')}
      >
        <Icon name="clock" size={14} />
        {#if session.developerSession}Developer Mode{:else if soon}{remaining <= 0
            ? 'Access ended'
            : 'Access ends in ' + Math.ceil(remaining / 60_000) + ' min'}
        {:else}{session.commands
            ? (session.commandsFine ? 'Commands on' : 'Commands off') + ' · Until ' + when
            : 'Access until ' + when}{/if}
      </button>
    {/if}
    {#if !answering}{@render endSession()}{/if}
  </div>
  {#if panel}
    <div
      class="border-border-subtle max-h-[35vh] has-[details[open]]:max-h-[50vh] overflow-y-auto border-t px-3.5 {panel ===
        'changes' &&
      eligible.length &&
      !session.unavailable
        ? ''
        : 'pb-3.5'}"
    >
      <div class="bg-surface-card sticky top-0 flex items-center gap-2 py-2">
        <h3 class="text-body font-semibold">
          {#if panel === 'details'}Session details
          {:else if session.unavailable || !total}Session changes
          {:else}{total.toLocaleString()} {total === 1 ? 'changed file' : 'changed files'}{/if}
        </h3>
        {#if panel === 'changes' && openReview}
          <Button variant="quiet" size="sm" onclick={() => openReview()}>View diff</Button>
        {/if}
        {#if panel === 'changes' && session.branch}
          <span
            class="text-caption text-content-muted min-w-0 flex-1 truncate font-mono"
            title={session.branch}
          >
            {session.branch}
          </span>
        {/if}
        <Button
          variant="quiet"
          size="sm"
          class="ms-auto w-7 px-0"
          aria-label={panel === 'details' ? 'Close session details' : 'Close changes'}
          title="Close (Esc)"
          onclick={close}
        >
          <Icon name="x" size={16} />
        </Button>
      </div>
      {#if panel === 'changes'}
        {#if session.unavailable}
          <p role="status">
            Uuli couldn’t check Git. <Button variant="quiet" size="sm" onclick={() => void read()}>
              Try again
            </Button>
          </p>
        {:else}
          {#if stale}
            <p role="status" class="text-small mb-2">
              The files changed. Select the files you want to commit again.
            </p>
          {/if}
          {#if eligible.length}
            <div class="text-small mb-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span class="me-auto font-medium" aria-live="polite">
                {selected.size.toLocaleString()} of {total.toLocaleString()} selected
              </span>
              <button
                type="button"
                class="text-accent-label enabled:hover:underline disabled:opacity-50"
                disabled={busy || selected.size === eligible.length}
                onclick={() => choose(eligible, true)}
              >
                Select all
              </button>
              <button
                type="button"
                class="text-accent-label enabled:hover:underline disabled:opacity-50"
                disabled={busy || generating || !selected.size}
                onclick={() => choose(eligible, false)}
              >
                Deselect all
              </button>
            </div>
          {/if}
          {#if native && count}
            <p class="text-caption text-content-secondary mb-1">
              All checkout changes are listed, including earlier edits. Select whole files to
              commit.
            </p>
            <Button
              variant="quiet"
              size="sm"
              disabled={loadingDiff || stale || !selected.size}
              onclick={() => (diff ? (diff = '') : void viewDiff())}
            >
              {loadingDiff ? 'Loading diff…' : diff && !stale ? 'Hide diff' : 'View selected diff'}
            </Button>
            {#if diff && !stale}<div
                class="markdown text-caption copyable bg-surface-inset rounded-8 mb-2 max-h-[20vh] overflow-auto p-2"
              >
                {@html renderFilePreview('changes.diff', diff)}
              </div>{/if}
          {/if}
          {#if count}{@render paths(session.files)}{/if}
          {#each session.exclusions as group}
            {@const included = group.paths.filter((f) => selected.has(f)).length}
            <details class="text-small mt-2 {group.selectable ? 'peer' : ''}">
              <summary class="text-content-secondary cursor-pointer font-medium py-1">
                {#if group.selectable}
                  Review edits · {included.toLocaleString()} of {group.paths.length.toLocaleString()}
                  selected
                {:else}
                  Review in Git · {group.paths.length.toLocaleString()}
                {/if}
              </summary>
              <p class="text-caption text-content-secondary my-1.5">{group.reason}</p>
              {#if group.selectable}
                {@const all = included === group.paths.length}
                <button
                  type="button"
                  class="text-accent-label mb-2 hover:underline"
                  disabled={busy}
                  onclick={() => choose(group.paths, !all)}
                >
                  {all ? 'Deselect these files' : 'Select these files'}
                </button>
              {/if}
              {@render paths(group.paths, !group.selectable)}
            </details>
          {/each}
          {#if extra.length}
            <p class="text-caption text-content-secondary mt-1 peer-open:hidden" role="status">
              Includes {extra.length.toLocaleString()} additional {extra.length === 1
                ? 'file'
                : 'files'}. You’ll confirm before committing.
            </p>
          {/if}
          {#if !total}
            <p class="text-content-muted">No files ready to commit from this session.</p>
          {:else if eligible.length}
            <form
              class="bg-surface-card sticky bottom-0 flex flex-wrap items-center justify-end gap-2 pt-2 pb-3.5"
              onsubmit={(e) => {
                e.preventDefault();
                void commit();
              }}
            >
              <input
                class="field text-small h-8 min-w-0 flex-[1_1_12rem] px-2.5"
                placeholder="Commit message"
                aria-label="Commit message"
                bind:value={message}
                oninput={() => {
                  revision++;
                  generated = '';
                  draftError = '';
                }}
              />
              <button
                type="button"
                class="pressable text-accent-label enabled:hover:bg-accent-surface rounded-8 grid size-8 shrink-0 place-items-center disabled:opacity-50"
                disabled={busy || generating || !selected.size || stale || !!message.trim()}
                title={message.trim()
                  ? 'Clear the message to draft another'
                  : 'Draft with this chat’s AI using selected changes'}
                aria-label={generating ? 'Drafting commit message' : 'Draft commit message with AI'}
                aria-busy={generating}
                onclick={suggest}
              >
                <Icon
                  name={generating ? 'clock' : 'sparkle'}
                  size={18}
                  class={generating ? 'animate-pulse' : ''}
                />
              </button>
              <Button
                size="sm"
                class="h-8"
                type="submit"
                variant={pending ? 'secondary' : 'primary'}
                disabled={busy || generating || !selected.size}
              >
                {commitLabel}
              </Button>
              {#if draftError || generating}<p
                  role="status"
                  class="text-caption text-content-secondary basis-full"
                >
                  {draftError || 'Drafting from selected changes…'}
                </p>{/if}
            </form>
          {/if}
        {/if}
      {:else}
        <dl class="text-caption mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
          <dt class="text-content-muted">{session.isolated ? 'Worktree' : 'Folder'}</dt>
          <dd class="copyable break-all">{session.folder}</dd>
          {#if session.base}<dt class="text-content-muted">Started from</dt>
            <dd class="font-mono">{session.base}</dd>{/if}
          {#if session.native}<dt class="text-content-muted">Access</dt>
            <dd>
              {session.native} · Connected tools {session.connectors === false
                ? 'off'
                : 'follow profile'}
            </dd>{/if}
          {#if session.services}
            <dt class="text-content-muted">Last turn</dt>
            <dd class="break-all">
              {#each session.services as service}
                <div>{service.name} · {service.status}</div>
              {:else}No external tools supplied. Check the profile’s connected tools and sign-in.{/each}
            </dd>
          {/if}
          {#if session.branch}
            <dt class="text-content-muted">Branch</dt>
            <dd class="copyable font-mono break-all">{session.branch}</dd>
          {/if}
        </dl>
        <div class="border-border-subtle divide-border-subtle divide-y border-y">
          {#if session.developerSession}
            <p class="text-caption text-content-muted py-2">
              Access stays on until you end this session or turn off Developer Mode.
            </p>
          {:else}
            <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2">
              <div class="min-w-0 flex-1 basis-56">
                <p class="font-medium">Session access until {when}</p>
                <p class="text-caption text-content-muted">
                  Renew current permissions for 8 hours from now. When access ends, servers stop and
                  your files stay here.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy || remaining <= 0}
                onclick={() => void post({ session: session.id, renew: true, ends: session.ends })}
              >
                Renew for 8 hours
              </Button>
            </div>
          {/if}
          <div class="flex flex-wrap items-center justify-between gap-3 py-2">
            <div class="min-w-0 flex-1 basis-56">
              <p class="font-medium">New files and edits</p>
              <p class="text-caption text-content-muted">
                Auto-save includes large edits and changes after reading other sources in this
                checkout. Sensitive files still need review.
              </p>
            </div>
            {#key busy}
              <Dropdown
                label="New files and edits"
                size="sm"
                disabled={busy}
                value={session.fileSaving ?? 'default'}
                options={[
                  { value: 'default', label: 'Use my settings' },
                  { value: 'review', label: 'Ask every time' },
                  { value: 'auto', label: 'Auto-save this session' }
                ]}
                onchange={(fileSaving) => void post({ session: session.id, fileSaving })}
              />
            {/key}
          </div>
          <div class="flex items-center justify-between gap-3 py-2">
            <div>
              <p class="font-medium">Connected tools</p>
              <p class="text-caption text-content-muted" id="{uid}-connections">
                Use this profile’s tools and approval rules for this session.
              </p>
            </div>
            {#key busy}<Toggle
                label="Connected tools"
                describedBy="{uid}-connections"
                disabled={busy || answering}
                checked={session.connectors !== false}
                onchange={(connectors) => void post({ session: session.id, connectors })}
              />{/key}
          </div>
          {#if session.commands && !session.requestId}
            <div class="flex items-center justify-between gap-3 py-2">
              <div>
                <p class="font-medium">Checks and commands</p>
                <p class="text-caption text-content-muted" id="{uid}-commands">
                  Can read and edit files here for this session.
                </p>
              </div>
              {#key busy}
                <Toggle
                  label="Checks and commands"
                  describedBy="{uid}-commands"
                  disabled={busy ||
                    (!session.commandsFine &&
                      permits.asks.some((a) => a.chat === chat && a.local?.commands))}
                  checked={session.commandsFine}
                  onchange={(commandsFine) => void post({ session: session.id, commandsFine })}
                />
              {/key}
            </div>
          {/if}
          {#if session.commands && session.commandsFine && session.fetches}
            <div class="flex items-center justify-between gap-3 py-2">
              <div>
                <p class="font-medium">Package downloads</p>
                <p class="text-caption text-content-muted" id="{uid}-fetches">
                  Package managers and Git can use the internet.
                </p>
              </div>
              {#key busy}
                <Toggle
                  label="Package downloads"
                  describedBy="{uid}-fetches"
                  disabled={busy ||
                    (!session.fetchesFine &&
                      permits.asks.some((a) => a.chat === chat && a.local?.downloads))}
                  checked={!!session.fetchesFine}
                  onchange={(fetchesFine) => void post({ session: session.id, fetchesFine })}
                />
              {/key}
            </div>
          {/if}
          <div class="flex flex-wrap items-center justify-between gap-1 py-2">
            <p class="text-caption text-content-secondary">
              {session.commitsFine ? 'Local commits are allowed.' : 'Commits need your approval.'} Moves
              and deletions wait for Apply.
            </p>
            {#if session.commitsFine}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onclick={() => void post({ session: session.id, commitsFine: false })}
              >
                Ask before commits
              </Button>
            {/if}
          </div>
        </div>
        {#if session.isolated || answering}
          <div class="mt-2 flex flex-wrap items-center justify-end gap-1">
            {#if session.isolated}<p class="text-content-muted text-caption me-auto">
                End session keeps your worktree unless you choose cleanup.
              </p>{/if}
            {#if answering}{@render endSession()}{/if}
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</section>
