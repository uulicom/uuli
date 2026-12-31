<script module lang="ts">
  import ReturnReview from './ReturnReview.svelte';
  import StopRun from './StopRun.svelte';
  import type { TeamDraft as Draft } from './team-feed.ts';
  // Keep a single round trip in this window. Never put a draft in the URL or storage.
  let visit:
    | {
        run: string;
        scroll: number;
        anchor?: string;
        offset: number;
        rail: number;
        shown: string[];
        selected: string;
        mapVisible: boolean;
        mapStep: string;
        collapsed: boolean;
        draft: Draft;
      }
    | undefined;
</script>

<script lang="ts">
  import { AI_NAME } from './progress.ts';
  import TextActions from './TextActions.svelte';
  import { addQuote } from './passages.ts';
  import { renderMarkdown } from '#lib/ui/markdown.ts';
  import Segmented from '#lib/ui/Segmented.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import RunUsage from './RunUsage.svelte';
  import TeamGraph from './TeamGraph.svelte';
  import TeamMap from './TeamMap.svelte';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import {
    teamViewKey,
    teamDraftsKey,
    teamRows,
    teamFeed,
    stepPosts,
    splitUpdate,
    teamMentions,
    type TeamRow
  } from './team-feed.ts';
  import TeamDiff from './TeamDiff.svelte';
  import PlanHistory from './PlanHistory.svelte';
  import { pathLayers } from './workflow-paths.ts';
  import RunAlerts from './RunAlerts.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import WorkflowChecks from './WorkflowChecks.svelte';
  import { clock, dateWords } from '@uuli/contract';
  import { getContext, tick, untrack } from 'svelte';
  import { beforeNavigate } from '$app/navigation';
  import { screenSignal } from '#lib/screen-signal.ts';
  import { send, Refused } from '#lib/api.ts';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { formatCompactTokens, formatDuration, exactTokens } from '#lib/ui/format.ts';
  import { attemptLink } from './sidebar-runs.ts';
  import RunGuidance from './RunGuidance.svelte';
  import WaitInfo from './WaitInfo.svelte';
  import Advance from './Advance.svelte';
  import AgentFace from './AgentFace.svelte';
  import { type TeamLibrary } from './team.ts';
  import { chats, followAnswer } from './store.svelte.ts';
  import {
    actionLabel,
    reviewChanges,
    needsChat,
    statusLabel,
    ticketLabel,
    ticketState,
    workerFace,
    type Review,
    type Ticket,
    type Details
  } from './workflow-activity.ts';

  let {
    ticket: incoming,
    drawerVersion,
    docked = false,
    teamHeader,
    peers,
    pending,
    activity,
    busy: working,
    open,
    library,
    now
  }: {
    ticket: Ticket;
    drawerVersion?: number;
    docked?: boolean;
    teamHeader?: import('svelte').Snippet<[import('svelte').Snippet?]>;
    peers: Ticket[];
    pending: ReadonlySet<string>;
    activity: string;
    busy: boolean;
    open: Review;
    library?: TeamLibrary;
    now: number;
  } = $props();
  // MissionControl keys us by run. The list and details have independent clocks.
  // During a handoff keep the last matched pair, never new controls over old steps.
  let snapshot = $state.raw<{ ticket: Ticket; details: Details }>();
  let reconnecting = $state(false);
  const hidden = $derived(peers.some((t) => t.private));
  const stalePair = $derived(
    !!snapshot &&
      (snapshot.ticket.version !== incoming.version || snapshot.ticket.task !== incoming.task)
  );
  const ticket = $derived(!hidden && stalePair && snapshot ? snapshot.ticket : incoming);
  const details = $derived(hidden ? undefined : snapshot?.details);
  const busy = $derived(working || stalePair || reconnecting);
  const previous = untrack(() =>
    !docked && visit?.run === ticket.id && !peers.some((peer) => peer.private) ? visit : undefined
  );
  if (!untrack(() => docked)) visit = undefined;
  const drafts = getContext<Map<string, Draft> | undefined>(teamDraftsKey);
  const dockedRun = untrack(() => (docked && !peers.some((peer) => peer.private) ? ticket.id : ''));
  const draft = $state<Draft>(
    drafts?.get(dockedRun) ?? previous?.draft ?? { text: '', sending: false, failure: '' }
  );
  if (dockedRun) drafts?.set(dockedRun, draft);
  const postAvatarSize = 36;
  let composer = $state<HTMLTextAreaElement>();
  let problem = $state(false);
  let expanded = $state(false);
  let retry = $state(0);
  const status = $derived(ticketState(ticket));
  const duration = $derived(
    formatDuration(
      (ticket.finished ? Date.parse(ticket.finished) : now) - Date.parse(ticket.started)
    )
  );
  const tokens = $derived(Number(ticket.tokens));
  const finished = $derived(['completed', 'cancelled', 'failed'].includes(ticket.runstate));
  const label = $derived(actionLabel(ticket, pending));
  const inChat = $derived(needsChat(ticket, pending));
  const finalGate = $derived(
    ticket.runstate === 'waiting_gate' && ticket.idx === ticket.chain.length - 1
  );
  const agents = $derived([...(library?.agents ?? []), ...(library?.removed ?? [])]);
  // Refresh on team changes. Clock ticks and token counts do not affect the feed.
  const revision = $derived(
    JSON.stringify([
      incoming.version,
      incoming.runstate,
      incoming.parentState,
      incoming.pathStates,
      incoming.teamMessages,
      incoming.task,
      peers.map((t) => [t.task, t.child, t.status, t.private])
    ])
  );
  const task = $derived(incoming.task);
  const current = $derived(
    details?.stages[ticket.idx]?.standIn ?? workerFace(agents, ticket.agent, ticket.specialist)
  );
  const steps = $derived(
    details?.steps.flatMap((s) => (s.task ? [{ ...s, taskId: s.task }] : [])) ?? []
  );
  const recovery = $derived(
    ticket.runstate === 'interrupted' ? details?.integration?.recovery : undefined
  );
  const paused = $derived(new Set(recovery?.tasks));
  const entries = $derived(
    details
      ? teamFeed(
          details,
          steps
            .filter((s) => !paused.has(s.taskId))
            .map((s) => (s.child && pending.has(s.child) ? { ...s, status: 'waiting_user' } : s))
        )
      : []
  );
  const stages = $derived(
    details
      ? teamRows(details, ticket, pending, agents).map((row) =>
          row.step && paused.has(row.step.taskId)
            ? { ...row, status: 'Paused', needs: false, tone: 'text-content-secondary' }
            : row
        )
      : []
  );
  const byId = $derived(new Map(stages.map((row) => [row.id, row])));
  import { teamViews, type TeamView } from './workbench.ts';
  const tabs = teamViews.map((id) => ({ id, label: id }));
  const inspector = getContext<{ view: TeamView } | undefined>(teamViewKey);
  let view = $state<TeamView>(untrack(() => inspector?.view ?? 'Chat'));
  $effect(() => {
    if (inspector) inspector.view = view;
  });
  let showUsage = $state(false);
  let filter = $state('');
  const member = $derived(byId.get(filter));
  let moreMembers = $state(false);
  let memberWidth = $state(0);
  // Reserve one button for the overflow menu when the team outgrows the slot.
  const capacity = $derived(Math.max(1, Math.min(6, Math.floor(memberWidth / 32))));
  const memberLinks = $derived(stages.some((row) => row.href));
  const visibleMembers = $derived(
    memberLinks || stages.length > capacity ? capacity - 1 : capacity
  );
  function filterBy(row: TeamRow) {
    filter = member?.id === row.id ? '' : row.id;
    follow = true;
    moreMembers = false;
  }
  const filtered = $derived(stepPosts(entries, member?.id));
  const liveRows = $derived(filtered.filter((e) => e.kind === 'step' && e.live));
  let showLive = $state(false);
  const visiblePosts = $derived(
    liveRows.length > 2 && !showLive ? filtered.slice(0, -liveRows.length) : filtered
  );
  const done = $derived(stages.filter((r) => r.done).length);
  const running = $derived(stages.filter((r) => r.live).length);
  const lead = $derived(hidden ? undefined : ticket.parentAgent);
  const who = $derived(lead?.name ?? 'Uuli');
  const handoff = $derived(
    !hidden &&
      !!details &&
      ticket.runstate === 'running' &&
      stages.length > 0 &&
      done === stages.length
  );
  const parentState = $derived(
    details?.parentState ?? ticket.parentState ?? (details?.coordinating ? 'coordinating' : 'idle')
  );
  const reviewing = $derived(
    !hidden &&
      !finished &&
      pending.has(ticket.parent) &&
      (parentState === 'coordinating' || handoff || details?.coordinating)
  );
  const coordinating = $derived(
    !hidden &&
      !!details &&
      ticket.runstate === 'running' &&
      !details.renewal &&
      !reviewing &&
      parentState === 'coordinating'
  );
  const liveParent = $derived(
    ticket.runstate === 'running' && !reviewing && !details?.renewal
      ? details?.parentActivity
      : undefined
  );
  const parentBusy = $derived(
    !hidden &&
      !reviewing &&
      !details?.renewal &&
      (handoff || !!liveParent) &&
      parentState === 'busy'
  );
  const activityLine = $derived(
    details?.renewal
      ? 'Review team access'
      : reviewing
        ? 'Needs your input'
        : liveParent?.status ||
          (coordinating
            ? handoff
              ? 'Coordinating next steps'
              : 'Coordinating'
            : parentBusy
              ? 'Working in parent chat'
              : handoff
                ? 'Waiting for next steps'
                : 'Coordinator')
  );
  const progressLabel = $derived(
    handoff
      ? done + (done === 1 ? ' step done' : ' steps done')
      : done + ' of ' + stages.length + ' complete'
  );
  const headline = $derived(
    inChat || reviewing || details?.renewal
      ? 'Needs your input'
      : ticket.waitReason
        ? 'Waiting'
        : status === 'waiting_parent' && running
          ? 'Running'
          : coordinating && !running
            ? who + ' is coordinating'
            : parentBusy
              ? who + ' is working'
              : ticketLabel(ticket)
  );
  const needs = $derived(stages.find((r) => r.needs && r.step));
  const mentions = $derived(teamMentions(stages));

  // Resolve names only in prose. Keep source code, link labels and URLs literal.
  function renderWords(node: HTMLElement, text: string, to?: TeamRow) {
    node.innerHTML = renderMarkdown(text);
    if (!to && !text.includes('@')) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let leading: Text | undefined;
    while (walker.nextNode()) {
      const child = walker.currentNode as Text;
      leading ??= child;
      if (!child.parentElement?.closest('a, code, pre, .link-address')) nodes.push(child);
    }
    function pieces(source: string, address: boolean) {
      return mentions(source, to, address).map((part) => {
        if (!part.title) return part.text;
        const tag = document.createElement(part.href ? 'a' : 'span');
        tag.className = 'font-medium text-accent-label';
        if (part.href) {
          tag.setAttribute('href', part.href);
          tag.dataset.memberChat = '';
          tag.className += ' rounded-4 bg-accent-surface px-1 py-0.5 no-underline hover:underline';
        }
        tag.title = part.href ? 'Open chat · ' + part.title : part.title;
        tag.textContent = part.text;
        return tag;
      });
    }
    const first = nodes[0];
    const inline =
      first &&
      node.firstElementChild?.tagName === 'P' &&
      first === leading &&
      node.firstElementChild.contains(first);
    if (to && !inline) node.prepend(...pieces('', true));
    for (const child of nodes) {
      const address = !!inline && first === child;
      if ((address && to) || child.data.includes('@'))
        child.replaceWith(...pieces(child.data, address));
    }
  }
  let shown = $state<string[]>(previous?.shown ?? []);
  // Keep reading choices with the run when the dock rebuilds the conversation.
  const more = $derived(draft.expandedPosts ?? []);
  function togglePost(id: string) {
    if (more.includes(id)) {
      draft.expandedPosts = more.filter((key) => key !== id);
    } else {
      follow = false;
      draft.expandedPosts = [...more, id];
    }
  }
  let selected = $state(previous?.selected ?? '');
  let mapVisible = $state(previous?.mapVisible ?? false);
  let mapStep = $state(previous?.mapStep ?? '');
  let collapsed = $state(previous?.collapsed ?? false);
  const usage = $derived(docked && showUsage && !!details);
  const diffing = $derived(docked && view === 'Diff');
  const progress = $derived(docked && view === 'Progress' && !!details);
  const mapping = $derived(
    (docked ? view === 'Map' : mapVisible) && !hidden && !problem && stages.length > 0
  );
  async function inspect(id: string) {
    selected = id;
    view = 'Progress';
    await tick();
    rail?.querySelector<HTMLButtonElement>('[aria-expanded="true"][data-step]')?.focus();
  }
  function toggle(id: string) {
    shown = shown.includes(id) ? shown.filter((value) => value !== id) : [...shown, id];
  }
  const rework = $derived(reviewChanges(ticket, details));
  const guidance = $derived(!inChat && (ticket.runstate === 'needs_user' || !!rework));
  const active = $derived(
    !finished && details && ticket.status === 'running' && ticket.child !== ticket.parent
      ? ticket.child
      : ''
  );
  const stream = $derived(active && chats.thinking[active] ? active : '');
  $effect(() => {
    if (stream) return followAnswer(stream);
  });
  $effect(() => {
    void revision;
    void retry;
    void draft.accepted;
    if (hidden) {
      snapshot = undefined;
      problem = reconnecting = false;
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const path = '/api/agents?details=' + encodeURIComponent(task);
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    async function read(deadline = screenSignal(signal)) {
      try {
        const response = await fetch(path, { signal: deadline });
        if (signal.aborted) return;
        // The run changed between the server's versioned reads. The list
        // refresh may also land on either side. Retry within the same deadline.
        if (response.status === 409) {
          refresh = setTimeout(() => read(deadline), 1000);
          return;
        }
        if (!response.ok) {
          if (response.status >= 500 || response.status === 429) throw new Error();
          snapshot = undefined;
          reconnecting = false;
          problem = true;
          return;
        }
        const v: Details = await response.json();
        if (signal.aborted) return;
        if (v.version !== incoming.version) {
          refresh = setTimeout(() => read(deadline), 1000);
          return;
        }
        snapshot = { ticket: incoming, details: v };
        problem = reconnecting = false;
        failures = 0;
        // An interrupted turn can leave the queue without posting another line.
        if (
          v.parentActivity ||
          v.coordinating ||
          v.parentState === 'coordinating' ||
          v.steps.some((s) => s.status === 'running' || s.status === 'aligning')
        )
          refresh = setTimeout(read, 2000);
      } catch {
        if (signal.aborted) return;
        reconnecting = !!snapshot;
        problem = !snapshot;
        refresh = setTimeout(read, Math.min(1000 * 2 ** failures++, 15000));
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(refresh);
    };
  });
  function chat(id: string) {
    return '/chats/' + encodeURIComponent(id);
  }
  function fileCount(n: number) {
    return n + ' changed ' + (n === 1 ? 'file' : 'files');
  }
  let feed = $state<HTMLElement>();
  let feedHeight = $state(0);
  let rail = $state<HTMLElement>();
  let follow = $state(!previous);
  let restored = false;
  $effect(() => {
    if (!details || !feed || !previous || restored) return;
    restored = true;
    const anchor = Array.from(feed.querySelectorAll<HTMLElement>('[data-post]')).find(
      (el) => el.dataset.post === previous.anchor
    );
    feed.scrollTop = anchor
      ? anchor.getBoundingClientRect().top - feed.getBoundingClientRect().top - previous.offset
      : previous.scroll;
    if (rail) rail.scrollTop = previous.rail;
    follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
  });
  beforeNavigate(({ to }) => {
    if (
      docked ||
      !feed ||
      !details ||
      !steps.some((s) => s.child && chat(s.child) === to?.url.pathname)
    )
      return;
    const top = feed.getBoundingClientRect().top;
    const anchor = Array.from(feed.querySelectorAll<HTMLElement>('[data-post]')).find(
      (el) => el.getBoundingClientRect().bottom > top
    );
    visit = {
      run: ticket.id,
      anchor: anchor?.dataset.post,
      offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
      scroll: feed.scrollTop,
      rail: rail?.scrollTop ?? 0,
      shown: [...shown],
      selected,
      mapVisible,
      mapStep,
      collapsed,
      draft
    };
  });
  async function jump(id: string) {
    view = 'Chat';
    filter = '';
    if (entries.some((e) => e.id === id && e.kind === 'step' && e.live)) showLive = true;
    if (id.startsWith('task-') && paused.has(id.slice(5))) id = 'recovery';
    expanded = false;
    follow = false;
    await tick();
    const row = Array.from(feed?.querySelectorAll<HTMLElement>('[data-post]') ?? []).find(
      (el) => el.dataset.post === id
    );
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'center' });
  }
  $effect(() => {
    void mapping;
    void view;
    void usage;
    void feedHeight;
    void expanded;
    void visiblePosts.length;
    void entries.length;
    void entries.at(-1)?.id;
    void activityLine;
    void liveParent?.at;
    void status;
    if (feed && follow)
      void tick().then(() => {
        if (feed && follow) feed.scrollTop = feed.scrollHeight;
      });
  });
  const maxText = 16_000;
  const canSend = $derived(!!details && !problem && !stalePair && !reconnecting && !draft.sending);
  const ready = $derived(canSend && draft.text.length <= maxText && !!draft.text.trim());
  async function draftRetry(message: string) {
    if (draft.sending || !composer) return;
    if (!draft.text.includes(message)) {
      draft.text = [draft.text, message].filter(Boolean).join('\n\n');
      draft.failure = '';
    }
    await focusDraft();
  }
  async function focusDraft() {
    await tick();
    composer?.focus();
    composer?.setSelectionRange(draft.text.length, draft.text.length);
  }
  async function postMessage(explanation?: string) {
    if (!canSend) return;
    const text = (explanation ?? draft.text).trim();
    if (!text) return;
    if (text.length > maxText) {
      draft.failure = 'Select a shorter passage to explain.';
      return;
    }
    draft.failure = '';
    draft.sending = true;
    try {
      // A lost response can mean the message was already saved.
      if (draft.attempt?.text !== text) draft.attempt = { text, nonce: crypto.randomUUID() };
      const { accepted } = await send<{ accepted: string }>(
        '/api/chats/' + encodeURIComponent(ticket.parent),
        'POST',
        { text, team: { run: ticket.id, nonce: draft.attempt.nonce } },
        { Prefer: 'respond-async' }
      );
      if (!accepted) throw Error();
      draft.accepted = accepted;
      filter = '';
      draft.attempt = undefined;
      if (!explanation) draft.text = '';
      follow = true;
    } catch (error) {
      draft.failure =
        error instanceof Refused && [404, 409].includes(error.status)
          ? 'Check that this team is still available in the parent chat.'
          : 'Couldn’t confirm delivery. Try sending again.';
    } finally {
      draft.sending = false;
    }
  }
