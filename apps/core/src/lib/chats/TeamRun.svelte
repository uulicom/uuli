<script module lang="ts">
  type Draft = {
    text: string;
    sending: boolean;
    failure: string;
    attempt?: { text: string; nonce: string };
    accepted?: string;
  };
  // Keep a single round trip in this window. Never put a draft in the URL or storage.
  let visit:
    | {
        run: string;
        scroll: number;
        anchor?: string;
        offset: number;
        rail: number;
        shown: string[];
        more: string[];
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
  import { renderMarkdown } from '#lib/ui/markdown.ts';
  import TeamGraph from './TeamGraph.svelte';
  import TeamMap from './TeamMap.svelte';
  import MarkCircle from '#lib/brand/MarkCircle.svelte';
  import { teamRows, teamFeed, splitUpdate, teamMentions, type TeamRow } from './team-feed.ts';
  import PlanHistory from './PlanHistory.svelte';
  import { stepNumber, pathLayers } from './workflow-paths.ts';
  import RunAlerts from './RunAlerts.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import WorkflowChecks from './WorkflowChecks.svelte';
  import { clock, dateWords } from '@uuli/contract';
  import { tick, untrack } from 'svelte';
  import { beforeNavigate } from '$app/navigation';
  import { get, send, Refused } from '#lib/api.ts';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { formatCompactTokens, formatDuration, exactTokens } from '#lib/ui/format.ts';
  import { attemptLink } from './sidebar-runs.ts';
  import RunMode from './RunMode.svelte';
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
    ticket,
    peers,
    pending,
    activity,
    busy,
    stop,
    open,
    library,
    now
  }: {
    ticket: Ticket;
    peers: Ticket[];
    pending: ReadonlySet<string>;
    activity: string;
    busy: boolean;
    stop: (ticket: Ticket) => void;
    open: Review;
    library?: TeamLibrary;
    now: number;
  } = $props();
  const previous = untrack(() =>
    visit?.run === ticket.id && !peers.some((peer) => peer.private) ? visit : undefined
  );
  visit = undefined;
  const draft = $state<Draft>(previous?.draft ?? { text: '', sending: false, failure: '' });
  let composer = $state<HTMLTextAreaElement>();
  let data = $state<Details>();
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
  const headline = $derived(
    inChat ? 'Needs your input' : ticket.waitReason ? 'Waiting' : ticketLabel(ticket)
  );
  // Refresh on team changes. Clock ticks and token counts do not affect the feed.
  const revision = $derived(
    JSON.stringify([
      ticket.version,
      ticket.pathStates,
      ticket.teamMessages,
      ticket.task,
      peers.map((t) => [t.task, t.child, t.status, t.private])
    ])
  );
  const task = $derived(ticket.task);
  const hidden = $derived(peers.some((t) => t.private));
  const details = $derived(!hidden && data?.version === ticket.version ? data : undefined);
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
          steps.filter((s) => !paused.has(s.taskId))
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
  const done = $derived(stages.filter((r) => r.done).length);
  const running = $derived(stages.filter((r) => r.live).length);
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
  let more = $state<string[]>(previous?.more ?? []);
  let selected = $state(previous?.selected ?? '');
  let mapVisible = $state(previous?.mapVisible ?? false);
  let mapStep = $state(previous?.mapStep ?? '');
  let collapsed = $state(previous?.collapsed ?? false);
  const mapping = $derived(mapVisible && !hidden && !problem && stages.length > 0);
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
    problem = false;
    if (hidden) {
      data = undefined;
      return;
    }
    let stale = false;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    get<Details>('/api/agents?details=' + encodeURIComponent(task))
      .then((v) => {
        if (!stale) {
          data = v;
          problem = v.version !== ticket.version;
          // An interrupted turn can leave the queue without posting another line.
          if (v.coordinating) refresh = setTimeout(() => retry++, 3000);
        }
      })
      .catch(() => {
        if (!stale) {
          data = undefined;
          problem = true;
        }
      });
    return () => {
      stale = true;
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
    if (!feed || !details || !steps.some((s) => s.child && chat(s.child) === to?.url.pathname))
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
      more: [...more],
      selected,
      mapVisible,
      mapStep,
      collapsed,
      draft
    };
  });
  async function jump(id: string) {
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
    void entries.length;
    void entries.at(-1)?.id;
    void status;
    if (feed && follow)
      void tick().then(() => {
        if (feed && follow) feed.scrollTop = feed.scrollHeight;
      });
  });
  const maxText = 16_000;
  const ready = $derived(
    !!details && !problem && !draft.sending && draft.text.length <= maxText && !!draft.text.trim()
  );
  async function postMessage() {
    if (!ready) return;
    const text = draft.text.trim();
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
      draft.attempt = undefined;
      draft.text = '';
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
    {@attach (node) => renderWords(node, expandedNote ? text : split.preview, to)}
  ></div>
  {#if split.more}
    <button
      type="button"
      class="block mt-1 text-small text-content-link hover:underline"
      aria-expanded={expandedNote}
      onclick={() => (more = expandedNote ? more.filter((key) => key !== id) : [...more, id])}
    >
      {expandedNote ? 'Show less' : 'Read more'}
    </button>
  {/if}
{/snippet}

<div class="run min-h-full h-full min-w-0 flex flex-col">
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
      {#if stages.length}
        <button
          type="button"
          aria-pressed={mapping}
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
      <span
        class="status inline-flex items-center gap-1 rounded-full text-caption font-medium px-2.5 py-1 {label &&
        !finished
          ? 'bg-status-caution-surface text-status-caution-label'
          : ticket.runstate === 'completed'
            ? 'bg-status-success-surface text-status-success-label'
            : 'bg-surface-inset text-content-secondary'}"
      >
        {#if active}<span
            class="rounded-full size-3 border-2 border-accent-line border-t-accent motion-safe:animate-spin"
          ></span>{/if}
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
    {#if !hidden && !finished}
      <RunAlerts {ticket} />
      <div class="shrink-0"><RunMode {ticket} /></div>
    {/if}
  </header>
  <div class="compact hidden items-center bg-surface-window border-b border-border-subtle pe-3">
    <button
      class="flex flex-1 min-w-0 items-center gap-3 bg-surface-window text-body py-3 px-5"
      type="button"
      aria-expanded={expanded}
      onclick={() => (expanded = !expanded)}
    >
      <span class="flex -space-x-2">
        {#each stages.slice(0, 3) as stage}{#if stage.spec}<WorkerIdentity
              spec={stage.spec}
              size={28}
              iconOnly
            />{:else}<AgentFace agent={stage.agent} size={28} />{/if}{/each}
      </span>
      <span class="truncate font-semibold">
        {current.name}{#if library?.removed?.some((a) => a.id === current.id)}
          <span class="text-small font-normal text-content-secondary">Removed</span>{/if} · {headline}
      </span>
      <span class="ms-auto shrink-0 text-content-secondary text-small">
        {#if details?.stages[0]?.dependsOn}Step {stepNumber(details.stages, ticket.idx)} of {pathLayers(
            details.stages
          ).length}{:else}Step {ticket.idx + 1} of {ticket.chain.length}{/if}
      </span>
      <Icon name="chevron-down" size={15} class={expanded ? 'rotate-180' : ''} />
    </button>
    {#if !hidden && !finished}<RunAlerts {ticket} />{/if}
    <WaitInfo {ticket} onSwitch={(e) => open(ticket, e)} />
  </div>
  <div class="body flex-1 grid min-h-0 min-w-0" class:mapping>
    {#if mapping}
      <TeamMap
        rows={stages}
        bind:selected={mapStep}
        bind:collapsed
        current={ticket.idx}
        onChat={(id) => {
          mapVisible = false;
          if (id) void jump(id);
        }}
      />
    {/if}
    <section class="min-h-0 min-w-0 flex flex-col" aria-label="Team chat">
      <div class="feed-title inset flex items-center gap-3 pt-5 pb-3">
        <h2 class="font-display text-heading font-semibold">Team chat</h2>
        {#if details}
          {#if running}<span class="text-small text-content-secondary">{running} working</span>{/if}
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
        onscroll={() => {
          if (feed) follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
        }}
      >
        {#if ticket.alert}<p class="text-small text-status-caution-label mb-3">
            This task reached your token alert.
          </p>{/if}
        {#if hidden}
          <p>Open the private chats to see these updates.</p>
        {:else if problem}
          <p role="alert">Couldn’t load this team’s updates.</p>
          <Button variant="secondary" onclick={() => retry++}>Try again</Button>
        {:else if !details}
          <p class="text-content-secondary" role="status">Loading team updates…</p>
        {:else}
          {#if ticket.runstate === 'waiting_gate'}
            {#each details.stages.filter((s) => s.item && s.dependsOn?.includes(details?.stages[ticket.idx]?.id ?? '')) as assignment}
              <div class="mt-2 rounded-10 border border-border-subtle p-3 text-small">
                <strong>
                  {stepNumber(details.stages, details.stages.indexOf(assignment))}. {assignment.name}
                </strong>
                <p class="copyable whitespace-pre-wrap">{assignment.item?.brief}</p>
              </div>
            {/each}
          {/if}
          {#each entries as entry (entry.id)}
            {#if entry.kind === 'post'}
              {@const mine = entry.post.role === 'you'}
              <article
                class="post flex items-start gap-3 py-3 ps-2 rounded-10"
                class:justify-end={mine}
                data-post={entry.id}
              >
                {#if !mine}<MarkCircle size={36} label="" />{/if}
                <div class="min-w-0 {mine ? 'max-w-[90%]' : 'flex-1'}">
                  <div class="flex items-baseline gap-2" class:justify-end={mine}>
                    <h3 class="font-semibold text-body">{mine ? 'You' : 'Uuli'}</h3>
                    {@render stamp(entry.at)}
                  </div>
                  <div
                    class="mt-1 text-reading leading-relaxed copyable wrap-anywhere {mine
                      ? 'bg-accent-surface rounded-14 px-3.5 py-2.5'
                      : ''}"
                  >
                    {@render words(entry.id, entry.post.text)}
                  </div>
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
            {:else}
              {@const step = entry.kind === 'step' ? entry.step : undefined}
              {@const row = byId.get(entry.kind === 'step' ? entry.step.stage : entry.from)}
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
              {@const text =
                entry.kind === 'note' ? entry.text : step?.summary || live?.updates?.at(-1)?.text}
              {@const blocked =
                status === 'waiting_user' || status === 'needs_user' || status === 'interrupted'}
              {@const busyNow = status === 'running' || status === 'aligning'}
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
                          name={blocked ? 'pause' : status === 'completed' ? 'check' : 'clock'}
                          size={14}
                        />{statusLabel(status ?? '')}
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
                  {#if shown.includes(entry.id) && brief}
                    <div
                      class="basis-full border-s-2 border-accent-line ps-3 mt-2 text-small text-content-secondary"
                    >
                      <p class="copyable whitespace-pre-wrap">{brief}</p>
                      {#if step.child}<a
                          class="inline-block mt-2 text-content-link hover:underline"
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
                    {#if spec}<WorkerIdentity {spec} size={36} iconOnly />{:else}<AgentFace
                        {agent}
                        size={36}
                      />{/if}
                  {/snippet}
                  {#if href}
                    <a
                      class="rounded-full hover:ring-2 hover:ring-accent-line"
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
                    {#if step}
                      <div class="mt-1.5">
                        {@render tools()}
                      </div>
                    {/if}
                  </div>
                </article>
              {/if}
            {/if}
          {:else}
            {#if !recovery}<p role="status" class="text-small text-content-secondary">
                {finished ? 'No updates for this run.' : 'Waiting for the first update…'}
              </p>{/if}
          {/each}
          {#if recovery && details.integration}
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
                <details class="text-small">
                  <summary class="text-content-secondary cursor-pointer hover:text-content-primary">
                    Stop run
                  </summary>
                  <Button
                    class="mt-2"
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onclick={() => stop(ticket)}
                  >
                    Confirm stop
                  </Button>
                </details>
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
              {#if guidance}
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
                    <Button variant="secondary" onclick={(e) => open(ticket, e, 'diff')}>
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
                  <Advance {ticket} disabled={busy} />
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
      {#if !follow && details}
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
      {#if !hidden && (details || draft.text)}
        <div class="inset pt-3 pb-5">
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
              rows="2"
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
            <div class="flex items-center justify-between gap-3 mt-1">
              <div
                role="status"
                class="flex items-center min-w-0 gap-2 text-caption text-content-secondary"
              >
                {#if details?.coordinating && pending.has(ticket.parent)}
                  <a
                    class="inline-flex items-center gap-1.5 text-content-link hover:underline"
                    href={chat(ticket.parent)}
                  >
                    Review in parent chat <Icon name="arrow-right" size={14} />
                  </a>
                {:else if details?.coordinating}
                  <span
                    class="rounded-full size-3 shrink-0 border-2 border-accent-line border-t-accent motion-safe:animate-spin"
                  ></span>
                  Uuli is coordinating…
                {:else}
                  <MarkCircle size={20} label="" />
                  Uuli coordinates with the team
                {/if}
              </div>
              <Button
                type="submit"
                variant={label && !finished ? 'secondary' : 'primary'}
                disabled={!ready}
                busy={draft.sending}
                title="Send with Enter. Shift + Enter adds a line."
              >
                Send <Icon name="send" size={15} />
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
      class:expanded
      class="overflow-auto bg-surface-window border-s border-border-subtle min-w-0 px-4 pb-6"
    >
      <div class="sticky top-0 z-10 bg-surface-window py-4">
        <div class="flex items-baseline gap-3 justify-between">
          <h2 class="font-display text-heading font-semibold">Team progress</h2>
          {#if stages.length}<span class="text-caption tabular-nums text-content-secondary">
              {done} of {stages.length} complete
            </span>{/if}
        </div>
        <div class="mt-2.5 flex gap-0.5" aria-hidden="true">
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
        </div>
      </div>
      {#if details}
        <PlanHistory {ticket} {details} />
        <TeamGraph rows={stages} folder={details.folder} {jump} bind:selected />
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
      <div class="mt-5 pt-4 border-t border-border-subtle grid text-content-secondary text-body">
        <a class="option" href={chat(ticket.parent)}>
          <Icon name="chat" size={16} />Parent chat<Icon
            name="chevron-right"
            size={14}
            class="ms-auto"
          />
        </a>
        {#if ticket.branch}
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
        {#if ticket.managed && !finished}
          <details class="group mt-5">
            <summary class="option cursor-pointer list-none">
              <Icon name="stop" size={16} />Stop task<Icon
                name="chevron-right"
                size={14}
                class="ms-auto group-open:rotate-90"
              />
            </summary>
            <Button variant="danger" disabled={busy} onclick={() => stop(ticket)}>
              Stop this task
            </Button>
          </details>
        {/if}
      </div>
    </aside>
  </div>
</div>

<style>
  summary::-webkit-details-marker {
    display: none;
  }
  .run {
    container-type: inline-size;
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
  .compact:has(+ .mapping) {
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
</style>
