<script lang="ts">
  import { Portal } from 'bits-ui';
  import { send } from '../api.ts';
  import CheckoutFile from './CheckoutFile.svelte';
  import { renderFilePreview } from '../ui/markdown.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Button from '#lib/ui/Button.svelte';
  import type { WorkSession } from './work.svelte.ts';
  let {
    chat,
    session,
    busy,
    post,
    read,
    active,
    committed
  }: {
    chat: string;
    session: WorkSession;
    busy: boolean;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    read: () => Promise<void>;
    active: boolean;
    committed: () => void;
  } = $props();

  let expanded = $state(false);
  $effect(() => {
    if (!active) {
      confirmingReview = undefined;
      return;
    }
    if (busy) return;
    if (!choice && eligible.length)
      choice = { review: session.review, files: new Set(native ? [] : session.files) };
    const timer = native ? setInterval(() => void read(), 5000) : undefined;
    return () => clearInterval(timer);
  });
  const count = $derived(session.files.length);
  const total = $derived(count + session.excluded);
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

  async function commit(confirmed = false) {
    if (
      !active ||
      !message.trim() ||
      busy ||
      generating ||
      stale ||
      session.unavailable ||
      !selected.size
    )
      return;
    if (confirmed && confirmingReview !== session.review) return;
    if (!confirmed) {
      confirmingReview = session.review;
      return;
    }
    if (
      await post({
        session: session.id,
        review: session.review,
        files: [...selected],
        ...(extra.length ? { confirmUnverified: true } : {}),
        commit: message.trim()
      })
    ) {
      invalidateDraft();
      message = '';
      diff = '';
      choice = undefined;
      expanded = false;
      committed();
    }
    confirmingReview = undefined;
  }
</script>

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

{#if active && confirmingReview && confirmingReview === session.review && !stale}
  <Portal>
    <Confirm
      title={'Commit ' +
        selected.size +
        ' ' +
        (selected.size === 1 ? 'file' : 'files') +
        (session.branch ? ' on ' + session.branch : '') +
        '?'}
      contained
      confirm={commitLabel}
      {busy}
      danger={false}
      disabled={!message.trim()}
      oncancel={() => (confirmingReview = undefined)}
      onconfirm={() => commit(true)}
    >
      <input
        class="field text-small h-9 min-w-0 shrink-0 px-3"
        aria-label="Commit subject"
        bind:value={message}
      />
      {#if extra.length}<p>
          Some files may contain earlier edits or partial command results. The commit includes their
          current contents.
        </p>{/if}
      <ul
        class="text-caption bg-surface-page rounded-10 max-h-[25vh] overflow-y-auto p-3 font-mono break-all"
      >
        {#each [...selected] as path (path)}<li><bdi>{path}</bdi></li>{/each}
      </ul>
    </Confirm>
  </Portal>
{/if}

{#if active && (session.unavailable || total)}
  <section
    class="flex max-h-[60%] shrink-0 flex-col border-t border-border-subtle bg-surface-card p-2 text-small"
    aria-label="Local commit"
  >
    <div class="overflow-y-auto overscroll-contain">
      {#if !session.unavailable}
        <button
          type="button"
          class="pressable flex w-full items-center gap-1 rounded-6 p-1 text-caption text-content-secondary hover:bg-surface-card-hover"
          aria-expanded={expanded}
          onclick={() => (expanded = !expanded)}
        >
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
          <span class="truncate">
            {stale
              ? 'Review changed files'
              : selected.size
                ? selected.size + ' of ' + total + ' selected'
                : 'Choose files to commit'}
          </span>
          <span class="ms-auto max-w-[40%] truncate font-mono" title={session.branch}>
            {session.branch}
          </span>
        </button>
      {/if}
      {#if expanded || session.unavailable}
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
            {const included = $derived(group.paths.filter((f) => selected.has(f)).length)}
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
                {const all = $derived(included === group.paths.length)}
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
        {/if}{/if}
    </div>
    {#if !session.unavailable && eligible.length}
      <form
        class="field flex shrink-0 items-center gap-1 rounded-14 p-2 focus-within:border-accent-line"
        onsubmit={(e) => {
          e.preventDefault();
          void commit();
        }}
      >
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
        <input
          class="min-w-0 flex-1 text-body outline-none"
          placeholder="Commit message"
          aria-label="Commit message"
          bind:value={message}
          oninput={() => {
            revision++;
            generated = '';
            draftError = '';
          }}
        />
        <Button
          type="submit"
          class="size-9! px-0! disabled:scale-90 disabled:opacity-30!"
          aria-label={commitLabel}
          title={!selected.size
            ? 'Choose files to commit'
            : !message.trim()
              ? 'Enter a commit message'
              : commitLabel}
          disabled={busy || stale || generating || !selected.size || !message.trim()}
        >
          <Icon name="commit" size={20} stroke={2} />
        </Button>
      </form>
      {#if draftError || generating}<p
          role="status"
          class="text-caption text-content-secondary pt-1"
        >
          {draftError || 'Drafting from selected changes…'}
        </p>{/if}
    {/if}
  </section>
{/if}
