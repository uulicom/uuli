<script lang="ts">
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { HandoffFinding, HandoffReceipt } from '@uuli/contract';
  import { pullLabels, type PullStatus } from './pull-status.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import PermitCard from '#lib/permits/PermitCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import ActionCard from './ActionCard.svelte';
  import { get, send } from '#lib/api.ts';
  import Segmented from '#lib/ui/Segmented.svelte';

  let { folder = '', parent = '' }: { folder?: string; parent?: string } = $props();
  type Ticket = {
    source?: string;
    reset?: number;
    built: boolean;
    task: string;
    version: number;
    stage: string;
    chain: string[];
    idx: number;
    managed: boolean;
    runstate: string;
    goal: string;
    summary?: string;
    alert: boolean;
    private: boolean;
    id: string;
    title: string;
    child: string;
    parent: string;
    cli: string;
    agent?: string;
    specialist?: string;
    model?: string;
    effort?: string;
    status: string;
    tokens: string;
    started: string;
    finished?: string;
    branch?: string;
  };
  let tickets = $state<Ticket[]>([]);
  let fault = $state(false);
  let now = $state(Date.now());
  let view = $state('Board');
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
    if (!selected || !details?.pull || busy || mergeAttempt) return;
    busy = true;
    mergeAttempt = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'merge',
        version: selected.version,
        task: selected.task,
        pull: details.pull
      });
      issue = 'Approval recorded. Check the PR status in the worker chat.';
    } catch {
      issue = 'Merge unconfirmed. Check the PR before taking another action.';
    } finally {
      busy = false;
    }
  }
  let saveName = $state('');
  let saved = $state(false);
  async function promote() {
    if (!details || busy) return;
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
  let split = $state(false);
  let buildText = $state('');
  const briefs = $derived(
    buildText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const invalidSplit = $derived(
    split &&
      (briefs.length < 2 ||
        briefs.length > 16 ||
        briefs.some((s) => s.length > 500) ||
        new Set(briefs).size !== briefs.length)
  );
  let switchProfile = $state('');
  type Details = {
    profiles: { id: string; label: string }[];
    pull?: PullStatus;
    stages: import('@uuli/contract').StageDefinition[];
    folder?: string;
    version: number;
    receipt?: HandoffReceipt;
    steps: {
      stage: string;
      agent: string;
      attempt: number;
      tokens: number;
      ms: number;
      checks?: HandoffReceipt['checks'];
      findings?: HandoffFinding[];
    }[];
    events: {
      kind: string;
      payload: {
        quote?: string;
        criteriaMet?: string[];
        builds?: string[];
        agreed?: HandoffFinding[];
        single?: HandoffFinding[];
        suggestions?: HandoffFinding[];
      };
    }[];
  };
  let details = $state<Details>();
  let patch = $state('');
  let request = 0;
  async function open(t: Ticket) {
    const token = ++request;
    switchProfile = '';
    refining = false;
    guidance = '';
    mergeAttempt = false;
    saved = false;
    saveName = '';
    selected = t;
    split = false;
    buildText = '';
    content = '';
    issue = '';
    patch = '';
    details = undefined;
    dialog?.showModal();
    try {
      const data = await get<Details>('/api/agents?details=' + encodeURIComponent(t.task));
      if (token !== request) return;
      if (data.version !== t.version) throw Error();
      details = data;
      buildText =
        data.events
          .filter((e) => e.kind === 'proposal')
          .at(-1)
          ?.payload.builds?.join('\n') ?? '';
      if (t.runstate === 'waiting_alignment') content = data.receipt?.summary ?? '';
    } catch {
      if (token === request) issue = 'Review this run in its chat.';
    }
  }
  async function diff(path: string) {
    if (!selected) return;
    const token = ++request;
    patch = '';
    try {
      const data = await get<{ patch: string }>(
        '/api/agents?details=' +
          encodeURIComponent(selected.task) +
          '&path=' +
          encodeURIComponent(path)
      );
      if (token === request) patch = data.patch;
    } catch {
      if (token === request) patch = 'No tracked diff available. Check the worker chat.';
    }
  }
  async function decide(decision: string) {
    if (!selected || busy) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'decide',
        id: selected.id,
        version: selected.version,
        decision,
        builds:
          decision === 'align' && split
            ? buildText
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
        content: decision === 'refine' ? content + '\n\nFeedback\n' + guidance : content,
        switchTo: switchProfile ? { profile: switchProfile, task: selected.task } : undefined
      });
      dialog?.close();
    } catch {
      issue = 'This run may have changed. Close and reopen it before continuing.';
    } finally {
      busy = false;
    }
  }
  const statusLabel = (s: string) =>
    (
      ({
        needs_user: 'Needs your input',
        waiting_gate: 'Ready for review',
        paused_quota: 'Waiting for quota',
        waiting_alignment: 'Ready to align',
        waiting_user: 'Needs your input'
      }) as Record<string, string>
    )[s] ?? s.replaceAll('_', ' ');
  const ticketState = (t: Ticket) =>
    (t.managed || t.runstate === 'waiting_gate') && t.runstate !== 'running'
      ? t.runstate
      : t.status;
  const ready = (t: Ticket) =>
    t.runstate === 'completed' || (t.runstate === 'waiting_gate' && t.idx === t.chain.length - 1);
  const column = (t: Ticket) => (ready(t) ? 'Ready' : t.stage);
  const columns = $derived([...new Set([...tickets.flatMap((t) => t.chain), 'Ready'])]);
  const lane = (t: Ticket) =>
    permits.asks.some((a) => tickets.some((peer) => peer.id === t.id && peer.child === a.chat))
      ? 'Needs me'
      : ready(t)
        ? 'Ready'
        : ['cancelled', 'failed'].includes(ticketState(t))
          ? 'Stopped'
          : ['running', 'queued', 'aligning'].includes(ticketState(t))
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
          (permits.asks.some((a) => a.chat === t.child) ||
            (prev.status === 'completed' && t.status !== 'completed')))
      )
        unique.set(t.id, t);
    }
    return [...unique.values()];
  });
  const waiting = $derived(runs.filter((t) => lane(t) === 'Needs me').length);
  const shown = $derived(runs.filter((t) => filter === 'All' || lane(t) === filter));
  $effect(() => {
    const path = '/api/agents?' + new URLSearchParams({ folder, ...(parent ? { parent } : {}) });
    let stale = false;
    let timer: ReturnType<typeof setTimeout>;
    tickets = [];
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
      if (!stale) timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });
