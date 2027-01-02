<script lang="ts">
  import WorkflowChecks from './WorkflowChecks.svelte';
  import Icon from '../ui/Icon.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import AgentFace from './AgentFace.svelte';
  import type { HandoffCardMeta } from './progress.ts';
  import { attemptLink, handoffId, attemptStatus, type SidebarRun } from './sidebar-runs.ts';

  let {
    handoff: h,
    runs,
    updates = []
  }: { handoff: HandoffCardMeta; updates?: HandoffCardMeta[]; runs: SidebarRun[] } = $props();
  const incoming = $derived(h.direction === 'incoming');
  const run = $derived(runs.find((r) => r.id === h.runId));
  const attempts = $derived(runs.flatMap((r) => r.stages.flatMap((s) => s.attempts)));
  const target = $derived(attempts.find((a) => a.taskId === h.taskId));
  const review = $derived(h.role === 'review');
  const blockers = $derived(h.blockers ?? []);
  const count = $derived(blockers.length);
  const destination = $derived(h.toAgent.name);
  const heading = $derived(
    incoming
      ? 'From ' +
          (h.peers?.map((p) => p.agent.name).join(', ') || h.fromAgent?.name || 'parent chat')
      : count && !review
        ? 'Sent ' + count + (count === 1 ? ' blocker' : ' blockers') + ' back to ' + destination
        : 'Handed off to ' + destination
  );
  const stage = $derived(
    review && h.attempt > 1
      ? 'Verify rework #' + h.attempt
      : review && incoming
        ? 'Full review'
        : h.isRework
          ? 'Rework #' + h.attempt
          : h.stageName
  );
  const links = $derived.by(() => {
    if (!incoming) {
      const href = target && attemptLink(target, attempts);
      return href ? [{ href, name: destination + (h.attempt > 1 ? ' #' + h.attempt : '') }] : [];
    }
    const peers =
      h.peers ??
      (h.peerChatId ? [{ chat: h.peerChatId, agent: h.fromAgent, taskId: h.peerTaskId }] : []);
    // Only link to workers still visible in the current sidebar snapshot.
    return peers.flatMap((p) => {
      const peer = attempts.find((a) => a.child === p.chat && (!p.taskId || a.taskId === p.taskId));
      const href =
        peer && p.taskId
          ? attemptLink(peer, attempts)
          : peer || run?.parent === p.chat
            ? '/chats/' + encodeURIComponent(p.chat)
            : undefined;
      return href
        ? [
            {
              href,
              name:
                (p.agent?.name ?? 'parent chat') +
                (peer && p.taskId && peer.attempt > 1 ? ' #' + peer.attempt : '')
            }
          ]
        : [];
    });
  });
  const stats = $derived(
    [
      h.changedFiles &&
        h.changedFiles + (h.changedFiles === 1 ? ' file changed' : ' files changed'),
      !h.checkGroups?.length &&
        h.checks?.passed &&
        h.checks.passed + (h.checks.passed === 1 ? ' check passed' : ' checks passed'),
      !h.checkGroups?.length &&
        h.checks?.failed &&
        h.checks.failed + (h.checks.failed === 1 ? ' check failed' : ' checks failed')
    ]
      .filter(Boolean)
      .join(' · ')
  );
  let summary = $state<HTMLParagraphElement>();
  let expanded = $state(false);
  let clipped = $state(false);
  $effect(() => {
    const el = summary;
    if (!el || expanded) return;
    const resize = new ResizeObserver(() => (clipped = el.scrollHeight > el.clientHeight + 1));
    resize.observe(el);
    return () => resize.disconnect();
  });
</script>

<article
  id={incoming ? handoffId(h.taskId) : undefined}
  aria-label={heading + ' · ' + stage}
  class="copyable min-w-0 [scroll-margin-block-start:1rem] rounded-12 border border-border-subtle bg-surface-card px-4 py-3.5 text-small text-content-primary"