</script>

{#snippet stamp(time?: string)}
  {#if time}<time
      class="text-caption text-content-muted whitespace-nowrap"
      datetime={time}
      title={dateWords(new Date(time)) + ' at ' + clock(new Date(time))}
    >
      {clock(new Date(time))}
    </time>{/if}
{/snippet}

{#snippet words(id: string, text: string, to?: TeamRow)}
  {@const split = splitUpdate(text)}
  {@const expandedNote = more.includes(id)}
  <div
    class="markdown"
    data-answer-line={id}
    {@attach (node) => renderWords(node, expandedNote ? text : split.preview, to)}
  ></div>
  {#if split.more}
    <button
      type="button"
      class="block mt-1 text-small text-content-link hover:underline"
      aria-expanded={expandedNote}
      onclick={() => togglePost(id)}
    >
      {expandedNote ? 'Show less' : 'Read more'}
    </button>
  {/if}
{/snippet}

{#snippet avatar(size: number, fallback = false)}
  {#if lead && !fallback}<AgentFace agent={lead} {size} />{:else}<MarkCircle {size} label="" />{/if}
{/snippet}
{#snippet coordinator()}
  <a
    href={chat(ticket.parent)}
    aria-label={'Open parent chat · ' + who + ' · ' + activityLine}
    class:coordinator-active={coordinating || parentBusy}
    class="flex min-w-0 items-center gap-2.5 rounded-10 py-2 px-2.5 hover:bg-surface-card-hover {coordinating ||
    parentBusy
      ? 'bg-accent-surface'
      : reviewing || details?.renewal
        ? 'bg-status-caution-surface'
        : ''}"
  >
    {@render avatar(32)}
    <span class="grid flex-1 min-w-0">
      <span class="text-body font-semibold truncate">{who}</span>
      <span
        class="flex items-center gap-1.5 text-caption {coordinating || parentBusy
          ? 'text-accent-label'
          : reviewing || details?.renewal
            ? 'text-status-caution-label'
            : 'text-content-secondary'}"
      >
        {#if coordinating || parentBusy}<ActivitySpinner
          />{:else if reviewing || details?.renewal}<Icon name="pause" size={14} />{/if}
        {activityLine}
      </span>
    </span>
    <Icon name="chat" size={16} class="text-content-secondary" />
  </a>
{/snippet}

{#snippet segments()}
  {#if !handoff}
    <span class="segments flex gap-0.5" aria-hidden="true">
      {#each stages as row}
        <span
          class="flex-1 h-1 rounded-full {row.done
            ? 'bg-status-success'
            : row.live
              ? 'bg-accent'
              : row.needs
                ? 'bg-status-caution'
                : 'bg-border-control'}"
        ></span>
      {/each}
    </span>
  {/if}
{/snippet}
{#snippet mapToggle()}
  {#if stages.length}
    <button
      type="button"
      aria-pressed={mapping}
      aria-label="Work map"
      title={mapping ? 'Back to Team chat' : 'Show work map'}
      class="pressable inline-flex items-center gap-1.5 rounded-8 px-2.5 py-1.5 text-small font-medium hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
      onclick={() => {
        expanded = false;
        mapVisible = !mapping;
      }}
    >
      <Icon name="flow" size={16} />Work map
    </button>
  {/if}
{/snippet}
{#snippet usageToggle()}
  {#if !hidden}
    <button
      type="button"
      class="usage pressable flex items-center gap-1 rounded-full px-2 py-1.5 text-caption text-content-secondary tabular-nums border border-border-subtle bg-surface-card hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label aria-pressed:border-accent-line"
      aria-label="Time &amp; tokens"
      aria-pressed={usage}
      disabled={!details}
      title={'Time & tokens · ' + duration + ' · ' + exactTokens(tokens)}
      onclick={() => (showUsage = !showUsage)}
    >
      <Icon name="clock" size={14} />{duration}
      <span aria-hidden="true">·</span>
      <Icon name="usage" size={14} />{formatCompactTokens(tokens)}<span class="units">tokens</span>
    </button>
  {/if}
{/snippet}
<div class="run min-h-full h-full min-w-0 flex flex-col" class:docked>
  {@render teamHeader?.(usageToggle)}
  {#if !docked}
    <header
      class="flex flex-wrap items-center gap-2 px-5 py-3 border-b border-border-subtle text-body"
    >
      <a
        href={activity}
        class="inline-flex items-center gap-2 text-content-secondary hover:underline"
      >
        <Icon name="arrow-right" class="rotate-180" />Activity
      </a>
      <Icon name="chevron-right" size={15} />
      <h1 class="min-w-0 flex-1 basis-32 truncate font-semibold" title={ticket.title}>
        {ticket.title}
      </h1>
      {#if !hidden}
        {@render mapToggle()}
        <span
          class:coordinator-active={!label && (coordinating || parentBusy)}
          class="status inline-flex items-center gap-1 rounded-full text-caption font-medium px-2.5 py-1 {label &&
          !finished
            ? 'bg-status-caution-surface text-status-caution-label'
            : ticket.runstate === 'completed'
              ? 'bg-status-success-surface text-status-success-label'
              : coordinating || parentBusy
                ? 'bg-accent-surface text-accent-label'
                : 'bg-surface-inset text-content-secondary'}"
        >
          {#if active || coordinating || parentBusy}<ActivitySpinner />{/if}
          {headline}
          <WaitInfo {ticket} onSwitch={(e) => open(ticket, e)} />
        </span>
        <button
          type="button"
          disabled={busy}
          class="pressable inline-flex items-center gap-1.5 rounded-full border border-border-subtle px-2.5 py-1 text-caption text-content-secondary hover:bg-surface-card-hover tabular-nums"
          title={'Time & tokens · ' + exactTokens(tokens)}
          aria-label={'Time and tokens, ' + duration + ', ' + exactTokens(tokens)}
          onclick={(e) => open(ticket, e, 'usage')}
        >
          <Icon name="usage" size={14} />{duration} · {formatCompactTokens(tokens)} tokens
        </button>
      {/if}
      {#if !hidden && ticket.managed}<StopRun run={ticket} />{/if}
      {#if !hidden && !finished}
        <RunAlerts {ticket} />
      {/if}
    </header>
  {/if}
  {#if problem || reconnecting}
    <p role="alert" class="px-3 py-2 text-small text-status-danger-label">
      {reconnecting
        ? 'Couldn’t refresh this team’s updates.'
        : 'Couldn’t load this team’s updates.'}
      <Button variant="secondary" size="sm" onclick={() => retry++}>Reload</Button>
    </p>
  {/if}
  {#if usage && details}
    <div
      class="flex-1 min-h-0 overflow-auto overscroll-contain p-3.5 border-t border-border-subtle"
    >
      <div class="mx-auto max-w-3xl">
        <div class="flex items-center justify-between mb-2">
          <h2 class="font-display text-heading font-semibold">Time &amp; tokens</h2>
          <button
            class="rounded-8 p-2 text-content-secondary hover:bg-surface-inset"
            type="button"
            aria-label="Close time and tokens"
            title="Close time and tokens"
            onclick={() => (showUsage = false)}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
        <RunUsage {ticket} {details} {library} {now} />
      </div>
    </div>
  {/if}
  <div
    class="compact hidden items-center border-b border-border-subtle pe-3"
    class:concealed={usage}
    class:bg-surface-window={!docked}
  >
    {#if docked}
      <Segmented label="Team view" options={tabs} bind:value={view} />
      {#if reconnecting}
        <span role="status" class="text-caption text-content-secondary ms-auto">Reconnecting…</span>
      {:else if !follow && details && view === 'Chat'}
        <button
          class="ms-auto inline-flex items-center gap-1.5 p-2 rounded-8 text-small text-content-link hover:bg-surface-card-hover"
          type="button"
          aria-label="Jump to latest"
          title="Jump to latest"
          onclick={() => (follow = true)}
        >
          <span class="latest-label">Jump to latest</span>
          <Icon name="arrow-right" size={14} class="rotate-90" />
        </button>
      {:else if needs?.step}
        <button
          class="ms-auto inline-flex items-center gap-1.5 p-1.5 rounded-8 text-caption text-status-caution-label hover:bg-status-caution-surface"
          type="button"
          title={needs.name + ' · ' + needs.status}
          aria-label={'Needs input · ' + needs.name}
          onclick={() => jump('task-' + needs!.step!.taskId)}
        >
          <Icon name="alert" size={15} /><span class="latest-label">Needs input</span>
        </button>
      {:else if view === 'Chat' && stages.length}
        <div
          role="group"
          aria-label="Filter team updates"
          bind:clientWidth={memberWidth}
          class="flex flex-1 items-center justify-end min-w-0 gap-1"
        >
          {#each stages.slice(0, visibleMembers) as row (row.id)}
            {@const name = row.name + ' · ' + row.title + ' · ' + row.status}
            {@const faceClass =
              'pressable relative grid place-items-center shrink-0 p-0.5 rounded-full border border-transparent hover:border-border-control aria-pressed:border-accent'}
            {#snippet avatar()}
              {#if row.spec}<WorkerIdentity spec={row.spec} size={22} iconOnly />{:else}<AgentFace
                  agent={row.agent}
                  size={22}
                />{/if}
              {#if row.live || row.needs || row.done}<span
                  class="absolute end-0.5 bottom-0.5 size-2 rounded-full ring-1 ring-surface-page {row.needs
                    ? 'bg-status-caution'
                    : row.live
                      ? 'bg-accent'
                      : 'bg-status-success'}"
                ></span>{/if}
            {/snippet}
            {#if row.href}
              <a
                data-member-chat
                href={row.href}
                aria-label={'Open chat · ' + name}
                title={'Open chat · ' + name}
                class={faceClass}
                class:border-accent={member?.id === row.id}
              >
                {@render avatar()}
              </a>
            {:else}
              <button
                type="button"
                aria-label={name}
                title={name}
                aria-pressed={member?.id === row.id}
                class={faceClass}
                onclick={() => filterBy(row)}
              >
                {@render avatar()}
              </button>
            {/if}
          {/each}
          {#if memberLinks || stages.length > visibleMembers}
            <ToolbarMenu
              label={stages.length > visibleMembers ? 'More workers' : 'Filter team updates'}
              bind:open={moreMembers}
              width="w-72"
              class="size-7 shrink-0 rounded-full bg-surface-inset text-caption text-content-secondary"
            >
              {#snippet trigger()}{#if stages.length > visibleMembers}+{stages.length -
                    visibleMembers}{:else}<Icon name="filter" size={15} />{/if}{/snippet}
              <div class="px-2 py-1.5 text-caption font-medium text-content-secondary">
                Filter team updates
              </div>
              {#each stages as row (row.id)}
                <button
                  type="button"
                  aria-pressed={member?.id === row.id}
                  class="w-full flex items-center gap-2 px-2 py-1.5 rounded-8 text-start hover:bg-surface-inset aria-pressed:bg-accent-surface"
                  onclick={() => filterBy(row)}
                >
                  {#if row.spec}<WorkerIdentity
                      spec={row.spec}
                      size={24}
                      iconOnly
                    />{:else}<AgentFace agent={row.agent} size={24} />{/if}
                  <span class="min-w-0 flex-1">
                    <span class="block truncate font-medium">{row.name} · {row.title}</span>
                    <span class="text-caption {row.tone}">{row.number} · {row.status}</span>
                  </span>
                  {#if member?.id === row.id}<Icon name="check" size={14} />{/if}
                </button>
              {/each}
            </ToolbarMenu>
          {/if}
        </div>
      {:else}
        <span
          class="flex items-center ms-auto gap-1 text-caption text-content-secondary min-w-0"
          title={headline}
        >
          {#if active || running || coordinating || parentBusy}<ActivitySpinner />{/if}
          <span class="truncate">{running ? running + ' working' : headline}</span>
        </span>
      {/if}
    {:else}
      <button
        class="flex flex-1 min-w-0 items-center gap-3 bg-surface-window text-body py-3 px-5"
        type="button"
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
      >
        <span class="flex -space-x-2">
          {#if !hidden && (handoff || coordinating)}{@render avatar(28)}{/if}
          {#each stages.slice(0, 3) as stage}{#if stage.spec}<WorkerIdentity
                spec={stage.spec}
                size={28}
                iconOnly
              />{:else}<AgentFace agent={stage.agent} size={28} />{/if}{/each}
        </span>
        <span class="truncate font-semibold">
          {#if !handoff && !coordinating}{current.name}{#if library?.removed?.some((a) => a.id === current.id)}
              <span class="text-small font-normal text-content-secondary">Removed</span>{/if} ·
          {/if}{headline}
        </span>
        <span class="ms-auto shrink-0 text-content-secondary text-small">
          {#if handoff}{progressLabel}{:else if details?.stages[0]?.dependsOn}Step {stages[
              ticket.idx
            ]?.number} of {pathLayers(stages).length}{:else}Step {ticket.idx + 1} of {ticket.chain
              .length}{/if}
        </span>
        <Icon name="chevron-down" size={15} class={expanded ? 'rotate-180' : ''} />
      </button>
    {/if}
    {#if !hidden && !finished}<RunAlerts {ticket} />{/if}
    <WaitInfo {ticket} onSwitch={(e) => open(ticket, e)} />
  </div>
  <div
    class="body flex-1 grid min-h-0 min-w-0"
    class:mapping
    class:progress
    class:concealed={usage}
  >
    {#if mapping}
      <TeamMap
        rows={stages}
        {docked}
        {progressLabel}
        {coordinator}
        bind:selected={mapStep}
        bind:collapsed
        current={ticket.idx}
        run={ticket}
        updates={entries}
        onUsage={() => (showUsage = true)}
        onUpdates={(row) => {
          filter = row.id;
          follow = true;
          view = 'Chat';
        }}
        onChat={(id) => {
          mapVisible = false;
          view = 'Chat';
          if (id) void jump(id);
        }}
      />
    {/if}
    {#if diffing}
      <div
        role="region"
        aria-label="Team diff"
        class="min-h-0 min-w-0 overflow-hidden text-small flex flex-col"
      >
        {#if hidden}
          <p role="status" class="text-content-secondary">Couldn’t load this team’s changes.</p>
        {:else if !problem && !reconnecting}
          {#if !details || stalePair}
            <p role="status" class="text-content-secondary">Loading changes…</p>
          {:else}
            {#key ticket.task + ':' + ticket.version}
              <TeamDiff task={ticket.task} {details} docked />
            {/key}
          {/if}
        {/if}
      </div>
    {/if}
    <section class="min-h-0 min-w-0 flex flex-col" class:concealed={diffing} aria-label="Team chat">
      {#if docked && view === 'Map' && details}
        <p class="p-3 text-small text-content-secondary">
          The map will appear when this team has steps.
        </p>
      {:else if member}
        <div
          class="flex items-center gap-2 px-3 py-1 text-small text-content-link bg-surface-inset"
        >
          {#if member.href}<a class="truncate hover:underline" data-member-chat href={member.href}>
              Open {member.name}’s chat
            </a>{:else}<span class="truncate text-content-secondary">{member.name}</span>{/if}
          <button
            type="button"
            class="shrink-0 ms-auto hover:underline"
            onclick={() => inspect(member!.id)}
          >
            View task
          </button>
          <button
            type="button"
            class="p-1 rounded-8 text-content-secondary hover:bg-surface-card-hover"
            aria-label="All workers"
            title="All workers"
            onclick={() => (filter = '')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      {/if}
      <div class="feed-title inset flex items-center gap-3 pt-5 pb-3">
        <h2 class="font-display text-heading font-semibold">Team chat</h2>
        {#if details}
          {#if reconnecting}
            <span role="status" class="text-small text-content-secondary">Reconnecting…</span>
          {:else if running}<span class="text-small text-content-secondary">
              {running} working
            </span>{/if}
          {#if recovery && !follow}
            <button
              type="button"
              class="ms-auto text-small text-content-link hover:underline"
              onclick={() => jump('recovery')}
            >
              View paused steps
            </button>
          {:else if needs?.step}
            <button
              type="button"
              class="ms-auto inline-flex items-center gap-1.5 px-2 py-1 rounded-8 bg-status-caution-surface text-status-caution-label text-small font-medium"
              onclick={() => jump('task-' + needs!.step!.taskId)}
            >
              <Icon name="pause" size={14} />{needs.number} · {needs.status}
            </button>
          {/if}
        {/if}
      </div>
      <div
        class="feed inset min-h-0 flex-1 overflow-auto wrap-anywhere pb-5 pt-2"
        bind:this={feed}
        bind:clientHeight={feedHeight}
        onscroll={() => {
          // Resizing the dock can scroll the feed before the new height reaches us.
          if (feed && feedHeight === feed.clientHeight)
            follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
        }}
      >
        {#if ticket.alert}<p class="text-small text-status-caution-label mb-3">
            This task reached your token alert.
          </p>{/if}
        {#if hidden}
          <p>Open the private chats to see these updates.</p>
        {:else if !details}
          {#if !problem}<p class="text-content-secondary" role="status">
              Loading team updates…
            </p>{/if}
        {:else}
          {#if ticket.runstate === 'waiting_gate'}
            {#each details.stages.filter((s) => s.item && s.dependsOn?.includes(details?.stages[ticket.idx]?.id ?? '')) as assignment}
              <div class="mt-2 rounded-10 border border-border-subtle p-3 text-small">
                <strong>
                  {byId.get(assignment.id)?.number}. {assignment.name}
                </strong>
                <p class="copyable whitespace-pre-wrap">{assignment.item?.brief}</p>
              </div>
            {/each}
          {/if}
          {#each visiblePosts as entry (entry.id)}
            {#if entry.kind === 'post'}
              {@const mine = entry.post.role === 'you'}
              <article
                class="post flex items-start gap-3 py-3 ps-2 rounded-10"
                class:justify-end={mine}
                data-post={entry.id}
              >
                {#if !mine}{@render avatar(36, entry.post.profileReply)}{/if}
                <div class="min-w-0 {mine ? 'max-w-[90%]' : 'flex-1'}">
                  <div class="flex items-baseline gap-2" class:justify-end={mine}>
                    <h3 class="font-semibold text-body">
                      {mine ? 'You' : entry.post.profileReply ? 'Uuli' : who}
                    </h3>
                    {#if !mine}<span class="text-caption text-content-secondary">
                        Coordinator
                      </span>{/if}
                    {@render stamp(entry.at)}
                  </div>
                  <div
                    class="mt-1 text-reading leading-relaxed copyable wrap-anywhere {mine
                      ? 'bg-accent-surface rounded-14 px-3.5 py-2.5'
                      : ''}"
                  >
                    {@render words(entry.id, entry.post.text)}
                  </div>
                  {#if mine && entry.post.delivery}
                    {@const delivery = entry.post.delivery}
                    <div
                      role="status"
                      class="mt-1.5 flex items-center justify-end gap-1.5 text-caption {delivery ===
                      'unknown'
                        ? 'text-status-caution-label'
                        : 'text-content-secondary'}"
                    >
                      {#if delivery === 'queued'}<Icon name="clock" size={13} />Queued for {who}
                      {:else if delivery === 'sending'}<ActivitySpinner />Sending to {who}…
                      {:else if delivery === 'unknown'}<Icon name="alert" size={13} />Delivery
                        unconfirmed. Check the parent chat.
                      {:else if delivery === 'sent'}<Icon name="check" size={14} />Sent to {who} mid-turn
                      {:else}<ActivitySpinner />{who} is responding…
                      {/if}
                    </div>
                  {/if}
                  {#if entry.post.failed}
                    <p class="mt-1 text-small text-status-caution-label">
                      Couldn’t complete this request.
                      <a class="text-content-link hover:underline" href={chat(ticket.parent)}>
                        Open parent chat
                      </a>
                    </p>
                  {/if}
                </div>
              </article>
            {:else if entry.kind === 'change'}
              <div
                data-post={entry.id}
                class="flex items-start gap-3 my-4 px-2 py-2 text-small text-content-secondary rounded-10 bg-surface-inset"
              >
                <Icon name="flow" class="shrink-0 text-accent-label mt-0.5" size={16} />
                <div class="min-w-0 flex-1">
                  <p>
                    <strong>{entry.change.who}</strong> updated the plan · {entry.change.summary}
                  </p>
                  {#if entry.change.reason}<p class="mt-1">{entry.change.reason}</p>{/if}
                </div>
                {@render stamp(entry.at)}
              </div>
            {:else if entry.kind === 'action'}
              {@const worker = entry.step}
              {@const row = worker && byId.get(worker.stage)}
              {@const name = worker
                ? worker.spec
                  ? AI_NAME[worker.spec.provider]
                  : workerFace(agents, worker.agent, worker.specialist).name
                : who}
              <div
                class="post flex items-center gap-2 ps-2 py-1 text-caption text-content-secondary"
                data-post={entry.id}
              >
                <span class="w-9 flex justify-center"><Icon name="activity" size={14} /></span>
                <span class="font-medium">{name}{row ? ' (' + row.number + ')' : ''}</span>
                <span>
                  {entry.text}{worker && worker.attempt > 1 ? ' · Pass ' + worker.attempt : ''}
                </span>
                {@render stamp(entry.at)}
              </div>
            {:else}
              {@const step = entry.kind === 'note' ? undefined : entry.step}
              {@const row = byId.get(entry.kind === 'note' ? entry.from : entry.step.stage)}
              {@const to = entry.kind === 'note' && entry.to ? byId.get(entry.to) : undefined}
              {@const agent =
                row?.stage.standIn ??
                (step
                  ? workerFace(agents, step.agent, step.specialist)
                  : (row?.agent ?? workerFace(agents)))}
              {@const spec = row?.stage.standIn ? undefined : step ? step.spec : row?.spec}
              {@const peer = step && peers.find((t) => t.task === step.taskId)}
              {@const live =
                stream && stream === step?.child && step.taskId === task
                  ? chats.progress[stream]
                  : undefined}
              <!-- Only published updates and receipts belong in the message body. -->
              {@const liveStep = live?.steps.at(-1)}
              {@const status =
                step?.child && pending.has(step.child)
                  ? 'waiting_user'
                  : (peer?.status ?? step?.status)}
              {@const brief = row?.stage.item?.brief || row?.stage.goal || peer?.goal}
              {@const text = entry.kind === 'step' ? step?.summary : entry.text}
              {@const blocked =
                status === 'waiting_user' || status === 'needs_user' || status === 'interrupted'}
              {@const busyNow = status === 'running' || status === 'aligning'}
              {@const unavailable =
                !finished &&
                status === 'failed' &&
                step?.errorCode === 'provider_unavailable' &&
                row?.step?.taskId === step.taskId}
              {@const href = step ? attemptLink(step, steps) : row?.href}
              {@const name = spec ? AI_NAME[spec.provider] : agent.name}
              {@const activityText =
                liveStep && liveStep.end === undefined ? liveStep.text : statusLabel(status ?? '')}
              {#snippet tools()}
                {#if step}
                  <div
                    class="flex items-center flex-wrap gap-x-4 gap-y-1 text-small text-content-secondary"
                  >
                    {#if busyNow && text}
                      <span
                        role="status"
                        class="inline-flex min-w-0 gap-1.5 items-center text-content-secondary wrap-anywhere"
                      >
                        <Icon name="activity" size={15} class="text-accent-label shrink-0" /><span
                          class="sr-only"
                        >
                          Live activity
                        </span>{activityText}
                      </span>
                    {:else if !busyNow && (!text || (status && status !== 'completed'))}
                      <span
                        class="inline-flex gap-1.5 items-center {blocked
                          ? 'text-status-caution-label'
                          : status === 'failed'
                            ? 'text-status-danger-label'
                            : ''}"
                      >
                        <Icon
                          name={blocked
                            ? 'pause'
                            : status === 'failed'
                              ? 'alert'
                              : status === 'completed'
                                ? 'check'
                                : 'clock'}
                          size={14}
                        />{status === 'failed' ? 'Step failed' : statusLabel(status ?? '')}
                      </span>
                    {/if}
                    {#if brief}
                      <button
                        class="inline-flex items-center gap-1.5 hover:text-content-link"
                        type="button"
                        aria-expanded={shown.includes(entry.id)}
                        onclick={() => toggle(entry.id)}
                      >
                        <Icon name="file" size={14} />Brief<Icon
                          name="chevron-down"
                          size={12}
                          class={shown.includes(entry.id) ? 'rotate-180' : ''}
                        />
                      </button>
                    {/if}
                    {#if step.child}
                      <a
                        class="inline-flex items-center gap-1.5 hover:text-content-link"
                        class:text-content-link={blocked}
                        data-member-chat
                        href={attemptLink(step, steps)}
                      >
                        <Icon name={step.files ? 'code' : 'chat'} size={14} />
                        {pending.has(step.child)
                          ? 'Review in chat'
                          : step.files
                            ? fileCount(step.files)
                            : 'Open chat'}
                        <Icon name="arrow-right" size={13} />
                      </a>
                    {/if}
                    {#if step.checks?.length}<WorkflowChecks
                        checks={step.checks}
                        agent={agent.name}
                      />{/if}
                  </div>
                  {#if unavailable && row}
                    <div
                      role="group"
                      aria-label={'Retry step ' + row.number}
                      class="basis-full flex items-center flex-wrap gap-2 mt-3"
                    >
                      <a
                        class="inline-flex items-center justify-center gap-1.5 rounded-10 px-3 h-8 text-small font-medium {LOOK.secondary}"
                        href="/settings#primary"
                      >
                        <Icon name="settings" size={15} /> Check sign-in
                      </a>
                      {#if ticket.runstate === 'running'}
                        <Button
                          size="sm"
                          variant="quiet"
                          disabled={draft.sending}
                          onclick={() =>
                            draftRetry(
                              'Please retry step ' +
                                row.number +
                                ' with another connected AI profile. Keep the same assignment and permissions.'
                            )}
                        >
                          <Icon name="chat" size={15} />Draft a retry with another AI
                        </Button>
                      {/if}
                    </div>
                  {/if}
                  {#if shown.includes(entry.id) && brief}
                    <div
                      class="basis-full border-s-2 border-accent-line ps-3 mt-2 text-small text-content-secondary"
                    >
                      <p class="copyable whitespace-pre-wrap">{brief}</p>
                      {#if step.child}<a
                          class="inline-block mt-2 text-content-link hover:underline"
                          data-member-chat
                          href={attemptLink(step, steps)}
                        >
                          Inspect handoff in chat
                        </a>{/if}
                    </div>
                  {/if}
                {/if}
              {/snippet}
              {#if !text}
                {@const identity = name + (row ? ' (' + row.number + ')' : '')}
                <div
                  class="post flex flex-wrap items-center gap-x-3 gap-y-1.5 my-2 px-3 py-2 rounded-10 bg-surface-inset text-small text-content-secondary"
                  tabindex="-1"
                  data-post={entry.id}
                  role="group"
                  aria-label={'Worker activity · ' + identity}
                >
                  {#if busyNow}
                    <span
                      class="inline-flex items-center gap-1.5 text-caption font-medium text-accent-label"
                    >
                      <Icon name="activity" size={16} />Live
                    </span>
                  {/if}
                  <div class="min-w-0 flex-1 basis-48 wrap-anywhere">
                    {#if href}
                      <a
                        class="font-medium hover:text-content-link hover:underline"
                        {href}
                        title={row?.title}
                      >
                        {identity}
                      </a>
                    {:else}
                      <span class="font-medium">{identity}</span>
                    {/if}
                    {#if step && library?.removed?.some((a) => a.id === step.agent)}
                      <span class="text-caption text-content-muted">Removed</span>
                    {/if}
                    {#if step && step.attempt > 1}
                      · Pass {step.attempt}{/if}
                    <span aria-hidden="true"> · </span>
                    {#if busyNow}<span class="copyable" role="status">
                        {activityText}
                      </span>{:else}{row?.title ?? step?.stage}{/if}
                  </div>
                  {@render tools()}
                </div>
              {:else}
                <article
                  class="post grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3 py-3 px-2 -mx-2 rounded-10"
                  tabindex="-1"
                  data-post={entry.id}
                >
                  {#snippet face()}
                    {#if spec}<WorkerIdentity
                        {spec}
                        size={postAvatarSize}
                        iconOnly
                      />{:else}<AgentFace {agent} size={postAvatarSize} />{/if}
                  {/snippet}
                  {#if href}
                    <a
                      class="grid place-items-center rounded-full hover:ring-2 hover:ring-accent-line"
                      style:inline-size={postAvatarSize + 'px'}
                      style:block-size={postAvatarSize + 'px'}
                      data-member-chat
                      {href}
                      aria-label={'Open chat with ' + name + (row ? ' · ' + row.number : '')}
                      title={'Open chat · ' + name + (row ? ' (' + row.number + ')' : '')}
                    >
                      {@render face()}
                    </a>
                  {:else}
                    {@render face()}
                  {/if}
                  <div class="min-w-0">
                    <div class="flex items-baseline gap-x-2 gap-y-0.5 flex-wrap">
                      <h3 class="font-semibold text-body">
                        {#if href}
                          <a
                            data-member-chat
                            {href}
                            class="hover:text-content-link hover:underline"
                            title={'Open chat · ' + (row?.title ?? name)}
                          >
                            {name}
                          </a>
                        {:else}{name}{/if}
                      </h3>
                      {#if step && library?.removed?.some((a) => a.id === step.agent)}
                        <span class="text-caption text-content-muted">Removed</span>
                      {/if}
                      {#if row}
                        <span class="text-caption text-content-secondary">
                          {row.number} · {row.title}{step && step.attempt > 1
                            ? ' · Pass ' + step.attempt
                            : ''}
                        </span>
                      {/if}
                      {#if to}<span
                          class="inline-flex items-center gap-1.5 text-caption text-content-secondary"
                        >
                          <Icon name="arrow-right" size={13} />{to.number} · {to.title}
                        </span>{/if}
                      {@render stamp(entry.at)}
                    </div>
                    <div class="mt-1 text-reading leading-relaxed copyable wrap-anywhere">
                      {@render words(entry.id, text, to)}
                    </div>
                    {#if entry.kind === 'step'}
                      <div class="mt-1.5">
                        {@render tools()}
                      </div>
                    {/if}
                  </div>
                </article>
              {/if}
            {/if}
          {:else}
            {#if !recovery && !liveRows.length}<p
                role="status"
                class="text-small text-content-secondary"
              >
                {member
                  ? 'No updates for this step yet.'
                  : finished
                    ? 'No updates for this run.'
                    : 'Waiting for the first update…'}
              </p>{/if}
          {/each}
          {#if liveRows.length > 2}
            <button
              type="button"
              class="flex w-full gap-2 items-center rounded-10 py-2.5 px-3 my-2 bg-surface-inset hover:bg-surface-card-hover text-small text-content-secondary"
              aria-expanded={showLive}
              onclick={() => (showLive = !showLive)}
            >
              <ActivitySpinner />
              <span class="font-medium text-content-primary">{liveRows.length} steps running</span>
              <span class="ms-auto text-accent-label">
                {showLive ? 'Hide' : 'Show'} live activity
              </span>
              <Icon name="chevron-down" class={showLive ? 'rotate-180' : ''} size={14} />
            </button>
          {/if}
          {#if (coordinating || handoff || reviewing || liveParent) && !details.renewal}
            <div
              role="status"
              class="flex items-center gap-2.5 flex-wrap py-2.5 px-3 my-2 rounded-10 text-small bg-surface-inset text-content-secondary"
            >
              {@render avatar(26)}
              <span class="font-semibold text-content-primary">{who}</span>
              {#if coordinating || parentBusy}<ActivitySpinner />{:else}<Icon
                  name="clock"
                  size={15}
                />{/if}
              <span class="flex-1 min-w-28">{activityLine}</span>
              {#if liveParent}
                <span class="text-caption tabular-nums" aria-live="off" title="Time on this action">
                  {formatDuration(Math.max(0, now - liveParent.at))}
                </span>
              {/if}
              {#if !docked}<a
                  class="inline-flex items-center gap-1 text-content-link hover:underline"
                  href={chat(ticket.parent)}
                >
                  {reviewing ? 'Review' : 'Parent chat'}
                  <Icon name="arrow-right" size={14} />
                </a>
              {/if}
            </div>
          {/if}
          {#if ticket.managed && !details.renewal && !finished}
            {#key details.version}<ReturnReview id={ticket.id} {details} />{/key}
          {/if}
          {#if details.renewal && !finished}
            <section
              aria-label="Team access expired"
              class="decision rounded-14 border border-accent-line bg-surface-card p-4 mt-4 flex items-center flex-wrap gap-4 shadow-1"
            >
              <div class="flex items-center gap-3 flex-1 min-w-48">
                <span
                  class="grid size-8 shrink-0 place-items-center rounded-10 bg-accent-surface text-accent-label"
                >
                  <Icon name="key" size={16} />
                </span>
                <div>
                  <h3 class="font-display text-body font-semibold">Team access expired</h3>
                  <p class="text-small text-content-secondary">
                    {#if ticket.runstate === 'running'}The team can’t take new assignments. Review
                      access once so {who} can continue coordinating. Finished steps stay intact.{:else}Your
                      settings are saved. Renew access once for the whole team.{/if}
                  </p>
                </div>
              </div>
              <Button disabled={busy} onclick={(e) => open(ticket, e)}>
                Review team access <Icon name="chevron-right" size={15} />
              </Button>
            </section>
          {:else if recovery && details.integration}
            {@const blocked = !!recovery.problem || !details.integration.files.length}
            <section
              aria-label="Shared starting copy"
              data-post="recovery"
              tabindex="-1"
              class="decision rounded-14 border border-accent-line bg-surface-card p-4 mt-4 grid gap-3 shadow-1"
            >
              <div class="flex items-center gap-2.5">
                <span
                  class="grid size-8 shrink-0 place-items-center rounded-10 bg-status-caution-surface text-status-caution-label"
                >
                  <Icon name="pause" size={16} />
                </span>
                <h3 class="font-display text-heading font-semibold">
                  {recovery.count}
                  {recovery.count === 1 ? 'step' : 'steps'} paused before starting
                </h3>
              </div>
              <p class="text-body text-content-secondary">
                {#if blocked}
                  Uuli couldn’t verify the files from <strong class="text-content-primary">
                    {recovery.source}
                  </strong>.
                  {recovery.problem ||
                    'Uuli couldn’t verify the starting copy. Check the worker chat before continuing.'}
                {:else}
                  {@const count = details.integration.files.length}
                  {count}
                  {count === 1 ? 'file' : 'files'} from
                  <strong class="text-content-primary">{recovery.source}</strong>
                  changed. Review {count === 1 ? 'it' : 'them'} once to resume {recovery.count === 1
                    ? 'this step'
                    : 'all ' + recovery.count + ' steps'} from the same version.
                {/if}
              </p>
              <div class="flex items-center gap-3 flex-wrap">
                {#if blocked}
                  <a
                    class="text-content-link text-small hover:underline"
                    href={chat(recovery.sourceChat ?? ticket.child)}
                  >
                    Open chat
                  </a>
                {:else}
                  <Button disabled={busy} onclick={(e) => open(ticket, e)}>
                    Review starting files <Icon name="chevron-right" size={15} />
                  </Button>
                {/if}
              </div>
            </section>
          {:else if label && !finished}
            <section
              class="decision rounded-14 border border-accent-line p-5 mt-6 grid gap-4 shadow-1"
            >
              <div class="flex flex-wrap gap-2 justify-between items-center">
                <h3 class="font-display text-heading font-semibold">
                  {guidance
                    ? rework
                      ? 'Review blockers'
                      : 'Needs your input'
                    : finalGate
                      ? 'Review ' + ticket.title
                      : label}
                </h3>
                <span class="text-small text-accent-label bg-accent-surface rounded-8 px-2 py-1">
                  Your turn
                </span>
              </div>
              {#if guidance && drawerVersion !== ticket.version}
                {#key ticket.version}
                  <RunGuidance {ticket} {details} inline />
                {/key}
              {/if}
              {#if finalGate && !rework}<p class="text-content-secondary">
                  Check the results before finishing. Finishing won’t publish or merge anything.
                </p>{/if}
              {#if details.previews?.length || details.receipt?.changedFiles?.length}
                <div class="flex gap-2 flex-wrap">
                  {#each details.previews ?? [] as preview}
                    <a
                      class="inline-flex items-center gap-1.5 px-3 h-8.5 text-body rounded-10 {LOOK.secondary}"
                      href={preview.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Icon name="play" size={15} />Open preview{details.previews.length > 1
                        ? ' · ' + preview.name
                        : ''}
                    </a>
                  {/each}
                  {#if details.receipt?.changedFiles?.length}
                    <Button
                      variant="secondary"
                      onclick={(e) => {
                        if (docked) view = 'Diff';
                        else open(ticket, e, 'diff');
                      }}
                    >
                      <Icon name="code" size={15} />{fileCount(details.receipt.changedFiles.length)}
                    </Button>
                  {/if}
                </div>
              {/if}
              <div class="flex items-center flex-wrap gap-2 border-t border-border-subtle pt-4">
                {#if inChat}
                  <a class="text-content-link" href={chat(ticket.child)}>Review in chat</a>
                {:else}
                  {#if !rework && ticket.built && ['waiting_gate', 'needs_user'].includes(ticket.runstate)}
                    <button
                      type="button"
                      class="text-content-link font-medium hover:underline"
                      onclick={(e) => open(ticket, e, 'changes')}
                    >
                      Request changes
                    </button>
                  {/if}
                  {#if drawerVersion !== ticket.version}<Advance {ticket} disabled={busy} />{/if}
                  <Button
                    variant={guidance ? 'secondary' : 'primary'}
                    class="ms-auto"
                    onclick={(e) => open(ticket, e)}
                  >
                    {guidance ? 'View details' : finalGate ? 'Review and finish' : label}<Icon
                      name="chevron-right"
                      size={16}
                    />
                  </Button>
                {/if}
              </div>
            </section>
          {:else if finished}
            <div class="mt-6 flex justify-end">
              <Button variant="secondary" onclick={(e) => open(ticket, e)}>{label}</Button>
            </div>
          {/if}
        {/if}
      </div>
      {#if !follow && details && (!docked || mapping)}
        <div class="flex justify-center py-1">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-card text-small text-content-link border border-accent-line shadow-1"
            onclick={() => (follow = true)}
          >
            Jump to latest<Icon name="arrow-right" size={14} class="rotate-90" />
          </button>
        </div>
      {/if}
      {#if feed && !hidden && details && !diffing}
        <TextActions
          root={feed}
          quote={(words) => {
            draft.text = addQuote(draft.text, words);
            draft.failure = '';
            void focusDraft();
          }}
          explain={postMessage}
          disabled={!canSend}
          sending={draft.sending}
        />
      {/if}
      {#if !hidden && (details || draft.text)}
        <div class="inset reply pt-3 pb-5">
          <form
            class="rounded-14 border border-border-control p-3 shadow-1 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-surface"
            onsubmit={(e) => {
              e.preventDefault();
              composer?.focus();
              void postMessage();
            }}
          >
            <textarea
              bind:this={composer}
              rows={docked ? 1 : 2}
              class="block w-full text-reading resize-none bg-transparent focus:outline-none max-h-40 [field-sizing:content] min-h-12"
              placeholder="Message the team…"
              aria-label="Message the team"
              readonly={draft.sending}
              value={draft.text}
              oninput={(e) => {
                draft.text = e.currentTarget.value;
                draft.failure = '';
              }}
              onkeydown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  if (!e.repeat) void postMessage();
                }
              }}></textarea>
            <div class="reply-actions flex items-center justify-between gap-3 mt-1">
              <div
                role="status"
                class="flex items-center min-w-0 gap-2 text-caption text-content-secondary"
              >
                {#if reviewing}
                  <a
                    class="inline-flex items-center gap-1.5 text-content-link hover:underline"
                    href={chat(ticket.parent)}
                  >
                    Review in parent chat <Icon name="arrow-right" size={14} />
                  </a>
                {:else}
                  {@render avatar(20)}
                  {who} coordinates with the team
                {/if}
              </div>
              <Button
                type="submit"
                variant={!docked && label && !finished ? 'secondary' : 'primary'}
                class={docked ? 'size-9! px-0! disabled:scale-90 disabled:opacity-30!' : ''}
                aria-label={docked ? 'Send to team' : undefined}
                disabled={!ready}
                busy={draft.sending}
                title="Send with Enter. Shift + Enter adds a line."
              >
                {#if docked}
                  {#if !draft.sending}<Icon name="chat-plus" size={20} stroke={2} />{/if}
                {:else}
                  Send <Icon name="send" size={15} />
                {/if}
              </Button>
            </div>
            {#if draft.text.length > maxText}
              <p role="alert" class="mt-2 text-small text-status-caution-label">
                Shorten your message to 16,000 characters.
              </p>
            {:else if draft.failure}
              <p role="alert" class="mt-2 text-small text-status-caution-label">{draft.failure}</p>
            {/if}
          </form>
        </div>
      {/if}
    </section>
    <aside
      bind:this={rail}
      class:expanded={docked ? progress : expanded}
      class="overflow-auto bg-surface-window border-s border-border-subtle min-w-0 px-4 pb-6"
    >
      <div class="sticky top-0 z-10 bg-surface-window py-4">
        <div class="flex items-baseline gap-3 justify-between">
          <h2 class="font-display text-heading font-semibold">Team progress</h2>
          {#if stages.length}<span class="text-caption tabular-nums text-content-secondary">
              {progressLabel}
            </span>{/if}
        </div>
        {@render segments()}
        {#if details}<div class="lead mt-3">{@render coordinator()}</div>{/if}
      </div>
      {#if details}
        <PlanHistory {ticket} {details} />
        <TeamGraph rows={stages} folder={details.folder} {jump} {docked} bind:selected />
        {#if finalGate || (!finished && stages.at(-1)?.stage.gate === 'pause')}
          <div
            class="flex items-center gap-3 p-2 rounded-10 {finalGate ? 'bg-accent-surface' : ''}"
          >
            <span
              class="inline-grid rounded-full border border-dashed border-border-control size-8 place-items-center bg-surface-sunken"
            >
              <Icon name="people" size={16} />
            </span>
            <div>
              <p class="text-small font-semibold">Your review</p>
              <p class="text-caption text-content-secondary">
                {finalGate ? 'Ready for you' : 'After the last step'}
              </p>
            </div>
          </div>
        {/if}
      {/if}
      {#if !docked || !details}
        <div class="mt-5 pt-4 border-t border-border-subtle grid text-content-secondary text-body">
          {#if !details}<a class="option" href={chat(ticket.parent)}>
              <Icon name="chat" size={16} />Parent chat<Icon
                name="chevron-right"
                size={14}
                class="ms-auto"
              />
            </a>{/if}
          {#if !docked && ticket.branch}
            <details class="group">
              <summary class="option cursor-pointer list-none">
                <Icon name="branch" size={16} />Workspace<Icon
                  name="chevron-right"
                  size={14}
                  class="ms-auto group-open:rotate-90"
                />
              </summary>
              <p class="text-small copyable wrap-anywhere p-2">{ticket.branch}</p>
            </details>
          {/if}
          {#if details}
            <button
              type="button"
              class="option text-start"
              onclick={(e) => open(ticket, e, 'usage')}
              title={exactTokens(tokens)}
            >
              <Icon name="usage" size={16} /><span>
                Time &amp; tokens<span class="block mt-0.5 text-caption tabular-nums">
                  {duration} · {formatCompactTokens(tokens)} tokens
                </span>
              </span><Icon name="chevron-right" size={14} class="ms-auto" />
            </button>
            <button type="button" class="option mt-1" onclick={(e) => open(ticket, e, 'save')}>
              <Icon name="flow" size={16} />Save as workflow<Icon
                name="chevron-right"
                size={14}
                class="ms-auto"
              />
            </button>
          {/if}
        </div>
      {/if}
    </aside>
  </div>
</div>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .coordinator-active:not(:hover, :focus-visible) {
      animation: coordinator-pulse calc(var(--motion-ambient) * 2) ease-in-out infinite alternate;
    }
  }
  @keyframes coordinator-pulse {
    to {
      background-color: color-mix(in srgb, var(--color-accent-surface) 94%, var(--color-accent));
    }
  }
  summary::-webkit-details-marker {
    display: none;
  }
  .run {
    container-type: inline-size;
  }
  .run.docked {
    container-type: size;
  }
  .body {
    grid-template-columns: minmax(0, 1fr) clamp(20rem, 27cqi, 23rem);
    grid-template-rows: minmax(0, 1fr);
  }
  .inset {
    padding-inline: clamp(1.5rem, 4cqi, 2.5rem);
  }
  .decision {
    margin-inline-start: 2.875rem;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.625rem;
    border-radius: 0.5rem;
  }
  .option:hover {
    background: var(--color-surface-card-hover);
    color: var(--color-content-primary);
  }
  .post:focus {
    background: var(--color-accent-surface);
    outline: none;
  }
  .feed {
    scroll-padding-block: 1rem;
    scrollbar-gutter: stable;
  }
  .feed > :global(*) {
    max-inline-size: 54rem;
    margin-inline: auto;
  }
  .feed-title,
  .inset:has(textarea) {
    inline-size: 100%;
    max-inline-size: calc(54rem + clamp(3rem, 8cqi, 5rem));
    margin-inline: auto;
  }
  .body.mapping {
    grid-template-columns: minmax(0, 1fr) clamp(23rem, 36cqi, 34rem);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .mapping > aside,
  .run:not(.docked) .compact:has(+ .mapping) {
    display: none;
  }
  .mapping > section {
    grid-area: 2/2;
  }
  .mapping .inset {
    padding-inline: 1.125rem;
  }
  .mapping .decision {
    margin-inline-start: 0;
  }
  .mapping .feed-title {
    flex-wrap: wrap;
  }
  .segments {
    margin-block-start: 0.625rem;
  }
  .docked .compact {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    padding-inline: 0.75rem;
    padding-block-end: 0.5rem;
  }
  .docked .usage {
    white-space: nowrap;
    flex-shrink: 0;
  }
  .docked .body:not(.mapping) {
    grid-template-columns: minmax(0, 1fr);
  }
  .docked .body:not(.progress) > aside,
  .docked .body:is(.progress, .mapping) > section,
  .docked .concealed,
  .docked .feed-title {
    display: none;
  }
  .docked .progress aside {
    inline-size: 100%;
    min-block-size: 0;
    overscroll-behavior: contain;
    border-inline-start: 0;
    background: var(--color-surface-page);
    padding-inline: 0.75rem;
  }
  .docked .progress aside > div:first-child {
    background: var(--color-surface-page);
    position: static;
    padding-block: 0.875rem;
  }
  .docked .progress .segments {
    gap: 0.25rem;
  }
  .docked .inset {
    padding-inline: 0.875rem;
  }
  .docked .feed {
    padding-block: 0.375rem;
    scrollbar-gutter: auto;
    overscroll-behavior: contain;
  }
  .docked .reply {
    padding-block: 0.625rem 0.875rem;
  }
  .docked form {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 0.5rem;
    padding-inline: 0.875rem 0.625rem;
    padding-block: 0.625rem;
    background: var(--color-surface-sunken);
  }
  .docked textarea {
    min-block-size: 1.5rem;
    max-block-size: min(6rem, 28cqb);
  }
  .docked .reply-actions {
    margin-block-start: 0;
    display: contents;
  }
  .docked .reply-actions [role='status']:not(:has(a)) {
    display: none;
  }
  .docked .reply-actions [role='status']:has(a),
  .docked form [role='alert'] {
    grid-column: 1 / -1;
    grid-row: 2;
  }
  .docked form [role='alert'] {
    grid-row: 3;
  }
  .docked .body.mapping {
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  }
  @container (max-width: 28rem) {
    .docked .usage {
      order: 1;
      flex-basis: 100%;
      justify-content: center;
    }
  }
  @container (max-width: 27rem) {
    .docked .compact :global([role='radiogroup'] button) {
      padding-inline: 0.5rem;
    }
  }
  @container (max-width:24rem) {
    .units,
    .latest-label {
      display: none;
    }
    .docked .compact {
      padding-inline: 0.375rem;
      gap: 0.125rem;
    }
  }
  @container (max-width:49rem) {
    .body.mapping {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr) auto;
    }
    .mapping > section {
      display: none;
    }
    .status {
      display: none;
    }
    .body {
      grid-template-columns: minmax(0, 1fr);
    }
    .compact {
      display: flex;
    }
    aside {
      display: none;
    }
    aside.expanded {
      display: block;
      grid-area: 1/1;
      z-index: 1;
      border-inline-start: 0;
    }
    section[aria-label] {
      grid-area: 1/1;
    }
    .feed-title,
    .body:has(aside.expanded) > section {
      display: none;
    }
    .feed {
      padding-block-start: 1.5rem;
    }
    .decision {
      margin-inline-start: 0;
    }
    .inset {
      padding-inline: 1.25rem;
    }
  }
  @container (max-height: 28rem) {
    .docked .compact {
      padding-block-end: 0.25rem;
    }
    .docked .reply {
      padding-block: 0.375rem;
    }
    .docked form {
      padding-block: 0.375rem;
    }
  }
</style>
