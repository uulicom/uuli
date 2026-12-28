<script lang="ts">
  import { AI_NAME } from './progress.ts';
  import WorkflowPaths from './WorkflowPaths.svelte';
  import { pathLabel, stepNumber, pathLayers } from './workflow-paths.ts';
  import RunAlerts from './RunAlerts.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import WorkflowChecks from './WorkflowChecks.svelte';
  import { clock, dateWords } from '@uuli/contract';
  import { tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { get } from '#lib/api.ts';
  import { offerChatDraft } from '#lib/unfinished.svelte.ts';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { formatCompactTokens, formatDuration, exactTokens } from '#lib/ui/format.ts';
  import { attemptLink } from './sidebar-runs.ts';
  import RunMode from './RunMode.svelte';
  import RunGuidance from './RunGuidance.svelte';
  import WaitInfo from './WaitInfo.svelte';
  import Advance from './Advance.svelte';
  import AgentFace from './AgentFace.svelte';
  import { roleLabel, type TeamLibrary } from './team.ts';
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
  const current = $derived(workerFace(agents, ticket.agent, ticket.specialist));
  const headline = $derived(
    inChat ? 'Needs your input' : ticket.waitReason ? 'Waiting' : ticketLabel(ticket)
  );
  // Fetch receipts on a transition, not on every clock tick or token update.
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
  const steps = $derived(
    details?.steps.flatMap((s) => (s.task ? [{ ...s, taskId: s.task }] : [])) ?? []
  );
  const messages = $derived(details?.events.filter((e) => e.kind === 'team_message') ?? []);
  function sender(id?: string) {
    const stages = details?.stages ?? [];
    const i = stages.findIndex((s) => s.id === id);
    return i < 0
      ? 'Worker'
      : stepNumber(stages, i) + ' · ' + (stages[i].item?.title || stages[i].name);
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
    problem = false;
    if (hidden) {
      data = undefined;
      return;
    }
    let stale = false;
    get<Details>('/api/agents?details=' + encodeURIComponent(task))
      .then((v) => {
        if (!stale) {
          data = v;
          problem = v.version !== ticket.version;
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
    };
  });
  const stages = $derived(
    details?.stages.map((stage, index) => {
      const history = steps.filter((s) => s.stage === stage.id);
      const latest = history.at(-1);
      const id = latest?.agent ?? stage.agentId ?? stage.agentIds?.[0];
      const spec = latest ? latest.spec : stage.spec;
      const agent = workerFace(agents, id, spec ? AI_NAME[spec.provider] : latest?.specialist);
      const count = latest
        ? history.filter((s) => s.attempt === latest.attempt).length
        : (stage.agentIds?.length ?? 1);
      if (stage.dependsOn) {
        const focus = index === ticket.idx && !finished;
        return {
          stage,
          agent,
          spec,
          latest,
          count,
          done: latest?.status === 'completed' && !(focus && ticket.runstate === 'waiting_gate'),
          focus,
          skipped: !latest && finished
        };
      }
      const skipped = !latest && (index < ticket.idx || finished);
      const done =
        !skipped &&
        (index < ticket.idx ||
          ticket.runstate === 'completed' ||
          (index === ticket.idx && finalGate));
      const focus = index === ticket.idx && !done;
      return { stage, agent, spec, latest, count, done, focus, skipped };
    }) ?? []
  );
  function chat(id: string) {
    return '/chats/' + encodeURIComponent(id);
  }
  function fileCount(n: number) {
    return n + ' changed ' + (n === 1 ? 'file' : 'files');
  }
  let feed = $state<HTMLElement>();
  let follow = $state(true);
  $effect(() => {
    void steps.length;
    void status;
    if (feed && follow)
      void tick().then(() => {
        if (feed && follow) feed.scrollTop = feed.scrollHeight;
      });
  });
  // Keep a partially typed note addressed to the original worker across handoffs.
  let note = $state('');
  let recipient = $state<{ id: string; name: string }>();
  let conflict = $state(false);
  const target = $derived(
    recipient ??
      (active ? { id: active, name: current.name } : { id: ticket.parent, name: 'the team' })
  );
  function draft() {
    if (note.trim() && !offerChatDraft(target.id, note.trim())) {
      conflict = true;
      return;
    }
    void goto(chat(target.id));
  }
</script>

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
  <div class="body flex-1 grid min-h-0 min-w-0">
    <section class="min-h-0 min-w-0 flex flex-col" aria-label="Team chat">
      <div class="feed-title inset flex items-center gap-3 justify-between pt-6 pb-3">
        <h2 class="font-display text-heading font-semibold">Team chat</h2>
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
          {#if details.stages[0]?.dependsOn}
            <WorkflowPaths stages={details.stages} {agents} progress={steps} />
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
          {/if}
          {#if messages.length}
            <details class="my-4 rounded-12 border border-border-subtle bg-surface-card px-4 py-3">
              <summary class="cursor-pointer text-small font-semibold">
                Agent messages · {messages.length}
              </summary>
              <ol class="max-h-72 overflow-auto divide-y divide-border-subtle">
                {#each messages.toReversed() as { payload }, index (messages.length - index)}
                  <li class="py-3">
                    <div class="text-caption text-accent-label font-semibold">
                      {sender(payload.from)} → {sender(payload.to)}
                    </div>
                    <p class="copyable mt-1 text-small whitespace-pre-wrap">{payload.text}</p>
                  </li>
                {/each}
              </ol>
            </details>
          {/if}
          {#each steps as step, i (step.taskId)}
            {@const prior = steps[i - 1]}
            {@const agent = workerFace(agents, step.agent, step.specialist)}
            {@const stage = details.stages.find((s) => s.id === step.stage)}
            {@const peer = peers.find((t) => t.task === step.taskId)}
            {@const time = step.finished || step.started}
            {@const live =
              stream && stream === step.child && step.taskId === task
                ? chats.progress[stream]
                : undefined}
            {@const update = live?.updates?.at(-1)?.text || live?.steps.at(-1)?.text}
            {#if stage?.dependsOn}
              <p class="mt-4 mb-2 text-small text-accent-label">
                {stepNumber(details.stages, details.stages.indexOf(stage))}. {stage.name} · {pathLabel(
                  details.stages,
                  stage
                )}
              </p>
            {:else if prior && prior.stage !== step.stage}
              <p class="flex items-center gap-3 text-caption text-content-secondary my-5">
                <span class="grow border-t border-border-subtle"></span>
                <span
                  class="inline-flex items-center gap-2 rounded-full bg-surface-inset px-3 py-1.5"
                >
                  <Icon name="arrow-right" size={16} />
                  {workerFace(agents, prior.agent, prior.specialist).name}
                  {prior.status === 'completed' ? 'handed off to' : 'followed by'}
                  {agent.name}
                </span>
                <span class="grow border-t border-border-subtle"></span>
              </p>
            {:else if prior}<div class="h-5"></div>{/if}
            <article class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5">
              {#if step?.spec}<WorkerIdentity
                  spec={step.spec}
                  size={36}
                  iconOnly
                />{:else}<AgentFace {agent} size={36} />{/if}
              <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap pt-1">
                  <h3 class="text-reading font-semibold">
                    {#if step.spec}<WorkerIdentity
                        spec={step.spec}
                        textOnly
                      />{:else}{agent.name}{/if}
                  </h3>
                  {#if library?.removed?.some((a) => a.id === step.agent)}<span
                      class="text-small text-content-secondary"
                    >
                      Removed
                    </span>{/if}
                  <span class="text-small text-content-secondary truncate">
                    {'role' in agent ? roleLabel(agent) : stage?.name}{step.attempt > 1
                      ? ' · Pass ' + step.attempt
                      : ''}
                  </span>
                  {#if time}<time
                      class="ms-auto text-small text-content-secondary"
                      datetime={time}
                      title={dateWords(new Date(time)) + ' at ' + clock(new Date(time))}
                    >
                      {clock(new Date(time))}
                    </time>{/if}
                </div>
                <p
                  class="mt-2 text-reading leading-relaxed copyable whitespace-pre-wrap wrap-anywhere"
                >
                  {step.summary ||
                    update ||
                    (peer?.status === 'running' && peer.goal
                      ? peer.goal
                      : statusLabel(peer?.status ?? step.status ?? ''))}
                </p>
                {#if step.checks?.length}
                  <div
                    class="mt-3 rounded-10 border border-border-subtle bg-surface-card px-3 py-2"
                  >
                    <WorkflowChecks checks={step.checks} agent={agent.name} />
                  </div>
                {/if}
                {#if step.child}
                  <a
                    class="mt-2 rounded-10 flex flex-wrap items-center gap-2.5 border border-border-subtle bg-surface-card hover:border-accent-line hover:bg-surface-card-hover text-body px-3 py-2.5"
                    href={attemptLink(step, steps)}
                  >
                    <Icon
                      name={step.files ? 'code' : step.checks?.length ? 'list' : 'chat'}
                      class="text-accent-label"
                      size={16}
                    />
                    <span class="font-medium">
                      {step.files ? fileCount(step.files) : (stage?.name ?? step.stage)}
                    </span>
                    <span class="ms-auto text-content-secondary text-small shrink-0">
                      {peer && pending.has(step.child) ? 'Review in chat' : 'Open chat'}
                    </span>
                    <Icon name="chevron-right" size={14} />
                  </a>
                {/if}
              </div>
            </article>
          {/each}
          {#if label && !finished}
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
      {#if (details && !finished) || note}
        <div class="inset py-5">
          <div
            class="rounded-14 border border-border-control p-3 shadow-1 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-surface"
          >
            <textarea
              rows="2"
              class="block w-full text-reading resize-none bg-transparent focus:outline-none"
              placeholder={'Message ' + target.name + '…'}
              aria-label={'Message ' + target.name}
              value={note}
              oninput={(e) => {
                note = e.currentTarget.value;
                recipient = note ? target : undefined;
                conflict = false;
              }}></textarea>
            <div class="flex items-center justify-between gap-2 mt-1">
              <a
                class="text-small text-content-secondary hover:underline truncate"
                href={chat(target.id)}
              >
                {target.name === 'the team' ? 'Parent chat' : target.name + '’s chat'}
              </a>
              <Button size="sm" variant="secondary" onclick={draft}>
                Continue in chat <Icon name="arrow-right" size={15} />
              </Button>
            </div>
            {#if conflict}<p role="alert" class="text-small mt-1">
                Your chat draft is unchanged. Copy this note before opening the chat.
              </p>{/if}
          </div>
        </div>
      {/if}
    </section>
    <aside
      class:expanded
      class="overflow-auto bg-surface-window border-s border-border-subtle min-w-0 px-5 py-6"
    >
      <h2 class="font-display text-heading font-semibold mb-4">Team progress</h2>
      <ol class="grid gap-3" class:paths={ticket.paths}>
        {#each stages as s (s.stage.id)}
          {@const style =
            'flex items-center gap-3 p-3 text-body rounded-12 border ' +
            (s.focus ? 'border-accent-line bg-surface-page shadow-1' : 'border-transparent')}
          <li class="relative">
            {#snippet row()}
              <span class="relative flex">
                {#if s.spec}<WorkerIdentity spec={s.spec} size={38} iconOnly />{:else}<AgentFace
                    agent={s.agent}
                    size={38}
                  />{/if}
                {#if s.done}<span
                    class="absolute end-0 bottom-0 rounded-full bg-status-success text-surface-page p-0.5"
                  >
                    <Icon name="check" size={12} stroke={2.5} />
                  </span>{/if}
              </span>
              <span class="grid min-w-0 gap-0.5">
                <span class="font-semibold truncate">
                  {s.agent.name}{s.count > 1 ? ' +' + (s.count - 1) : ''} · {s.stage.name}
                </span>
                <span class="text-content-secondary text-small truncate">
                  {s.focus
                    ? headline
                    : s.done
                      ? s.latest?.files
                        ? fileCount(s.latest.files)
                        : 'Complete'
                      : s.skipped
                        ? 'Skipped'
                        : s.latest?.status
                          ? statusLabel(s.latest.status)
                          : 'Upcoming'}
                </span>
              </span>
            {/snippet}
            {#if s.latest?.child}
              <a
                class="{style} hover:bg-surface-card-hover"
                aria-current={s.focus ? 'step' : undefined}
                href={attemptLink(s.latest, steps)}
              >
                {@render row()}<Icon
                  name="chevron-right"
                  size={14}
                  class="ms-auto text-content-secondary"
                />
              </a>
            {:else}
              <div class={style}>{@render row()}</div>
            {/if}
          </li>
        {/each}
        {#if finalGate || (!finished && stages.at(-1)?.stage.gate === 'pause')}
          <li
            class="flex items-center gap-3 p-3 rounded-12 border {finalGate
              ? 'border-accent-line bg-surface-page shadow-1'
              : 'border-transparent'}"
          >
            <span
              class="inline-grid rounded-full border border-dashed border-border-control size-9.5 place-items-center bg-surface-sunken"
            >
              <Icon name="people" />
            </span>
            <div>
              <p class="font-semibold">Your review</p>
              <p class="text-small text-content-secondary">
                {finalGate ? 'Ready for you' : 'After the last step'}
              </p>
            </div>
          </li>
        {/if}
      </ol>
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
    grid-template-columns: minmax(0, 1fr) 19rem;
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
  ol:not(.paths) li:not(:last-child)::after {
    content: '';
    position: absolute;
    inset-inline-start: 2rem;
    inset-block-start: 100%;
    block-size: 0.75rem;
    border-inline-start: 1px solid var(--color-border-control);
  }
  @container (max-width:49rem) {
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