>
  <header class="flex flex-wrap items-center gap-x-2 gap-y-2">
    <span class="inline-flex items-center gap-1 text-content-muted">
      {#if h.fromAgent}{#if h.fromAgent.spec}<WorkerIdentity
            spec={h.fromAgent.spec}
            size={22}
            iconOnly
          />{:else}<AgentFace agent={h.fromAgent} size={22} />{/if}<Icon
          name="arrow-right"
          size={13}
        />{/if}
      {#if h.toAgent.spec}<WorkerIdentity
          spec={h.toAgent.spec}
          size={22}
          iconOnly
        />{:else}<AgentFace agent={h.toAgent} size={22} />{/if}
    </span>
    <h3 class="min-w-0 break-words font-semibold">
      {heading} <span class="font-normal text-content-secondary">· {stage}</span>
    </h3>
    {#if h.branch}<code
        class="max-w-40 truncate rounded-6 bg-surface-inset px-1.5 py-0.5 font-mono text-caption text-content-secondary"
        title={h.branch}
      >
        {h.branch}
      </code>{/if}
    {#if links.length}
      <span class="ms-auto flex min-w-0 flex-wrap gap-2">
        {#each links as link}
          <a
            href={link.href}
            class="inline-flex min-w-0 items-center gap-1 rounded-6 text-small font-medium text-accent-label hover:underline"
          >
            <span class="truncate">Open {link.name}</span><Icon name="arrow-right" size={13} />
          </a>
        {/each}
      </span>
    {/if}
  </header>
  {#if incoming}
    {#if h.goal && !(count && h.isRework && !review)}<p
        data-find-text
        class="mt-3 break-words whitespace-pre-wrap"
      >
        {h.goal}
      </p>{/if}
    {#if count}
      <ol class="mt-2 list-decimal space-y-2 ps-5 marker:text-content-muted">
        {#each blockers as blocker}
          <li class="break-words ps-1" data-find-text>
            {blocker.summary}
            {#if blocker.file}<code
                class="mt-0.5 block break-all font-mono text-caption text-content-secondary"
              >
                {blocker.file}{blocker.line ? ':' + blocker.line : ''}
              </code>{/if}
          </li>
        {/each}
      </ol>
    {:else if h.summary && h.summary !== h.goal}
      <p
        data-find-text
        bind:this={summary}
        class={[
          'mt-2 whitespace-pre-wrap break-words text-content-secondary',
          { 'line-clamp-4': !expanded }
        ]}
      >
        {h.summary}
      </p>
      {#if clipped || expanded}
        <button
          type="button"
          aria-expanded={expanded}
          class="mt-1 rounded-6 text-accent-label hover:underline"
          onclick={() => (expanded = !expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      {/if}
    {/if}
    {#if review && h.attempt > 1 && h.deltaFiles}
      <div class="mt-3 text-caption text-content-secondary">
        {#if h.deltaFiles.length}
          <p class="mb-1 font-medium">Changed in this rework</p>
          <ul class="space-y-0.5 break-all font-mono">
            {#each h.deltaFiles as file}
              <li data-find-text>{file}</li>
            {/each}
          </ul>
        {:else}
          <p>No files changed in this rework.</p>
        {/if}
      </div>
    {/if}
    <footer class="mt-3 space-y-1 border-t border-border-subtle pt-2">
      {#each h.checkGroups ?? [] as group}
        <WorkflowChecks checks={group.checks} agent={group.agent} />
      {/each}
      {#each h.artifacts ?? [] as artifact}
        <details>
          <summary
            class="flex w-fit max-w-full break-words cursor-pointer list-none items-center gap-1 rounded-6 py-0.5 text-caption text-content-secondary hover:text-accent-label"
          >
            <Icon name="chevron-right" size={13} />{artifact.title} · Approved
          </summary>
          <p class="my-2 whitespace-pre-wrap break-words text-content-secondary">
            {artifact.content}
          </p>
        </details>
      {/each}
      <details>
        <summary
          class="flex w-fit max-w-full break-words cursor-pointer list-none items-center gap-1 rounded-6 py-0.5 text-caption text-content-secondary hover:text-accent-label"
        >
          <Icon name="chevron-right" size={13} />Inspect full brief &amp; prompt
        </summary>
        <div class="mt-2 space-y-3 rounded-8 bg-surface-inset p-3">
          {#snippet promptDetails(card: HandoffCardMeta)}
            {#each [['Agent instructions', card.instructions], ['Full brief', card.brief], ['Internal prompt', card.prompt]] as [title, body]}
              {#if body}
                <div>
                  <h4 class="mb-1 font-medium">{title}</h4>
                  <pre
                    class="whitespace-pre-wrap break-words font-mono text-caption text-content-secondary">{body}</pre>
                </div>
              {/if}
            {/each}
          {/snippet}
          {@render promptDetails(h)}
          {#each updates as update, i}
            <details>
              <summary class="cursor-pointer text-small font-medium text-accent-label">
                Follow-up {i + 1}
              </summary>
              <div class="mt-2 space-y-3">{@render promptDetails(update)}</div>
            </details>
          {/each}
        </div>
      </details>
    </footer>
  {:else}
    {const receipt = $derived(
      count && !review ? blockers.map((b) => b.summary).join(' · ') : stats || h.summary
    )}
    <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-content-secondary">
      {#if receipt}<p class="line-clamp-2 min-w-0 flex-1 basis-48 break-words">
          {receipt}
        </p>{/if}
      {#if target}
        <span
          class="inline-flex items-center gap-1.5 rounded-full bg-surface-inset px-2 py-0.5 text-caption"
          role="status"
        >
          <span
            aria-hidden="true"
            class="size-1.5 rounded-full {target.status === 'completed'
              ? 'bg-status-success-label'
              : target.status === 'running'
                ? 'bg-accent-label'
                : 'bg-content-muted'}"
          ></span>
          {attemptStatus[target.status]}
        </span>
      {/if}
    </div>
    {#each h.checkGroups ?? [] as group}
      <WorkflowChecks checks={group.checks} agent={group.agent} />
    {/each}
  {/if}
</article>

<style>
  summary::-webkit-details-marker {
    display: none;
  }
  details[open] > summary :global(svg) {
    transform: rotate(90deg);
  }
</style>
