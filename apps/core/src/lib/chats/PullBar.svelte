<script lang="ts">
  import { getContext } from 'svelte';
  import { reviewKey, type OpenChanges } from './diff-review.ts';
  const openReview = getContext<OpenChanges | undefined>(reviewKey);
  import { send, chats } from './store.svelte.ts';
  import Icon from '../ui/Icon.svelte';
  import { pulls, stopPull } from './pulls.svelte.ts';
  import { pullLabels, watching } from './pull-status.ts';
  let { chat }: { chat: string } = $props();
  let failedFor = $state<string>();
  const job = $derived(pulls.rows[chat]);
</script>

{#if job}
  <div
    class="text-small text-content-secondary mx-auto flex flex-wrap items-center gap-2 max-w-[44rem] rounded-10 bg-surface-card px-3 py-2"
    role="status"
  >
    <a
      href={'https://github.com/' + job.repo + '/pull/' + job.number}
      target="_blank"
      rel="noreferrer"
      title={job.repo + ' · ' + job.sha.slice(0, 8)}
      class="text-accent-label font-medium inline-flex gap-1 items-center hover:underline"
    >
      PR #{job.number}<Icon name="external" size={13} />
    </a>
    <span>{pullLabels[job.state]}</span>
    {#if watching(job.state)}<span class="text-caption text-content-muted">
        {job.state === 'monitoring' || job.state === 'awaitingDraft'
          ? 'GitHub Actions'
          : job.step === 'ci'
            ? 'Merge when green and follow CI'
            : job.merge
              ? 'Merge when green'
              : 'Watch only'} · {job.base}
      </span>{/if}
    {#if openReview}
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
    {#if job.state === 'failed'}
      <button
        class="text-accent-label hover:underline"
        disabled={chats.thinking[chat]}
        onclick={() =>
          void send(
            chat,
            'Investigate failed checks on PR #' +
              job.number +
              ' in this worktree. Fix failures related to this change, run the relevant tests and report the results.'
          ).catch(() => {
            failedFor = chat;
          })}
      >
        Fix failing checks
      </button>
      {#if failedFor === chat}<span role="alert">
          Couldn’t request a fix. Try again in the chat.
        </span>{/if}
    {/if}
    <button
      class="ms-auto rounded-6 px-1.5 py-1 hover:bg-surface-card-hover"
      onclick={() => void stopPull(chat, job)}
    >
      {watching(job.state) ? 'Stop watching' : 'Dismiss'}
    </button>
  </div>
{/if}