</script>

{#snippet ticket(t: Ticket)}
  {@const seconds = Math.max(
    0,
    Math.floor(((t.finished ? Date.parse(t.finished) : now) - Date.parse(t.started)) / 1000)
  )}
  <article class="rounded-14 border border-border-control bg-surface-card p-4 grid gap-2">
    {#if t.source}<span class="text-caption text-content-secondary">{t.source}</span>{/if}
    <a class="font-semibold wrap-anywhere hover:underline" href={'/chats/' + t.child}>{t.title}</a>
    <p class="text-small text-content-secondary">
      {t.specialist ?? t.agent?.replace('builtin-', '') ?? 'Worker'} · {[t.cli, t.model, t.effort]
        .filter(Boolean)
        .join(' · ')} · {statusLabel(ticketState(t))}
      {#if t.branch}<span class="copyable wrap-anywhere"> · {t.branch}</span>{/if}
    </p>
    {#if t.status === 'paused_quota' && t.reset}<p>
        Resumes {new Date(t.reset).toLocaleString()}
      </p>{/if}
    {#each tickets.filter((other) => other.id === t.id && other.task !== t.task) as sibling (sibling.task)}
      <a class="text-small text-content-link" href={'/chats/' + sibling.child}>
        {sibling.private ? 'Private chat' : sibling.cli} · {statusLabel(sibling.status)}
      </a>
    {/each}
    {#if !t.private && t.runstate === 'running' && t.status === 'running'}<a
        class="text-content-link"
        href={'/chats/' + t.child}
      >
        Steer
      </a>{/if}
    {#if t.alert}<p class="text-status-caution-label">This run reached your token alert.</p>{/if}
    {#if view === 'Flow' || parent}
      <ol aria-label="Stage progress" class="flex flex-wrap gap-2 text-small">
        {#each t.chain as name, i}
          <li class:text-accent-label={i === t.idx} aria-current={i === t.idx ? 'step' : undefined}>
            {i < t.idx || t.runstate === 'completed' ? '✓' : i === t.idx ? '●' : '○'}
            {name}
          </li>
        {/each}
      </ol>
    {/if}
    {#each permits.asks.filter((a) => tickets.some((other) => other.id === t.id && a.chat === other.child && !other.private) && a.questions) as ask (ask.id)}
      <PermitCard {ask} />
    {/each}
    {#if !t.private && t.runstate !== 'running' && (t.finished || lane(t) === 'Needs me')}
      <Button
        variant={lane(t) === 'Needs me' ? 'primary' : 'secondary'}
        size="sm"
        onclick={() => open(t)}
      >
        {t.runstate === 'waiting_alignment'
          ? 'Review & align'
          : t.runstate === 'interrupted'
            ? 'Resume'
            : t.runstate === 'needs_user'
              ? 'Answer'
              : ready(t) && t.runstate === 'waiting_gate'
                ? 'Review & ship'
                : 'Review results'}
      </Button>
    {/if}
    {#if t.managed && !['completed', 'cancelled', 'failed'].includes(t.runstate)}
      <Button
        size="sm"
        variant="quiet"
        onclick={() => {
          selected = t;
          void decide('cancel');
        }}
      >
        Stop run
      </Button>
    {/if}
    <div class="flex flex-wrap justify-between gap-2 text-caption">
      <span class="tabular-nums">
        {Number(t.tokens).toLocaleString()} tokens · {Math.floor(seconds / 60)}m {seconds % 60}s
      </span>
      {#if t.runstate !== 'running' || t.status !== 'running'}<a
          class="text-content-link"
          href={'/chats/' + t.child}
        >
          Open worker
        </a>{/if}
      {#if !parent}<a class="text-content-link" href={'/chats/' + t.parent}>Parent chat</a>{/if}
    </div>
  </article>
{/snippet}

{#if fault}<p role="alert">
    Couldn’t refresh the pipeline. The last update may be out of date.
  </p>{/if}
{#if tickets.length}
  <section class="grid gap-3 py-3" aria-label="Mission Control">
    <p>
      {runs.length}
      {runs.length === 1 ? 'run' : 'runs'} · {waiting}
      {waiting === 1 ? 'needs' : 'need'} you · {runs.filter((t) => lane(t) === 'Running').length} running
      · {runs.filter((t) => lane(t) === 'Ready').length} ready
    </p>
    {#if !parent}
      <div class="flex flex-wrap justify-between gap-3">
        <Segmented
          label="Show runs"
          options={options(['Needs me', 'Running', 'Ready', 'All'])}
          bind:value={filter}
        />
        <Segmented label="Layout" options={options(['Board', 'Flow'])} bind:value={view} />
      </div>
    {/if}
    {#if parent || view === 'Flow'}
      {#each shown as t (t.task)}{@render ticket(t)}{/each}
    {:else}
      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {#each columns as track (track)}
          {@const group = shown.filter((t) => column(t) === track)}
          {#if filter === 'All' || group.length}
            <div class="grid content-start gap-3">
              <h2 class="font-display text-heading">
                {track} <span class="text-accent-label">{group.length}</span>
              </h2>
              {#each group as t (t.task)}{@render ticket(t)}{/each}
            </div>
          {/if}
        {/each}
      </div>
    {/if}
  </section>
{:else if !parent && !fault}
  <p class="py-4 text-content-secondary">
    Your first run will appear here when you approve a handoff in chat.
  </p>
{/if}

<dialog
  bind:this={dialog}
  class="m-auto max-h-[85vh] w-full max-w-[42rem] rounded-14 bg-surface-page text-content-primary p-4"
  aria-label="Review run"
>
  {#if selected}
    {@const s = selected.runstate}
    <ActionCard
      icon="layers"
      label={selected.stage}
      title={selected.title}
      meta={selected.goal}
      tone="review"
    >
      <ol aria-label="Stage progress" class="flex flex-wrap gap-2 text-small">
        {#each selected.chain as name, i}
          <li
            class:text-accent-label={i === selected.idx}
            aria-current={i === selected.idx ? 'step' : undefined}
          >
            {i < selected.idx || s === 'completed' ? '✓' : i === selected.idx ? '●' : '○'}
            {name}
          </li>
        {/each}
      </ol>
      {#if !details}
        <p role="status">{issue || 'Loading results…'}</p>
        <Button variant="quiet" onclick={() => dialog?.close()}>Close</Button>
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
              <textarea class="bg-surface-inset rounded-8 p-3" rows="3" bind:value={guidance}
              ></textarea>
            </label>
          {/if}
          <label class="grid gap-2">
            Edit spec
            <textarea class="bg-surface-inset rounded-8 p-3 copyable" rows="12" bind:value={content}
            ></textarea>
          </label>
          {#if !refining && details.stages[selected.idx]?.gate === 'auto' && details.stages[selected.idx + 1]?.role === 'build' && details.stages[selected.idx + 1]?.workspace.mode === 'new_worktree'}
            <label class="flex gap-2">
              <input type="checkbox" bind:checked={split} /> Split into independent builds {buildText
                ? '(suggested tasks available)'
                : ''}
            </label>
            {#if invalidSplit}<p role="alert">
                Enter 2 to 16 unique tasks, up to 500 characters each.
              </p>{/if}
            {#if split}
              <label class="grid gap-2">
                Review 2 to 16 tasks, one per line. Each gets a worktree, review and sign-off.
                <textarea class="bg-surface-inset rounded-8 p-3" rows="5" bind:value={buildText}
                ></textarea>
              </label>
            {/if}
          {/if}
        {:else}
          <p class="copyable whitespace-pre-wrap wrap-anywhere">{details.receipt?.summary ?? ''}</p>
          {#if s === 'needs_user'}
            <textarea
              class="bg-surface-inset w-full p-3 rounded-8"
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
          <details>
            <summary class="cursor-pointer">Request changes</summary>
            <textarea
              aria-label="Changes for Builder"
              bind:value={content}
              rows="3"
              class="bg-surface-inset rounded-8 w-full p-2"></textarea>
            <Button
              disabled={!content.trim() || busy}
              variant="secondary"
              onclick={() => decide('changes')}
            >
              Send to Builder
            </Button>
          </details>
        {/if}
        {#each details.events.filter((e) => e.kind === 'review') as entry}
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
        {#each details.receipt?.changedFiles ?? [] as file}
          <button
            type="button"
            class="block text-content-link wrap-anywhere"
            onclick={() => diff(file.path)}
          >
            {file.path}
            {file.added == null ? '' : '+' + file.added + ' −' + file.removed}
          </button>
        {/each}
        {#if patch}
          <pre
            class="max-h-64 overflow-auto bg-surface-inset text-caption p-2 copyable">{#each patch.split('\n') as line}<span
                class:text-status-success-label={line.startsWith('+')}
                class:text-status-danger-label={line.startsWith('-')}>{line + '\n'}</span
              >{/each}</pre>
        {/if}
        {#if s === 'paused_quota'}
          <label>
            Switch provider for this task
            <Dropdown
              bind:value={switchProfile}
              label="Switch profile"
              options={[
                { value: '', label: 'Wait for reset' },
                ...details.profiles.map((p) => ({
                  value: p.id,
                  label: p.label + ' · ' + p.id.slice(-6)
                }))
              ]}
            />
          </label>
          <p>Resuming sends this worker’s history to the selected profile.</p>
        {/if}
        {#if details.pull}
          {@const pull = details.pull}
          <p class="copyable wrap-anywhere">
            {pull.repo} #{pull.number} · {pullLabels[pull.state]} · {pull.sha.slice(0, 10)} → {pull.base}
          </p>
          {#if pull.state === 'green' && !pull.merge && s === 'waiting_gate' && selected.idx === selected.chain.length - 1}
            <Button {busy} disabled={mergeAttempt} onclick={merge}>Approve & Merge PR</Button>
          {/if}
        {/if}
        {#each details.receipt?.previewUrls ?? [] as preview}
          <a class="text-content-link" href={preview.url} target="_blank" rel="noreferrer">
            Open preview · {preview.name}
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
        <div class="mt-3 grid gap-1 text-small tabular-nums">
          {#each details.steps as step, i}
            <div>
              {step.stage} · {step.agent} · Pass {step.attempt} · {step.tokens.toLocaleString()} tokens
              · {Math.round(step.ms / 1000)}s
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
        <details class="mt-3">
          <summary class="cursor-pointer">Save as Workflow...</summary>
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
              class="bg-surface-inset rounded-8 p-2"
              aria-label="Workflow name"
              placeholder="Workflow name"
              bind:value={saveName}
            />
            <Button variant="secondary" disabled={!saveName.trim() || busy} onclick={promote}>
              Save workflow
            </Button>
          {/if}
        </details>
        {#if issue}<p role="alert">{issue}</p>{/if}
        <div class="mt-4 flex flex-wrap gap-2">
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
                disabled={!content.trim() || invalidSplit}
                onclick={() => decide('align')}
              >
                {split ? 'Approve ' + briefs.length + ' builds' : "We're aligned, let's go"}
              </Button>
              <Button variant="secondary" disabled={busy} onclick={() => (refining = true)}>
                Keep refining
              </Button>{/if}
          {:else if s === 'waiting_gate'}
            <Button
              variant={details.pull?.state === 'green' ? 'secondary' : 'primary'}
              {busy}
              onclick={() => decide('advance')}
            >
              {selected.idx === selected.chain.length - 1 ? 'Finish' : 'Continue'}
            </Button>
          {:else if ['interrupted', 'paused_quota', 'needs_user'].includes(s)}
            <Button {busy} onclick={() => decide('resume')}>Resume</Button>
          {/if}
          <Button variant="quiet" onclick={() => dialog?.close()}>Close</Button>
        </div>
      {/if}
    </ActionCard>
  {/if}
</dialog>
