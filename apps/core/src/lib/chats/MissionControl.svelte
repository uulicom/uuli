<script lang="ts">
  import { tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { offerChatDraft } from '#lib/unfinished.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { pullLabels } from './pull-status.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { chats } from './store.svelte.ts';
  import { reviewsIn } from './hud.ts';
  import Button from '#lib/ui/Button.svelte';
  import { reviewLabel } from './workflow-ui.ts';
  import { get, send } from '#lib/api.ts';
  import Segmented from '#lib/ui/Segmented.svelte';

  import { agentsLink, type TeamLibrary } from './team.ts';
  import {
    activityGroups,
    ticketLabel,
    initiatives,
    needsChat,
    ticketState,
    statusLabel,
    type ReviewSection,
    type Ticket,
    type Details
  } from './workflow-activity.ts';
  import TeamActivity from './TeamActivity.svelte';
  import TeamRun from './TeamRun.svelte';
  import BuildPlan from './BuildPlan.svelte';
  import { normalizeSlices, planIssue, sliceText } from './build-plan.ts';
  import type { BuildSlice } from '@uuli/contract';

  let {
    folder = '',
    parent = '',
    library,
    startTask,
    onWaiting
  }: {
    folder?: string;
    parent?: string;
    library?: TeamLibrary;
    startTask?: () => void;
    onWaiting?: (count: number) => void;
  } = $props();
  let tickets = $state<Ticket[]>([]);
  let loading = $state(true);
  let fault = $state(false);
  let now = $state(Date.now());
  let view = $state('List');
  let filter = $state('All');
  const options = (values: string[]) => values.map((id) => ({ id, label: id }));
  let selected = $state<Ticket>();
  let dialog = $state<HTMLDialogElement>();
  let content = $state('');
  let refining = $state(false);
  let guidance = $state('');
  let busy = $state(false);
  let issue = $state('');
  let mergeAttempt = $state(false);
  async function merge() {
    if (staleReview || !selected || !details?.pull || busy || mergeAttempt) return;
    busy = true;
    mergeAttempt = true;
    try {
      const result = await send<{ finished?: boolean }>('/api/agents', 'POST', {
        action: 'merge',
        finishWave: selected.hasDependents,
        version: selected.version,
        task: selected.task,
        pull: details.pull
      });
      if (result.finished) dialog?.close();
      else issue = 'Approval recorded. Check the PR status in the worker chat.';
    } catch {
      issue = 'Merge unconfirmed. Check the PR before taking another action.';
    } finally {
      busy = false;
    }
  }
  let saveName = $state('');
  let saved = $state(false);
  async function promote() {
    if (staleReview || !details || busy) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'save',
        name: saveName,
        slug: saveName
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-'),
        folder: details.folder,
        stages: details.stages
      });
      saved = true;
    } catch {
      issue = 'Check the name and agent profiles before saving.';
    } finally {
      busy = false;
    }
  }
  let slices = $state<(BuildSlice & { included: boolean })[]>([]);
  const split = $derived(slices.length > 0);
  const builds = $derived(slices.filter((s) => s.included).map(({ included, ...slice }) => slice));
  const invalidSplit = $derived(
    !split
      ? ''
      : planIssue(builds) ||
          (builds.some(
            (b) => b.agentId && !details?.buildPlan?.options.some((o) => o.value === b.agentId)
          )
            ? 'Choose an available builder for each slice.'
            : '')
  );
  let switchProfile = $state('');
  let details = $state<Details>();
  let patch = $state('');
  let request = 0;
  const titleId = $props.id();
  let focusTitle = $state<HTMLHeadingElement>();
  let feedback = $state<HTMLTextAreaElement>();
  let boardHeading = $state<HTMLParagraphElement>();
  let trigger: HTMLElement | undefined;
  let changes = $state('');
  let stopError = $state('');
  async function stop(t: Ticket) {
    if (busy) return;
    busy = true;
    stopError = '';
    try {
      await send('/api/agents', 'POST', {
        action: 'decide',
        id: t.id,
        version: t.version,
        decision: 'cancel',
        content: ''
      });
    } catch {
      stopError = 'Couldn’t stop the run. Check its current status.';
    } finally {
      busy = false;
    }
  }
  function closed() {
    request++;
    selected = undefined;
    details = undefined;
    if (trigger?.isConnected) trigger.focus();
    else boardHeading?.focus();
    trigger = undefined;
  }
  async function open(t: Ticket, event: MouseEvent, section?: ReviewSection) {
    if (busy) return;
    trigger = event.currentTarget as HTMLElement;
    changes = '';
    const token = ++request;
    switchProfile = '';
    refining = false;
    guidance = '';
    mergeAttempt = false;
    saved = false;
    saveName = '';
    selected = t;
    slices = [];
    content = '';
    issue = '';
    patch = '';
    details = undefined;
    await tick();
    if (token !== request || !dialog) return;
    dialog.showModal();
    focusTitle?.focus({ preventScroll: true });
    try {
      const data = await get<Details>('/api/agents?details=' + encodeURIComponent(t.task));
      if (token !== request) return;
      if (data.version !== t.version) throw Error();
      details = data;
      if (t.runstate === 'waiting_alignment') {
        content = data.receipt?.summary ?? '';
        const builds = data.events.filter((e) => e.kind === 'proposal').at(-1)?.payload.builds;
        if (data.buildPlan && builds)
          slices = normalizeSlices(builds).map((b) => ({ ...b, included: true }));
      }
      if (section) {
        await tick();
        if (token !== request) return;
        const target = dialog.querySelector<HTMLDetailsElement>('[data-section="' + section + '"]');
        if (target) {
          target.open = true;
          (target.querySelector('textarea') ?? target.querySelector('summary'))?.focus();
          target.scrollIntoView({ block: 'nearest' });
        }
      }
    } catch {
      if (token === request) issue = 'Review this task in its chat.';
    }
  }
  async function diff(path: string) {
    if (staleReview || !selected) return;
    const token = ++request;
    patch = 'Loading diff…';
    try {
      const data = await get<{ patch: string }>(
        '/api/agents?details=' +
          encodeURIComponent(selected.task) +
          '&path=' +
          encodeURIComponent(path)
      );
      if (token === request) patch = path + '\n' + data.patch;
    } catch {
      if (token === request) patch = 'No tracked diff available. Check the worker chat.';
    }
  }
  async function decide(decision: string) {
    if (staleReview || !selected || busy) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'decide',
        id: selected.id,
        version: selected.version,
        decision,
        builds: decision === 'align' ? builds : [],
        buildRevision: details?.buildPlan?.revision,
        content:
          decision === 'changes'
            ? changes
            : decision === 'refine'
              ? content + '\n\nFeedback\n' + guidance
              : content,
        switchTo: switchProfile ? { profile: switchProfile, task: selected.task } : undefined
      });
      dialog?.close();
    } catch {
      issue = 'This run may have changed. Close and reopen it before continuing.';
    } finally {
      busy = false;
    }
  }
  const ready = (t: Ticket) =>
    t.runstate === 'completed' || (t.runstate === 'waiting_gate' && t.idx === t.chain.length - 1);
  const pending = $derived.by(() => {
    const children = new Set(
      permits.asks.map((ask) => ask.chat).filter((chat): chat is string => !!chat)
    );
    for (const { child } of tickets) {
      if (
        chats.active[child]?.review ||
        reviewsIn(chats.lines[child] ?? [], chats.liveSets?.[child]).count
      )
        children.add(child);
    }
    return children;
  });
  const needsReview = (t: Ticket) =>
    tickets.some((peer) => peer.id === t.id && pending.has(peer.child));
  const column = (t: Ticket) => (ready(t) && !needsReview(t) ? 'Ready' : t.stage);
  const columns = $derived([...new Set([...tickets.flatMap((t) => t.chain), 'Ready'])]);
  const lane = (t: Ticket) =>
    needsReview(t)
      ? 'Needs me'
      : ready(t)
        ? 'Ready'
        : ['cancelled', 'failed'].includes(ticketState(t))
          ? 'Stopped'
          : ['running', 'queued', 'aligning', 'waiting_orchestrator'].includes(ticketState(t))
            ? 'Running'
            : 'Needs me';
  const runs = $derived.by(() => {
    const unique = new Map<string, Ticket>();
    for (const t of tickets) {
      const prev = unique.get(t.id);
      if (
        !prev ||
        (prev.private && !t.private) ||
        (!t.private &&
          !needsChat(prev, pending) &&
          (needsChat(t, pending) || (prev.status === 'completed' && t.status !== 'completed')))
      )
        unique.set(t.id, t);
    }
    return [...unique.values()];
  });
  const staleReview = $derived(
    !!selected &&
      !tickets.some(
        (t) =>
          t.task === selected?.task &&
          t.version === selected.version &&
          t.runstate === selected.runstate &&
          !t.private
      )
  );
  function canDraft(t: Ticket, data: Details) {
    return (
      !page.url.pathname.startsWith('/pill') &&
      !staleReview &&
      t.runstate === 'waiting_gate' &&
      t.status === 'completed' &&
      t.idx === data.stages.length - 1 &&
      data.stages[t.idx]?.role === 'verify' &&
      t.child !== t.parent &&
      data.availableChild === t.child &&
      !data.linked &&
      !data.pull &&
      !data.receipt?.pullRequest
    );
  }

  async function draftDelivery() {
    if (busy || !selected || !details || !canDraft(selected, details)) return;
    const child = selected.child;
    const added = offerChatDraft(
      child,
      'Review this worktree. For UI changes, prepare and start a managed preview. ' +
        'Then commit the reviewed changes and open a draft PR through the existing review flow. ' +
        'Ask for approval before starting, committing or publishing. Never auto-approve or merge.'
    );
    dialog?.close();
    await goto('/chats/' + encodeURIComponent(child));
    if (!added) toast('The composer was left unchanged. No request was added.');
  }

  const groups = $derived(activityGroups(runs, pending));
  const waiting = $derived(groups.waiting.length);
  $effect(() => {
    if (!loading && !fault) onWaiting?.(waiting);
  });
  const runId = $derived(parent ? '' : page.url.searchParams.get('run'));
  const current = $derived(runs.find((t) => t.id === runId));
  const activity = $derived(agentsLink(folder, 'activity'));
  const queuedCount = $derived(
    runs.filter((t) => lane(t) === 'Running' && t.status === 'queued').length
  );
  const shown = $derived(runs.filter((t) => filter === 'All' || lane(t) === filter));
  $effect(() => {
    const path = '/api/agents?' + new URLSearchParams({ folder, ...(parent ? { parent } : {}) });
    let stale = false;
    let timer: ReturnType<typeof setTimeout>;
    tickets = [];
    loading = true;
    filter = 'All';
    dialog?.close();
    async function refresh() {
      try {
        const data = await get<Ticket[]>(path);
        if (!stale) {
          tickets = data;
          fault = false;
          now = Date.now();
        }
      } catch {
        if (!stale) fault = true;
      }
      if (!stale) loading = false;
      if (!stale) timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });
</script>

{#snippet progress(t: Ticket)}
  <ol
    aria-label="Stage progress"
    class="flex flex-wrap gap-x-3 gap-y-1 text-small text-content-secondary"
  >
    {#each t.chain as name, i}
      {@const done = i < t.idx || t.runstate === 'completed'}
      <li
        class="min-w-0"
        class:text-accent-label={!done && i === t.idx}
        aria-current={!done && i === t.idx ? 'step' : undefined}
      >
        {#if done}<span class="text-status-success-label">✓</span>
        {:else if i === t.idx && ['running', 'aligning'].includes(t.runstate)}<span
            aria-hidden="true"
            class="inline-block think-dot size-1.5 rounded-full bg-accent"
          ></span>
        {:else}{i === t.idx ? '●' : '○'}{/if}
        {name}
      </li>
    {/each}
  </ol>
{/snippet}

{#snippet pipeline(rows: Ticket[])}
  <div class="board grid gap-4">
    {#each columns as track (track)}
      {@const group = rows.filter((t) => column(t) === track)}
      {#if group.length}
        <div class="grid min-w-0 content-start gap-3">
          <h2 class="font-display text-heading">
            {track} <span class="text-accent-label">{group.length}</span>
          </h2>
          {#each group as t (t.task)}{@render ticket(t)}{/each}
        </div>
      {/if}
    {/each}
  </div>
{/snippet}

{#snippet ticket(t: Ticket)}
  {@const reviewing = needsReview(t)}
  {@const seconds = Math.max(
    0,
    Math.floor(((t.finished ? Date.parse(t.finished) : now) - Date.parse(t.started)) / 1000)
  )}
  <article
    class="rounded-14 border border-border-control bg-surface-card min-w-0 wrap-anywhere grid gap-2 {parent
      ? 'p-3 text-small'
      : 'p-4'}"
  >
    {#if t.source}<span class="text-caption text-content-secondary">{t.source}</span>{/if}
    {#if !reviewing && !t.private && ready(t)}
      <button
        type="button"
        class="font-semibold text-start line-clamp-2 wrap-anywhere hover:underline"
        onclick={(e) => open(t, e)}
      >
        {t.title}
      </button>
    {:else}
      <a
        class="font-semibold line-clamp-2 wrap-anywhere hover:underline"
        href={'/chats/' + t.child}
      >
        {t.title}
      </a>{/if}
    <p class="text-small text-content-secondary">
      {t.specialist ?? t.agent?.replace('builtin-', '') ?? 'Worker'} · {(parent
        ? [t.cli]
        : [t.cli, t.model, t.effort]
      )
        .filter(Boolean)
        .join(' · ')} · {reviewing ? 'Needs me' : ticketLabel(t)}
      {#if t.branch && !parent}<span class="copyable wrap-anywhere"> · {t.branch}</span>{/if}
    </p>
    {#if t.status === 'paused_quota' && t.reset}<p>
        Quota reset · {new Date(t.reset).toLocaleString()}
      </p>{/if}
    {#each tickets.filter((other) => other.id === t.id && other.task !== t.task) as sibling (sibling.task)}
      <a class="text-small text-content-link" href={'/chats/' + sibling.child}>
        {sibling.private ? 'Private chat' : sibling.cli} · {pending.has(sibling.child)
          ? 'Review in chat'
          : statusLabel(sibling.status)}
      </a>
    {/each}
    {#if pending.has(t.child)}
      <a class="text-content-link" href={'/chats/' + t.child}>Review in chat</a>
    {:else if !reviewing && !t.private && t.runstate === 'running' && t.status === 'running'}<a
        class="text-content-link"
        href={'/chats/' + t.child}
      >
        Steer
      </a>{/if}
    {#if t.alert}<p class="text-status-caution-label">This run reached your token alert.</p>{/if}
    {#if view === 'Flow' || parent}
      {@render progress(t)}
    {/if}
    {#if !reviewing && !t.private && reviewLabel(t.runstate)}
      <div
        class={[
          'waiting_alignment',
          'needs_user',
          'interrupted',
          'waiting_gate',
          'paused_quota'
        ].includes(t.runstate)
          ? 'rounded-8 bg-accent-surface p-2'
          : ' '}
      >
        <Button variant="secondary" size="sm" onclick={(e) => open(t, e)}>
          {t.runstate === 'waiting_gate' && ready(t)
            ? 'Review and finish'
            : reviewLabel(t.runstate)}
        </Button>
      </div>
    {/if}
    {#if t.managed && !['completed', 'cancelled', 'failed'].includes(t.runstate)}
      <details class="text-small">
        <summary class="cursor-pointer text-content-secondary">Run controls</summary>
        <Button size="sm" variant="danger" disabled={busy} onclick={() => stop(t)}>Stop run</Button>
      </details>
    {/if}
    <div class="flex flex-wrap justify-between gap-2 text-caption">
      <span class="tabular-nums">
        {Number(t.tokens).toLocaleString()} tokens · {Math.floor(seconds / 60)}m {seconds % 60}s
      </span>
      {#if t.child !== t.parent && !pending.has(t.child) && (t.runstate !== 'running' || t.status !== 'running')}<a
          class="text-content-link"
          href={'/chats/' + t.child}
        >
          Open worker
        </a>{/if}
      {#if !t.private && !page.url.pathname.startsWith('/pill')}<a
          class="text-content-link"
          href={activity + '&run=' + encodeURIComponent(t.id)}
        >
          Watch team
        </a>{/if}
      {#if !parent}<a class="text-content-link" href={'/chats/' + t.parent}>Parent chat</a>{/if}
    </div>
  </article>
{/snippet}

{#if stopError}<p role="alert">{stopError}</p>{/if}
{#if fault}<p role="alert">
    Couldn’t refresh the pipeline. The last update may be out of date.
  </p>{/if}
{#if runId}
  {#if current && !current.private}
    {#key current.id}
      <TeamRun
        ticket={current}
        peers={tickets.filter((t) => t.id === current.id)}
        {pending}
        {activity}
        {now}
        {busy}
        {stop}
        {open}
        {library}
      />
    {/key}
  {:else}
    <div class="p-6">
      <a class="text-content-link" href={activity}>Back to Activity</a>
      <p class="mt-4 text-content-secondary">
        {loading
          ? 'Loading task…'
          : current?.private
            ? 'Open the private chat to see this task.'
            : 'This task isn’t available here.'}
      </p>
    </div>
  {/if}
{:else if !parent && view === 'List'}
  <TeamActivity
    {groups}
    {pending}
    {library}
    {startTask}
    {now}
    {activity}
    {open}
    {loading}
    {fault}
    board={() => {
      filter = 'All';
      view = 'Board';
    }}
  />
{:else if tickets.length}
  <section
    class="grid min-w-0 gap-3 py-3 wrap-anywhere {parent ? '' : 'p-6'}"
    aria-label="Mission Control"
  >
    <p tabindex="-1" bind:this={boardHeading} class="text-small tabular-nums">
      {#if parent}<a href={activity} class="text-content-link">Activity</a> ·
      {/if}{runs.length}
      {runs.length === 1 ? 'run' : 'runs'} · {waiting} awaiting input · {runs.filter(
        (t) => lane(t) === 'Running' && t.status !== 'queued'
      ).length} running{#if queuedCount}
        · {queuedCount} queued{/if} · {runs.filter((t) => lane(t) === 'Ready').length} ready
    </p>
    {#if !parent}
      <div class="filters flex flex-wrap justify-between gap-3">
        <Segmented
          label="Show runs"
          options={options(['Needs me', 'Running', 'Ready', 'All'])}
          bind:value={filter}
        />
        <Segmented label="Layout" options={options(['List', 'Board', 'Flow'])} bind:value={view} />
      </div>
    {/if}
    {#if !shown.length}<p class="text-small text-content-secondary">
        No runs match this filter.
      </p>{:else if parent || view === 'Flow'}
      {#each shown as t (t.task)}{@render ticket(t)}{/each}
    {:else}
      {#each initiatives(shown) as group (group.id)}
        {#if group.id}
          <details open class="grid min-w-0 gap-3 border-t border-border-subtle py-3">
            <summary class="cursor-pointer text-small text-content-secondary">
              <strong class="text-body text-content-primary">{group.title}</strong> · {group.summary}
              · {group.tokens.toLocaleString()} tokens
            </summary>
            {@render pipeline(group.branches)}
          </details>
        {:else}
          {@render pipeline(group.branches)}
        {/if}
      {/each}
    {/if}
  </section>
{:else if !parent && !fault}
  <p class="py-4 text-content-secondary">
    {loading ? 'Loading runs…' : 'Launch a batch or approve a handoff in chat to see runs here.'}
  </p>
{/if}

<dialog
  bind:this={dialog}
  class="rounded-14 bg-surface-page text-content-primary shadow-xl wrap-anywhere"
  aria-labelledby={titleId}
  onclose={closed}
  oncancel={(event) => {
    if (busy) event.preventDefault();
  }}
>
  {#if selected}
    {@const s = selected.runstate}
    <header class="flex items-start justify-between gap-3 p-4 border-b border-border-subtle">
      <div class="min-w-0">
        <p class="text-small text-content-secondary truncate">
          {selected.stage} · {statusLabel(s)}
        </p>
        <h2
          class="font-display text-heading font-semibold line-clamp-2 focus-visible:outline-transparent"
          tabindex="-1"
          id={titleId}
          bind:this={focusTitle}
        >
          {selected.title}
        </h2>
      </div>
      <Button variant="quiet" disabled={busy} onclick={() => dialog?.close()}>Close</Button>
    </header>
    <div class="min-h-0 flex-1 overflow-auto overscroll-contain p-4">
      <div class="grid grid-cols-1 gap-3 min-w-0">
        {@render progress(selected)}
        <details class="text-small">
          <summary class="cursor-pointer">Ticket and stage goal</summary>
          <p class="whitespace-pre-wrap copyable">{selected.title} · {selected.goal}</p>
          {#if details?.slice}
            <p class="mt-2 whitespace-pre-wrap copyable">{sliceText(details.slice)}</p>
          {/if}
        </details>
        {#if staleReview}
          <p>Results are out of date.</p>
        {:else if !details}
          <p role="status">{issue || 'Loading results…'}</p>
          {#if issue}<a class="text-content-link" href={'/chats/' + selected.child}>
              Open chat
            </a>{/if}
        {:else}
          {#if s === 'waiting_alignment'}
            {#each details.events
              .filter((e) => e.kind === 'proposal')
              .at(-1)?.payload.criteriaMet ?? [] as criterion}
              <p>✓ {criterion}</p>
            {/each}
            {#if refining}
              <label class="grid gap-2">
                What should change?
                <textarea class="field p-3" rows="3" bind:this={feedback} bind:value={guidance}
                ></textarea>
              </label>
            {/if}
            <label class="grid gap-2">
              Requirements spec
              <textarea
                class="field p-3 copyable"
                rows={split ? Math.min(8, Math.max(3, Math.ceil(content.length / 60))) : 8}
                maxlength="40000"
                bind:value={content}></textarea>
            </label>
            {#if !refining && details.buildPlan}
              <BuildPlan
                plan={details.buildPlan}
                bind:slices
                bind:content
                issue={invalidSplit}
                portal={dialog}
              />
            {/if}
          {:else}
            <p class="copyable whitespace-pre-wrap wrap-anywhere">
              {details.receipt?.summary ?? ''}
            </p>
            {#if s === 'needs_user'}
              <textarea
                class="field w-full p-3"
                aria-label="Guidance"
                placeholder="Your guidance"
                bind:value={content}></textarea>
            {/if}
          {/if}
          {#each details.events.filter((e) => e.kind === 'orchestrator_answer') as answer}
            <details>
              <summary class="cursor-pointer">Orchestrator answered a worker</summary>
              <p class="copyable">{answer.payload.quote}</p>
            </details>
          {/each}
          {#if selected.built && (s === 'waiting_gate' || s === 'needs_user')}
            <details data-section="changes">
              <summary class="cursor-pointer">Request changes</summary>
              <textarea
                aria-label="Changes for Builder"
                bind:value={changes}
                rows="3"
                class="field my-2 w-full p-2"></textarea>
              <Button
                disabled={!changes.trim() || busy}
                variant="secondary"
                onclick={() => decide('changes')}
              >
                Send to Builder
              </Button>
            </details>
          {/if}
          {#each details.events.filter((e) => e.kind === 'review').slice(-1) as entry}
            {#each [['Agreed blockers', entry.payload.agreed], ['Single-reviewer blockers', entry.payload.single], ['Suggestions', entry.payload.suggestions]] as pair}
              {#if Array.isArray(pair[1]) && pair[1].length}
                <h3 class="mt-3 font-semibold">{pair[0]}</h3>
                {#each pair[1] as finding}
                  <p class="copyable wrap-anywhere">
                    {finding.summary} · {finding.raisedBy.join(', ')}
                  </p>
                {/each}
              {/if}
            {/each}
          {/each}
          {#if details.receipt?.changedFiles?.length}
            <details data-section="diff">
              <summary class="cursor-pointer">
                Review diff · {details.receipt.changedFiles.length}
                {details.receipt.changedFiles.length === 1 ? 'file' : 'files'}
              </summary>
              {#each details.receipt?.changedFiles ?? [] as file}
                <button
                  type="button"
                  class="block text-content-link wrap-anywhere"
                  onclick={() => diff(file.path)}
                >
                  {file.path}
                  {file.added == null
                    ? ''
                    : '+' + file.added + (file.removed == null ? '' : ' −' + file.removed)}
                </button>
              {/each}
              {#if patch}
                <pre
                  class="max-h-64 max-w-full overflow-auto bg-surface-inset text-caption p-2 copyable">{#each patch.split('\n') as line}<span
                      class:text-status-success-label={line.startsWith('+')}
                      class:text-status-danger-label={line.startsWith('-')}>{line + '\n'}</span
                    >{/each}</pre>
              {/if}
            </details>{/if}
          {#if s === 'paused_quota'}
            <fieldset class="grid gap-2">
              <legend>Provider for this task</legend>
              <label>
                <input type="radio" value="" bind:group={switchProfile} /> Keep current profile
              </label>
              {#each details.profiles as profile}
                <label>
                  <input type="radio" value={profile.id} bind:group={switchProfile} />
                  {profile.label} · {profile.id.slice(-6)}
                </label>
              {/each}
            </fieldset>
            {#if switchProfile}<p>Resuming sends this worker’s history to the selected profile.</p>
            {:else if selected.reset}<p>
                Quota reset · {new Date(selected.reset).toLocaleString()}
              </p>{/if}
          {/if}
          {#each details.receipt?.checks ?? [] as check}
            <p class="text-small" class:text-status-danger-label={!check.passed}>
              {check.passed ? 'Passed' : 'Failed'} · {check.name}
            </p>
          {/each}
          {#if details.pull}
            {@const pull = details.pull}
            <p class="copyable wrap-anywhere">
              {pull.repo} #{pull.number} · {pullLabels[pull.state]} · {pull.sha.slice(0, 10)} → {pull.base}
            </p>
            <a
              href={'https://github.com/' + pull.repo + '/pull/' + pull.number + '/checks'}
              class="text-content-link"
              target="_blank"
              rel="noreferrer"
            >
              View PR checks
            </a>
            {#if pull.runId}<a
                href={'https://github.com/' + pull.repo + '/actions/runs/' + pull.runId}
                class="text-content-link"
                target="_blank"
                rel="noreferrer"
              >
                View CI run
              </a>{/if}
            {#if pull.state === 'green' && !pull.merge && s === 'waiting_gate' && selected.idx === selected.chain.length - 1}
              <details>
                <summary class="cursor-pointer">Merge PR separately</summary>
                <p>
                  Finishing the run leaves the PR open. This action requests a merge of #{pull.number}
                  into {pull.base}.
                  {#if selected.hasDependents}A confirmed merge finishes this branch. Later waves
                    will fetch this exact merge from GitHub into new worktrees.{/if}
                </p>
                <Button variant="secondary" {busy} disabled={mergeAttempt} onclick={merge}>
                  Approve & Merge PR
                </Button>
              </details>
            {/if}
          {/if}
          {#if canDraft(selected, details)}
            <div class="grid justify-items-start gap-1">
              <Button variant="secondary" disabled={busy} onclick={draftDelivery}>
                Draft preview and PR request
              </Button>
              <p class="text-small">Opens Verify chat for review. Nothing is sent.</p>
            </div>
          {:else if details.linked && !details.pull && !details.receipt?.pullRequest}
            <p>PR linked. Check its status in the worker chat.</p>
          {/if}
          {#each details.previews as preview}
            <a class="text-content-link" href={preview.url} target="_blank" rel="noreferrer">
              Preview ready · {preview.name}
            </a>
          {/each}
          {#each (details.receipt?.previewUrls ?? []).filter((p) => !details?.previews.some((live) => live.url === p.url)) as preview}
            <a class="text-content-link" href={preview.url} target="_blank" rel="noreferrer">
              Preview at verification · {preview.name}
            </a>
          {/each}
          {#if details.receipt?.pullRequest}
            <a
              class="text-content-link"
              href={details.receipt.pullRequest.url}
              target="_blank"
              rel="noreferrer"
            >
              PR #{details.receipt.pullRequest.number}
            </a>
          {/if}
          {@const total = details.steps.reduce((sum, x) => sum + x.tokens, 0)}
          <details data-section="usage">
            <summary class="cursor-pointer">
              Checks and usage · {total.toLocaleString()} tokens
            </summary>
            <div class="mt-3 grid gap-1 text-small tabular-nums">
              {#each details.steps as step, i}
                <div>
                  {details.stages.find((stage) => stage.id === step.stage)?.name ?? step.stage} · {step.agent?.replace(
                    'builtin-',
                    ''
                  ) ?? 'Worker'} · {step.attempt === 1 ? 'Initial pass' : 'Pass ' + step.attempt} · {step.tokens.toLocaleString()}
                  tokens · {Math.round(step.ms / 1000)}s
                </div>
                <div
                  class="h-1 rounded-full"
                  style:width={(100 * step.tokens) / Math.max(1, total) + '%'}
                  style:background={'var(--color-band-' + ((i % 4) + 1) + ')'}
                ></div>
                {#each step.checks ?? [] as check}<p>
                    {check.passed ? 'Passed' : 'Failed'} · {check.name}
                  </p>{/each}
                {#each step.findings ?? [] as finding}
                  {#if finding.resolution}<p>
                      {finding.id} · {finding.resolution.status}
                      {finding.resolution.note ?? ''}
                    </p>{/if}
                {/each}
              {/each}
            </div>
          </details>
          <details data-section="save" class="mt-3">
            <summary class="cursor-pointer">Save as workflow</summary>
            {#if saved}<p role="status">Workflow saved.</p>{:else}
              <p>
                Review the reusable goals and briefs. Ticket details in a brief will be saved too.
              </p>
              {#each details.stages as stage}
                <p class="copyable whitespace-pre-wrap">
                  {stage.name} · {stage.goal}
                  {stage.briefTemplate}
                </p>
              {/each}
              <input
                class="field my-2 p-2"
                aria-label="Workflow name"
                placeholder="Workflow name"
                bind:value={saveName}
              />
              <Button variant="secondary" disabled={!saveName.trim() || busy} onclick={promote}>
                Save workflow
              </Button>
            {/if}
          </details>
        {/if}
      </div>
    </div>
    {#if staleReview}
      <footer class="p-4" role="status">
        This run changed. Close and reopen it to review the latest step.
      </footer>
    {:else if details}
      <footer class="border-t border-border-subtle p-4 overflow-auto">
        {#if issue}<p role="alert">{issue}</p>{/if}
        <div class="flex flex-wrap gap-2">
          {#if s === 'waiting_alignment'}
            {#if refining}
              <Button
                {busy}
                disabled={!guidance.trim() || content.length + guidance.length > 39980}
                onclick={() => decide('refine')}
              >
                Send feedback
              </Button>
              <Button variant="secondary" disabled={busy} onclick={() => (refining = false)}>
                Back
              </Button>
            {:else}
              <Button
                {busy}
                disabled={!content.trim() || !!invalidSplit}
                onclick={() => decide('align')}
              >
                {split ? 'We’re aligned, launch ' + builds.length + ' builders' : 'Approve spec'}
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onclick={async () => {
                  refining = true;
                  await tick();
                  feedback?.focus();
                }}
              >
                Keep refining
              </Button>{/if}
          {:else if s === 'waiting_gate'}
            <Button {busy} onclick={() => decide('advance')}>
              {selected.idx === selected.chain.length - 1 ? 'Finish task' : 'Approve and continue'}
            </Button>
          {:else if ['interrupted', 'paused_quota', 'needs_user'].includes(s)}
            <Button {busy} onclick={() => decide('resume')}>
              {switchProfile ? 'Switch and resume' : content.trim() ? 'Send and resume' : 'Resume'}
            </Button>
          {/if}

          <a class="text-content-link text-small self-center" href={'/chats/' + selected.child}>
            Open chat
          </a>
        </div>
      </footer>
    {/if}
  {/if}
</dialog>

<style>
  .filters {
    container-type: inline-size;
  }
  @container (max-width: 22rem) {
    .filters :global([role='radiogroup'] button) {
      padding-inline: 0.375rem;
    }
  }
  .board {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  }
  dialog {
    --edge: clamp(1rem, 4vi, 2rem);
    position: fixed;
    inset-block: 0;
    inset-inline: auto var(--edge);
    margin-block: auto;
    margin-inline: 0;
    padding: 0;
    box-sizing: border-box;
    inline-size: min(40rem, calc(100% - 2 * var(--edge)));
    block-size: calc(100dvh - 2 * var(--edge));
    max-block-size: calc(100dvh - 2 * var(--edge));
    overflow: hidden;
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 35%);
  }
  dialog header,
  dialog footer {
    flex: none;
    max-block-size: 30%;
    overflow: auto;
  }
  dialog textarea,
  dialog input {
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  dialog textarea {
    inline-size: 100%;
  }
</style>
