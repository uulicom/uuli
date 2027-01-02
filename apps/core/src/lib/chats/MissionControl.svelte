<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { stepNumber, pathOptions } from './workflow-paths.ts';
  import { reviewURL } from './forge.ts';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import Drawer from '#lib/ui/Drawer.svelte';
  import { formatDuration, formatCompactTokens } from '#lib/ui/format.ts';
  import RunUsage from './RunUsage.svelte';
  import RenewTeamAccess from './RenewTeamAccess.svelte';
  import RunOverview from './RunOverview.svelte';
  import WorkflowChecks from './WorkflowChecks.svelte';
  import { refreshRuns, stopRun } from './sidebar-runs.svelte.ts';
  import { inputFirst, runBadge } from './sidebar-runs.ts';
  import { AI_NAME } from './progress.ts';
  import AgentFace from './AgentFace.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import WaitInfo from './WaitInfo.svelte';
  import Advance from './Advance.svelte';
  import HudRunMenu from './HudRunMenu.svelte';
  import { ownsWorkflowInput } from './hud.ts';
  import RunGuidance from './RunGuidance.svelte';
  import ReviewChanges from './ReviewChanges.svelte';
  import RunMode from './RunMode.svelte';
  import { onDestroy, tick, untrack } from 'svelte';
  import { hudRequest, teamNotice } from './workflow-ui.ts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { offerChatDraft } from '#lib/unfinished.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { pullTone, pullIcon } from './pull-summary.ts';
  import { pullLabels } from './pull-status.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { chats } from './store.svelte.ts';
  import { reviewsIn } from './hud.ts';
  import Button from '#lib/ui/Button.svelte';
  import { get, send } from '#lib/api.ts';

  import { agentsLink, type TeamLibrary } from './team.ts';
  import {
    activityGroups,
    builderName,
    latestReview,
    pausedReview,
    reviewChanges,
    reviewAction,
    workerFace,
    initiatives,
    needsChat,
    statusLabel,
    type ReviewSection,
    type Ticket,
    type Details
  } from './workflow-activity.ts';
  import IntegrationReview from './IntegrationReview.svelte';
  import TeamActivity from './TeamActivity.svelte';
  import TeamRun from './TeamRun.svelte';
  import TeamDiff from './TeamDiff.svelte';
  import BuildPlan from './BuildPlan.svelte';
  import { normalizeSlices, planIssue, sliceText } from './build-plan.ts';
  import type { BuildSlice } from '@uuli/contract';

  let {
    folder = '',
    parent: parentId = '',
    hudParents,
    hudSource,
    workerRun,
    docked = false,
    teamHeader,
    openChat,
    watchTeam,
    library,
    startTask,
    onWaiting
  }: {
    folder?: string;
    parent?: string;
    hudParents?: { id: string }[];
    hudSource?: import('svelte').Snippet<[string]>;
    workerRun?: string;
    docked?: boolean;
    teamHeader?: import('svelte').Snippet<[import('svelte').Snippet?]>;
    openChat?: (id: string, target: string) => void;
    watchTeam?: (event: MouseEvent, run: string) => void;
    library?: TeamLibrary;
    startTask?: () => void;
    onWaiting?: (count: number) => void;
  } = $props();
  const onlyRun = $derived(workerRun ?? '');
  const parent = $derived(hudParents?.[0]?.id ?? parentId);
  // Ignore unrelated HUD updates while a person is typing.
  const sources = $derived(JSON.stringify(hudParents?.map((r) => r.id) ?? [parentId]));
  // Only route internal links through the HUD bridge. The browser still handles
  // external preview and PR links, and regular chat windows use SvelteKit.
  function hudLinks(node: HTMLElement) {
    function follow(event: MouseEvent) {
      if (!openChat || !(event.target instanceof Element)) return;
      const link = event.target.closest('a');
      if (!link || link.origin !== location.origin) return;
      const chat = /^\/chats\/([^/]+)$/.exec(link.pathname);
      if (!chat && link.pathname !== '/agents') return;
      event.preventDefault();
      event.stopPropagation();
      const run = new URL(link.href).searchParams.get('run');
      if (chat) openChat(chat[1], link.dataset.review ? 'review' : '');
      else openChat(parent, run ? 'activity:' + run : 'activity');
    }
    node.addEventListener('click', follow, true);
    node.addEventListener('auxclick', follow, true);
    return {
      destroy() {
        node.removeEventListener('click', follow, true);
        node.removeEventListener('auxclick', follow, true);
      }
    };
  }
  let tickets = $state<Ticket[]>([]);
  let loading = $state(true);
  let fault = $state(false);
  let now = $state(Date.now());
  let view = $state('List');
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
      if (result.finished) void drawer?.close();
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
        stages: details.template ?? details.stages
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
  let approvedFiles = $state(false);
  let review: AbortController | undefined;
  onDestroy(() => review?.abort());
  let drawer = $state<ReturnType<typeof Drawer>>();
  let panel = $state<'overview' | 'save' | 'diff' | 'usage'>('overview');
  let nameField = $state<HTMLInputElement>();
  const tabs = $derived([
    { id: 'overview', label: 'Overview' },
    { id: 'usage', label: 'Time & tokens' },
    ...(details?.receipt?.changedFiles?.length ? [{ id: 'diff' as const, label: 'Diff' }] : [])
  ] as const);
  function visit(next: typeof panel) {
    if (busy || next === panel) return;
    panel = next;
    drawer?.resetScroll();
    void tick().then(() => {
      if (next === 'save') nameField?.focus();
      else
        dialog
          ?.querySelector<HTMLButtonElement>('nav button[aria-current]')
          ?.focus({ preventScroll: true });
    });
  }
  let feedback = $state<HTMLTextAreaElement>();
  let activityHeading = $state<HTMLHeadingElement>();
  let boardHeading = $state<HTMLParagraphElement>();
  let trigger: HTMLElement | undefined;
  let changes = $state('');
  let blockerNote = $state('');
  const stop = (t: Ticket) => void stopRun(t.id);
  function closed() {
    review?.abort();
    selected = undefined;
    details = undefined;
    if (trigger?.isConnected) trigger.focus();
    else (activityHeading ?? boardHeading)?.focus();
    trigger = undefined;
  }
  async function open(t: Ticket, event?: MouseEvent, section?: ReviewSection) {
    if (busy) return;
    if (openChat) {
      openChat(t.parent, 'review-run:' + t.id);
      return;
    }
    approvedFiles = false;
    trigger = event?.currentTarget as HTMLElement;
    changes = '';
    blockerNote = '';
    switchProfile = '';
    refining = false;
    guidance = '';
    mergeAttempt = false;
    saved = false;
    saveName = '';
    panel = section === 'changes' ? 'overview' : (section ?? 'overview');
    selected = t;
    slices = [];
    content = '';
    details = undefined;
    await loadDetails(t, section);
  }
  async function loadDetails(t: Ticket, section?: ReviewSection) {
    issue = '';
    review?.abort();
    review = new AbortController();
    const { signal } = review;
    await tick();
    if (signal.aborted || !dialog) return;
    try {
      const data = await get<Details>('/api/agents?details=' + encodeURIComponent(t.task), signal);
      if (signal.aborted) return;
      if (data.version !== t.version) throw Error();
      details = data;
      if (t.runstate === 'waiting_alignment') {
        content = data.receipt?.summary ?? '';
        const builds = data.events.filter((e) => e.kind === 'proposal').at(-1)?.payload.builds;
        if (data.buildPlan && builds)
          slices = normalizeSlices(builds).map((b) => ({ ...b, included: true }));
      }
      if (section === 'changes') {
        await tick();
        if (signal.aborted) return;
        const target = dialog?.querySelector<HTMLDetailsElement>('[data-section="changes"]');
        if (target) {
          target.open = true;
          target.querySelector('textarea')?.focus();
        }
      } else if (section === 'save') {
        await tick();
        if (!signal.aborted) nameField?.focus();
      }
    } catch {
      if (!signal.aborted) issue = 'Couldn’t load this task.';
    }
  }
  async function decide(decision: string, note = changes, renewAccess = false) {
    if (decision === 'resume' && renewAccess !== !!details?.renewal) return;
    if (
      renewAccess &&
      (decision !== 'resume' || panel !== 'overview' || !details?.stages[0]?.envelope)
    )
      return;
    if (staleReview || !selected || busy) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'decide',
        id: selected.id,
        version: selected.version,
        decision,
        ...(renewAccess ? { renewAccess: true } : {}),
        builds: decision === 'align' ? builds : [],
        buildRevision: details?.buildPlan?.revision,
        content:
          decision === 'changes'
            ? note
            : decision === 'refine'
              ? content + '\n\nFeedback\n' + guidance
              : decision === 'done'
                ? ''
                : content,
        integration:
          decision === 'resume' && approvedFiles && details?.integration
            ? { task: details.integration.task, digest: details.integration.digest }
            : undefined,
        switchTo:
          selected.status === 'paused_quota'
            ? { profile: switchProfile || undefined, task: selected.task }
            : undefined
      });
      void drawer?.close();
      void refreshRuns();
    } catch {
      issue = renewAccess
        ? 'Couldn’t renew access. Check your project and folder permissions, then reopen this review.'
        : 'This run may have changed. Close and reopen it before continuing.';
    } finally {
      busy = false;
    }
  }
  const ready = (t: Ticket) =>
    t.runstate === 'completed' || (t.runstate === 'waiting_gate' && t.idx === t.chain.length - 1);
  const pending = $derived.by(() => {
    const children = new Set(
      permits.asks
        .filter((ask) => !ask.local?.workflowInput)
        .map((ask) => ask.chat)
        .filter((chat): chat is string => !!chat)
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
  const inTimeline = (t: Ticket) =>
    !!workerRun && ownsWorkflowInput(t, permits.asks, permits.shownIn);
  const inPill = (t: Ticket) => !!hudParents && ownsWorkflowInput(t, permits.asks, t.child);
  const needsReview = (t: Ticket) =>
    tickets.some((peer) => peer.id === t.id && pending.has(peer.child));
  const column = (t: Ticket) => (ready(t) && !needsReview(t) ? 'Ready' : t.stage);
  const columns = $derived([...new Set([...tickets.flatMap((t) => t.chain), 'Ready'])]);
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
    void drawer?.close();
    await goto('/chats/' + encodeURIComponent(child));
    if (!added) toast('The composer was left unchanged. No request was added.');
  }

  const groups = $derived(activityGroups(runs, pending));
  const waiting = $derived(groups.waiting.length);
  $effect(() => {
    if (!loading && !fault) onWaiting?.(waiting);
  });
  const runId = $derived(docked ? onlyRun : parent ? '' : page.url.searchParams.get('run'));
  const current = $derived(runs.find((t) => t.id === runId));
  const activity = $derived(agentsLink(folder, 'activity'));
  const consumeRequest = hudRequest();
  $effect(() => {
    const ticket = current;
    if (docked) return;
    const url = consumeRequest(page.url, ticket);
    if (!url || !ticket) return;
    untrack(() => {
      void goto(url, { replace: true, reset: false, state: page.state });
      void open(ticket);
    });
  });
  const counts = $derived.by(() => {
    const totals = new Map<string, number>();
    for (const t of runs) {
      const label = runBadge(t, needsReview(t)).label;
      totals.set(label, (totals.get(label) ?? 0) + 1);
    }
    return Array.from(
      totals,
      ([label, n]) =>
        n + ' ' + (label === 'Needs input' && n > 1 ? 'need input' : label.toLowerCase())
    ).join(' · ');
  });
  const shown = $derived(openChat ? inputFirst(runs, needsReview) : runs);
  let reload: () => void;
  $effect(() => {
    const only = onlyRun;
    const ids: string[] = JSON.parse(sources);
    const paths = ids.map(
      (id) =>
        '/api/agents?' +
        new URLSearchParams({
          folder,
          ...(id ? { parent: id } : {}),
          ...(openChat ? { guidance: '1' } : {}),
          ...(only ? { workerRun: only } : {})
        })
    );
    let request: AbortController;
    let timer: ReturnType<typeof setTimeout>;
    // Keep matching cards mounted while the next snapshot loads, including unsent replies.
    tickets = untrack(() =>
      tickets.filter((t) => ids.includes(t.parent) && (!only || t.id === only))
    );
    loading = true;
    fault = false;
    untrack(() => void drawer?.close());
    async function refresh() {
      clearTimeout(timer);
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      try {
        const data = (await Promise.all(paths.map((path) => get<Ticket[]>(path, signal)))).flat();
        if (signal.aborted) return;
        const next = only ? data.filter((t) => t.id === only) : data;
        if (JSON.stringify(next) !== JSON.stringify(tickets)) tickets = next;
        fault = false;
        now = Date.now();
      } catch {
        if (signal.aborted) return;
        request.abort();
        fault = true;
      }
      loading = false;
      timer = setTimeout(refresh, 3000);
    }
    reload = () => {
      loading = !tickets.length;
      fault = false;
      void refresh();
    };
    window.addEventListener('uuli-run-stopped', refresh);
    void refresh();
    return () => {
      window.removeEventListener('uuli-run-stopped', refresh);
      request.abort();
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
      {const done = $derived(
        t.pathStates ? t.pathStates[i] === 'completed' : i < t.idx || t.runstate === 'completed'
      )}
      <li
        class={['min-w-0', { 'text-accent-label': !done && i === t.idx }]}
        aria-current={!done && i === t.idx ? 'step' : undefined}
      >
        {#if done}<span class="text-status-success-label">✓</span>
        {:else if t.pathStates ? t.pathStates[i] === 'running' : i === t.idx && ['running', 'aligning'].includes(t.runstate)}<span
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
      {const group = $derived(rows.filter((t) => column(t) === track))}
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
  {const reviewing = $derived(needsReview(t))}
  {const notice = $derived(teamNotice(t.runstate))}
  {const elsewhere = $derived(
    inTimeline(t) || inPill(t) || (selected?.id === t.id && selected.version === t.version)
  )}
  {const requests = $derived(
    t.runstate === 'needs_user' && !t.private && !reviewing
      ? tickets.filter((p) => p.id === t.id && p.guidance && !p.private)
      : []
  )}
  {const guidance = $derived(
    !reviewing && (openChat || workerRun) && (requests.length || pausedReview(t))
  )}
  {const primary = $derived(
    !reviewing && !t.private && !(openChat && requests.length) && reviewAction(t)
  )}
  {const duration = $derived((t.finished ? Date.parse(t.finished) : now) - Date.parse(t.started))}
  {const agent = $derived(workerFace(library?.agents ?? [], t.agent, t.specialist ?? 'Worker'))}
  {const badge = $derived(runBadge(t, reviewing))}
  {const provider = $derived(AI_NAME[t.cli as keyof typeof AI_NAME] ?? t.cli)}
  <article
    class={[
      `rounded-14 border border-border-control bg-surface-card min-w-0 wrap-anywhere grid gap-2 ${
        parent ? 'p-3 text-small' : 'p-4'
      }`,
      { 'worker-overview': !!workerRun }
    ]}
  >
    {#if openChat}
      <div class="flex items-center gap-2 justify-between">
        <a
          class="inline-flex min-w-0 items-center gap-1.5 font-semibold hover:text-content-link hover:underline"
          data-review={pending.has(t.child) || undefined}
          href={'/chats/' + t.child}
          title={pending.has(t.child)
            ? 'Review in chat'
            : t.child === t.parent
              ? 'Open parent chat'
              : 'Open worker'}
        >
          <span class="line-clamp-2 wrap-anywhere">{t.title}</span>
          <Icon name="external" size={13} class="shrink-0 text-content-secondary" />
        </a>
        {#if t.managed && !['completed', 'cancelled', 'failed'].includes(t.runstate)}
          <HudRunMenu ticket={t} {busy} {stop} {reviewing} />
        {/if}
      </div>
    {:else if !workerRun}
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
    {/if}
    <div class="flex flex-wrap items-center gap-2 text-small text-content-secondary">
      {#if t.spec && !t.private}<WorkerIdentity spec={t.spec} size={28} />{:else}
        <AgentFace
          agent={{
            ...agent,
            icon: t.icon ?? (agent.icon || agent.id.replace(/^builtin-/, 'portrait:'))
          }}
          size={26}
        />
        <span class="min-w-0">
          {agent.name} · {parent
            ? provider
            : [provider, t.model, t.effort].filter(Boolean).join(' · ')}
        </span>
      {/if}
      <span
        class="ms-auto flex items-center gap-1 rounded-full px-2 py-1 text-caption font-semibold {badge.tone} {badge.label ===
        'Needs input'
          ? 'bg-status-caution-surface'
          : badge.label === 'Ready' || badge.label === 'Completed'
            ? 'bg-status-success-surface'
            : 'bg-surface-page'}"
      >
        {badge.label === 'Ready' ? 'Ready for review' : badge.label}
        {#if t.waitReason}<WaitInfo
            hud={!!openChat}
            ticket={t}
            onSwitch={(event) => open(t, event)}
          />{/if}
      </span>
    </div>
    {#if t.branch && !parent}<span class="copyable wrap-anywhere text-small">{t.branch}</span>{/if}
    {#if t.status === 'paused_quota' && t.reset}<p>
        Quota reset · {new Date(t.reset).toLocaleString()}
      </p>{/if}
    {#each tickets.filter((other) => other.id === t.id && other.task !== t.task) as sibling (sibling.task)}
      <a
        class="text-small text-content-link"
        data-review={pending.has(sibling.child) || undefined}
        href={'/chats/' + sibling.child}
      >
        {sibling.private
          ? 'Private chat'
          : (AI_NAME[sibling.cli as keyof typeof AI_NAME] ?? sibling.cli)} · {pending.has(
          sibling.child
        )
          ? 'Review in chat'
          : statusLabel(sibling.status)}
      </a>
    {/each}
    {#if t.alert && !openChat}<p class="text-status-caution-label">
        This run reached your token alert.
      </p>{/if}
    {#if notice && !t.private && !reviewing && !guidance && !elsewhere}
      <p class="text-small text-status-caution-label">{notice}</p>
    {/if}
    {#if !workerRun && (view === 'Flow' || parent) && !(openChat && notice)}
      {@render progress(t)}
    {/if}
    {#if guidance && !elsewhere}
      {#key t.id + ':' + t.version}<RunGuidance ticket={t} />{/key}
    {/if}
    {#if workerRun && !requests.length && t.summary && !t.private}<p
        class="worker-summary line-clamp-3 text-content-secondary"
      >
        {t.summary}
      </p>{/if}
    {#if !parent && !t.private}
      <div
        class="flex flex-wrap items-center gap-2 text-content-secondary text-caption tabular-nums"
      >
        <span title={Number(t.tokens).toLocaleString() + ' tokens'}>
          {formatCompactTokens(Number(t.tokens))} tokens
        </span>
        · {formatDuration(duration)}
        <RunMode ticket={t} />
      </div>
    {/if}

    {#if primary || !openChat}
      <footer
        class={[
          `flex flex-wrap items-center gap-2 ${
            openChat ? '' : 'border-t border-border-subtle pt-2'
          }`,
          { actions: !parent }
        ]}
      >
        {#if primary}
          <Button
            variant={guidance || t.runstate === 'completed' ? 'secondary' : 'primary'}
            size="sm"
            onclick={(e) => open(t, e)}
          >
            {(guidance || elsewhere) && t.runstate === 'needs_user'
              ? 'View details'
              : t.runstate === 'waiting_gate' && ready(t)
                ? 'Review & finish'
                : primary}
          </Button>
          {#if !openChat && !elsewhere}<Advance ticket={t} disabled={busy} />{/if}
        {/if}
        {#if !openChat}
          {#if t.child !== t.parent && !workerRun}
            <a
              class="inline-flex items-center gap-1 text-small text-content-link"
              href={'/chats/' + t.child}
            >
              {pending.has(t.child)
                ? 'Review in chat'
                : t.runstate === 'running' && t.status === 'running'
                  ? 'Steer'
                  : 'Open worker'}
              <Icon name="arrow-right" size={14} />
            </a>
          {/if}
          {#if !t.private}<a
              class="text-small text-content-link"
              href={activity + '&run=' + encodeURIComponent(t.id)}
              onclick={(event) => watchTeam?.(event, t.id)}
            >
              {parentId && !workerRun ? 'Watch the work' : 'Watch team'}
            </a>{/if}
          {#if !parent || workerRun}<a
              class="text-small text-content-link"
              href={'/chats/' + t.parent}
            >
              Parent chat
            </a>{/if}
          {#if t.managed && !['completed', 'cancelled', 'failed'].includes(t.runstate)}
            <div class="ms-auto">
              <Button size="sm" variant="danger" disabled={busy} onclick={() => stop(t)}>
                Stop run
              </Button>
            </div>
          {/if}
        {/if}
      </footer>
    {/if}
  </article>
{/snippet}

{#snippet loadError()}
  <p role="alert" class="p-4 text-status-danger-label">
    {tickets.length
      ? 'Couldn’t refresh activity. The last update may be out of date.'
      : runId
        ? 'Couldn’t load this task.'
        : 'Couldn’t load activity.'}
    <Button variant="secondary" size="sm" onclick={() => reload()}>Reload</Button>
  </p>
{/snippet}
{#if fault && (!runId || (current && !current.private))}
  {@render loadError()}
{/if}
{#if runId}
  {#if current && !current.private}
    {#key current.id}
      <TeamRun
        ticket={current}
        drawerVersion={selected?.id === current.id ? selected.version : undefined}
        {docked}
        {teamHeader}
        peers={tickets.filter((t) => t.id === current.id)}
        {pending}
        {activity}
        {now}
        {busy}
        {open}
        {library}
      />
    {/key}
  {:else}
    {@render teamHeader?.()}
    <div class="p-6">
      {#if !docked}<a class="text-content-link" href={activity}>Back to Activity</a>{/if}
      {#if fault}
        {@render loadError()}
      {:else}
        <p class="mt-4 text-content-secondary">
          {loading
            ? 'Loading task…'
            : current?.private
              ? 'Open the private chat to see this task.'
              : 'This task isn’t available here.'}
        </p>
      {/if}
    </div>
  {/if}
{:else if !parent}
  <TeamActivity
    {groups}
    {pending}
    {library}
    {startTask}
    {now}
    {folder}
    {open}
    {loading}
    {fault}
    bind:heading={activityHeading}
    bind:view
  >
    {#snippet layout(items)}
      {#if view === 'Flow'}
        {#each items as t (t.task)}{@render ticket(t)}{/each}
      {:else}
        {#each initiatives(items) as group (group.id)}
          {#if group.id}
            <details open class="grid min-w-0 gap-3">
              <summary class="cursor-pointer text-small text-content-secondary">
                <strong class="text-body text-content-primary">{group.title}</strong> · {group.summary}
                ·
                <span class="tabular-nums" title={group.tokens.toLocaleString() + ' tokens'}>
                  {formatCompactTokens(group.tokens)} tokens
                </span>
              </summary>
              {@render pipeline(group.branches)}
            </details>
          {:else}
            {@render pipeline(group.branches)}
          {/if}
        {/each}
      {/if}
    {/snippet}
  </TeamActivity>
{:else if tickets.length}
  <section
    {@attach fromAction(hudLinks)}
    class="grid min-w-0 gap-3 wrap-anywhere {workerRun ? '' : 'px-3 py-2.5'}"
    aria-label="Mission Control"
  >
    {#if !workerRun}<p tabindex="-1" bind:this={boardHeading} class="text-small tabular-nums">
        <a href={activity} class="text-content-link">Activity</a> · {runs.length}
        {runs.length === 1 ? 'run' : 'runs'} · {counts}
      </p>{/if}
    {#each shown as t, i (t.task)}
      {#if hudSource && t.parent !== shown[i - 1]?.parent}{@render hudSource(t.parent)}{/if}
      {@render ticket(t)}
    {/each}
  </section>
{/if}

{#if selected}
  {const s = $derived(selected.status === 'paused_quota' ? 'paused_quota' : selected.runstate)}
  {const rework = $derived(reviewChanges(selected, details))}
  {const covered = $derived(inTimeline(selected) || inPill(selected))}
  <div class="contents" {@attach fromAction(hudLinks)}>
    <Drawer
      bind:this={drawer}
      bind:element={dialog}
      locked={busy}
      onclose={closed}
      title={panel === 'save' ? 'Save as workflow' : selected.title}
      eyebrow={panel === 'save'
        ? selected.title
        : details?.integration?.recovery
          ? 'Shared starting copy · Paused'
          : selected.stage + ' · ' + statusLabel(s)}
    >
      {#snippet navigation()}
        {#if !staleReview && panel !== 'save'}
          <nav aria-label="Run details" class="flex gap-4 sm:gap-6 overflow-x-auto">
            {#each tabs as tab}
              <button
                type="button"
                disabled={busy}
                aria-current={panel === tab.id ? 'page' : undefined}
                onclick={() => visit(tab.id)}
                class="border-b-2 pt-1 pb-3 text-body font-semibold whitespace-nowrap focus-visible:-outline-offset-2 {panel ===
                tab.id
                  ? 'border-accent text-accent-label'
                  : 'border-transparent text-content-secondary hover:text-content-primary'}"
              >
                {tab.label}
              </button>
            {/each}
          </nav>
        {/if}
      {/snippet}
      {#if staleReview}
        <p role="status">This run changed. Close and reopen it to review the latest step.</p>
      {:else if !details}
        {#if issue}
          <p role="alert">
            {issue}
            <Button variant="secondary" size="sm" onclick={() => selected && loadDetails(selected)}>
              Reload
            </Button>
          </p>
          <a class="text-content-link" href={'/chats/' + selected.child}>Open chat</a>
        {:else}
          <p role="status">Loading results…</p>
        {/if}
      {:else if panel === 'usage'}
        <RunUsage {details} ticket={selected} {library} {now} />
      {:else if panel === 'save'}
        {#if saved}
          <p
            role="status"
            class="rounded-10 bg-status-success-surface p-4 text-status-success-label"
          >
            Workflow saved.
          </p>
        {:else}
          <label class="grid gap-2 text-body font-semibold">
            Workflow name
            <input
              class="field p-2 font-normal"
              bind:this={nameField}
              bind:value={saveName}
              disabled={busy}
            />
          </label>
          <p class="mt-4 mb-3 text-small text-content-secondary">
            Review the goals and briefs. Any ticket details in a brief will also be saved.
          </p>
          <ol class="grid gap-3">
            {#each details.template ?? details.stages as stage, i}
              <li class="rounded-12 border border-border-subtle bg-surface-card p-4">
                <h3 class="font-semibold">
                  {stepNumber(details.template ?? details.stages, i)}. {stage.name}
                </h3>
                {pathOptions(stage)}
                <p class="copyable mt-2 whitespace-pre-wrap">{stage.goal}</p>
                {#if stage.briefTemplate}<p
                    class="copyable mt-2 whitespace-pre-wrap text-small text-content-secondary"
                  >
                    {stage.briefTemplate}
                  </p>{/if}
              </li>
            {/each}
          </ol>
        {/if}
      {:else if panel === 'diff'}
        <TeamDiff task={selected.task} {details} />
      {:else if details.renewal && details.stages[0]?.envelope}
        <RenewTeamAccess
          scope={details.stages[0].envelope}
          renewal={details.renewal}
          ticket={selected}
          steps={details.steps}
        />
      {:else if s === 'interrupted' && details.integration?.recovery}
        <IntegrationReview review={details.integration} bind:approved={approvedFiles} />
      {:else}
        {const review = $derived(latestReview(selected, details))}
        <div class="overview grid grid-cols-1 gap-4 min-w-0">
          {#if s === 'interrupted' && !details.integration}
            <p>
              Check the team’s progress below. Choose Resume to retry interrupted work, or close
              this window to leave it paused.
            </p>
          {/if}
          {#if rework && s !== 'needs_user'}<ReviewChanges
              bind:note={blockerNote}
              {rework}
              {busy}
              submit={(note) => decide('changes', note)}
            />{/if}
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
          {:else if s === 'interrupted' && details.integration}
            <IntegrationReview review={details.integration} bind:approved={approvedFiles} />
          {:else if s === 'needs_user' && covered}
            <p>Answer the question in the chat.</p>
          {:else if s === 'needs_user'}
            <RunGuidance ticket={selected} {details} inline />
          {:else if details.receipt?.summary}
            <p class="copyable whitespace-pre-wrap wrap-anywhere">
              {details.receipt.summary}
            </p>
          {/if}
          <RunOverview ticket={selected} {details} {library} {pending} />
          <details class="text-small rounded-12 border border-border-subtle bg-surface-card">
            <summary class="cursor-pointer font-medium p-3">Ticket and stage goal</summary>
            <div class="grid gap-2 px-3 pb-3 copyable wrap-anywhere">
              <strong>{selected.title}</strong>
              <p class="whitespace-pre-wrap text-content-secondary">{selected.goal}</p>
              {#if details.slice}<p class="whitespace-pre-wrap">{sliceText(details.slice)}</p>{/if}
            </div>
          </details>
          {#each details.events.filter((e) => e.kind === 'orchestrator_answer') as answer}
            <details>
              <summary class="cursor-pointer">Orchestrator answered a worker</summary>
              <p class="copyable">{answer.payload.quote}</p>
            </details>
          {/each}
          {#if !covered && !rework && selected.built && (s === 'waiting_gate' || s === 'needs_user')}
            {const builder = $derived(builderName(selected, details))}
            <details data-section="changes">
              <summary class="cursor-pointer">Request changes</summary>
              <textarea
                aria-label="Changes for {builder}"
                maxlength="40000"
                bind:value={changes}
                rows="3"
                class="field my-2 w-full p-2"></textarea>
              <Button
                disabled={!changes.trim() || busy}
                variant="secondary"
                onclick={() => decide('changes')}
              >
                Send to {builder}
              </Button>
            </details>
          {/if}
          {#if review}
            {#each [['Agreed blockers', !rework && review.agreed], ['Single-reviewer blockers', !rework && review.single], ['Suggestions', review.suggestions]] as pair}
              {#if Array.isArray(pair[1]) && pair[1].length}
                <h3 class="mt-3 font-semibold">{pair[0]}</h3>
                {#each pair[1] as finding}
                  <p class="copyable wrap-anywhere">
                    {finding.summary} · {finding.raisedBy.join(', ')}
                  </p>
                {/each}
              {/if}
            {/each}
          {/if}
          {#if details.receipt?.changedFiles?.length}
            <button
              type="button"
              class="flex gap-2 items-center justify-between rounded-10 border border-border-subtle bg-surface-card p-3 text-body hover:bg-surface-card-hover"
              onclick={() => visit('diff')}
            >
              Review diff · {details.receipt.changedFiles.length}
              {details.receipt.changedFiles.length === 1 ? 'file' : 'files'}
              <Icon name="chevron-right" size={14} />
            </button>
          {/if}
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
          {#if details.receipt?.checks?.length}<WorkflowChecks
              checks={details.receipt.checks}
              agent={workerFace(library?.agents ?? [], selected.agent, selected.specialist).name}
            />{/if}
          {#if details.pull}
            {const pull = $derived(details.pull)}
            <p class="copyable wrap-anywhere">
              {pull.repo} #{pull.number} ·
              <span class={pullTone(pull.state)}>
                <Icon name={pullIcon(pull.state)} size={14} class="inline" />
                {pullLabels[pull.state]}
              </span>
              · {pull.sha.slice(0, 10)} → {pull.base}
            </p>
            <a
              href={reviewURL(pull.repo, pull.number)}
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
          <Button
            variant="secondary"
            size="sm"
            class="justify-self-start"
            disabled={busy}
            onclick={() => visit('save')}
          >
            <Icon name="flow" size={15} />Save as workflow
          </Button>
        </div>
      {/if}
      {#snippet footer()}
        {#if selected && details && !staleReview && (panel === 'overview' || panel === 'save')}
          {#if issue}<p role="alert" class="mb-2 text-small">{issue}</p>{/if}
          <div class="flex flex-wrap items-center gap-3">
            {#if panel !== 'overview'}
              <Button variant="secondary" disabled={busy} onclick={() => visit('overview')}>
                Back to overview
              </Button>
              {#if panel === 'save' && !saved}
                <Button class="ms-auto" {busy} disabled={!saveName.trim()} onclick={promote}>
                  Save workflow
                </Button>
              {/if}
            {:else}
              {#if details.renewal && details.stages[0]?.envelope}
                <Button {busy} onclick={() => decide('resume', '', true)}>
                  {s === 'needs_user'
                    ? 'Renew access'
                    : s === 'paused_quota'
                      ? 'Renew & retry'
                      : 'Renew & resume'}
                </Button>
                <Button disabled={busy} variant="secondary" onclick={() => drawer?.close()}>
                  Keep paused
                </Button>
              {:else if s === 'waiting_alignment'}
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
                    {split
                      ? 'We’re aligned, launch ' + builds.length + ' builders'
                      : 'Approve spec'}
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
                <Button
                  {busy}
                  variant={rework ? 'secondary' : 'primary'}
                  onclick={() => decide('advance')}
                >
                  {selected.idx === selected.chain.length - 1
                    ? 'Finish task'
                    : 'Approve and continue'}
                </Button>
              {:else if s === 'needs_user' && !covered}
                <Advance
                  ticket={selected}
                  disabled={busy || staleReview}
                  refresh={() => void drawer?.close()}
                />
              {:else if s === 'interrupted' && details.integration?.recovery}
                {const recovery = $derived(details.integration.recovery)}
                <Button
                  {busy}
                  disabled={!approvedFiles ||
                    !!issue ||
                    !!recovery.problem ||
                    !details.integration.files.length}
                  onclick={() => decide('resume')}
                >
                  Resume {recovery.count}
                  {recovery.count === 1 ? 'step' : 'steps'}
                </Button>
              {:else if ['interrupted', 'paused_quota'].includes(s)}
                <Button
                  {busy}
                  disabled={!!details.integration && !approvedFiles}
                  onclick={() => decide('resume')}
                >
                  {details.integration
                    ? 'Apply and resume'
                    : switchProfile
                      ? 'Switch and resume'
                      : 'Resume'}
                </Button>
              {/if}

              {#if details.stages[0]?.envelope && ['interrupted', 'paused_quota'].includes(s)}
                <Button variant="secondary" disabled={busy} onclick={() => decide('done')}>
                  Mark as done
                </Button>
              {/if}
              {#if !details.renewal}
                <a
                  class="text-content-link text-small self-center"
                  href={'/chats/' + (details?.integration?.recovery?.sourceChat ?? selected.child)}
                >
                  Open chat
                </a>
              {/if}
            {/if}
          </div>
        {/if}
      {/snippet}
    </Drawer>
  </div>
{/if}

<style>
  @media (max-height: 820px) {
    :global(.linux-chat) .worker-overview {
      gap: 0.25rem;
      padding-block: 0.375rem;
    }
    :global(.linux-chat) .worker-summary {
      -webkit-line-clamp: 1;
      line-clamp: 1;
    }
    :global(.linux-chat) .worker-overview > footer {
      padding-block-start: 0.25rem;
    }
  }
  @media (max-height: 700px) {
    :global(.linux-chat) .worker-summary {
      display: none;
    }
  }
  .board {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  }
  .actions a {
    padding-block: 0.25rem;
    padding-inline: 0.375rem;
    border-radius: var(--radius-6);
    font-weight: 500;
  }
  .actions a:hover {
    background: var(--color-accent-surface);
  }
  .overview :is(textarea, input) {
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  .overview textarea {
    inline-size: 100%;
  }
</style>
