<script lang="ts">
  import { reviewURL, reviewNumber, kindOf, forgeName } from './forge.ts';
  import { getContext } from 'svelte';
  import { reviewKey, type OpenChanges } from './diff-review.ts';
  const openReview = getContext<OpenChanges | undefined>(reviewKey);
  import { send, chats } from './store.svelte.ts';
  import Icon from '../ui/Icon.svelte';
  import { pulls, stopPull } from './pulls.svelte.ts';
  import { pullLabels, watching } from './pull-status.ts';
  let { chat, notice }: { chat: string; notice?: string } = $props();
  const titleId = $props.id();
  import { send as post } from '../api.ts';
  import type { ReviewPick, ReviewExcerpt } from './pull-status.ts';
  let dialog: HTMLDialogElement;
  let rows = $state<ReviewExcerpt[]>([]),
    selected = $state<string[]>([]);
  let busy = $state(false),
    problem = $state('');
  let request = $state<Omit<ReviewPick, 'ids'> & { chat: string }>();
  const size = $derived(
    rows
      .filter((r) => selected.includes(r.id))
      .reduce((n, r) => n + r.title.length + r.body.length + 3, 0)
  );
  function current() {
    return (
      request &&
      job &&
      request.chat === chat &&
      request.number === job.number &&
      request.sha === job.sha &&
      (request.kind !== 'checks' || job.state === 'failed' || !!job.failedCount)
    );
  }
  async function choose(kind: ReviewPick['kind']) {
    if (!job) return;
    const target = { number: job.number, sha: job.sha, kind };
    request = { ...target, chat };
    selected = [];
    rows = [];
    problem = '';
    busy = true;
    dialog.showModal();
    try {
      const page = await post<{ rows: ReviewExcerpt[] }>(
        '/api/chats/' + encodeURIComponent(chat) + '/review',
        'POST',
        target
      );
      if (!current()) throw Error();
      rows = page.rows;
      if (kind === 'checks' && rows.length) selected = [rows[0].id];
      if (!rows.length) problem = 'No shareable feedback found. Check the review in your browser.';
    } catch {
      problem = 'Open a work session on the reviewed commit and check your access.';
    } finally {
      busy = false;
    }
  }
  async function address() {
    if (!request || !current() || busy) return;
    const { chat: id, ...target } = request;
    busy = true;
    try {
      if (
        !(await send(
          id,
          target.kind === 'checks' ? 'Fix the failing checks.' : 'Address the selected comments.',
          false,
          [],
          { ...target, ids: selected }
        ))
      )
        throw Error();
      dialog.close();
    } catch {
      problem = 'Couldn’t start a fix. Refresh the review and try again.';
    } finally {
      busy = false;
    }
  }

  const job = $derived(pulls.rows[chat]);
  const canFix = $derived(
    job && ['created', 'waiting', 'green', 'review', 'failed'].includes(job.state)
  );
</script>

{#if job}
  <div
    class="text-small text-content-secondary mx-auto flex flex-wrap items-center gap-2 max-w-[44rem] rounded-10 bg-surface-card px-3 py-2"
    role="status"
  >
    {#if notice}<span class="text-status-danger-label inline-flex items-center gap-1 font-medium">
        <Icon name="alert" size={16} />{notice}
      </span>{/if}
    <a
      href={reviewURL(job.repo, job.number)}
      target="_blank"
      rel="noreferrer"
      title={job.repo + ' · ' + job.sha.slice(0, 8)}
      class="text-accent-label font-medium inline-flex gap-1 items-center hover:underline"
    >
      {reviewNumber(job.repo, job.number)}<Icon name="external" size={13} />
    </a>
    {#if !notice}<span>
        {pullLabels[job.state]
          .replace('GitHub', forgeName[kindOf(job.repo)])
          .replace('PR open', kindOf(job.repo) === 'gitlab' ? 'MR open' : 'PR open')}
      </span>{/if}
    {#if watching(job.state)}<span class="text-caption text-content-muted">
        {job.state === 'monitoring' || job.state === 'awaitingDraft'
          ? 'GitHub Actions'
          : job.step === 'ci'
            ? 'Merge when green and follow CI'
            : job.merge
              ? 'Merge when green'
              : 'Watch only'} · {job.base}
      </span>{/if}
    {#if !notice && openReview}
      <button
        class="text-accent-label hover:underline"
        onclick={() => openReview({ branch: true })}
      >
        Branch changes
      </button>
    {/if}
    {#if job.runId}
      <a
        class="text-accent-label hover:underline"
        href={'https://github.com/' + job.repo + '/actions/runs/' + job.runId}
        target="_blank"
        rel="noreferrer"
      >
        View run
      </a>
    {/if}
    {#if job.draftId}
      <a
        class="text-accent-label hover:underline"
        href={'https://github.com/' + job.repo + '/releases'}
        target="_blank"
        rel="noreferrer"
      >
        Releases
      </a>
    {/if}
    {#if canFix && (job.state === 'failed' || job.failedCount)}
      <button
        class="text-accent-label hover:underline"
        disabled={chats.thinking[chat] || busy}
        onclick={() => void choose('checks')}
      >
        {notice
          ? 'Review failed checks'
          : 'Fix failing checks' + (job.failedCount ? ' (' + job.failedCount + ')' : '')}
      </button>
    {/if}
    <!-- A review can gain comments after the watch ends. Keep the on-demand picker available. -->
    {#if !notice && canFix}
      <button
        class="text-accent-label hover:underline"
        disabled={chats.thinking[chat] || busy}
        onclick={() => void choose('comments')}
      >
        Address review comments{job.threadCount ? ' (' + job.threadCount + ')' : ''}
      </button>
    {/if}
    <button
      class="ms-auto rounded-6 px-1.5 py-1 hover:bg-surface-card-hover"
      onclick={() => void stopPull(chat, job)}
    >
      {watching(job.state) ? 'Stop watching' : 'Dismiss'}
    </button>
  </div>
{/if}

<dialog
  bind:this={dialog}
  aria-labelledby={titleId}
  class="bg-surface-card text-content-primary text-body border-border-control m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-16 border p-5 text-start shadow-3 backdrop:bg-surface-window/70"
>
  <h2 id={titleId} class="font-semibold">
    {request?.kind === 'checks' ? 'Review the failed log' : 'Choose review comments'}
  </h2>
  <p class="text-content-secondary text-small my-2">
    Your AI will see the selected text and work in this session. Check for private details before
    sharing.
  </p>
  {#if busy}<p role="status">Checking the review…</p>
  {:else if problem || !current()}<p role="alert">
      {problem || 'The review changed. Open it again.'}
    </p>
  {:else}
    {#each rows as row (row.id)}
      <label class="border-border-control flex gap-2 border-b py-3 text-small items-start">
        <input type="checkbox" bind:group={selected} value={row.id} />
        <span class="min-w-0 [overflow-wrap:anywhere]">
          <strong>{row.title}</strong><span class="block whitespace-pre-wrap">{row.body}</span>
        </span>
      </label>
    {/each}
  {/if}
  {#if size > 12000 || selected.length > 8}<p role="alert">
      Choose fewer items to send in one turn.
    </p>{/if}
  <div class="flex justify-end gap-3 mt-4">
    <button onclick={() => dialog.close()}>Cancel</button>
    <button
      class="text-accent-label rounded-8 px-3 py-2 disabled:opacity-50"
      disabled={busy ||
        !!problem ||
        !current() ||
        !selected.length ||
        selected.length > 8 ||
        size > 12000 ||
        chats.thinking[chat]}
      onclick={() => void address()}
    >
      Send to AI
    </button>
  </div>
</dialog>
