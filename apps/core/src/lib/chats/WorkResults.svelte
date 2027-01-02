<script lang="ts">
  import { onMount } from 'svelte';
  import { send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { renderFilePreview } from '#lib/ui/markdown.ts';
  import type { WorkflowResult } from '#lib/server/workflows/results.ts';
  import { agentsLink } from './team.ts';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import type { Trail } from './progress.ts';
  import type { SidebarRun } from './sidebar-runs.ts';
  import ActionCard from './ActionCard.svelte';
  import WorkOutput from './WorkOutput.svelte';
  import WorkflowChecks from './WorkflowChecks.svelte';

  let {
    parent,
    line,
    folder,
    runs,
    live
  }: {
    parent: string;
    line: string;
    folder: string;
    runs: NonNullable<Trail['runs']>;
    live: SidebarRun[];
  } = $props();

  const tabs = getPreviewTabs();
  const path = $derived('/api/chats/' + encodeURIComponent(parent) + '/results');
  const runLink = (id: string) => agentsLink(folder, 'activity') + '&run=' + encodeURIComponent(id);
  const runName = (id: string) => runs.find((r) => r.id === id)?.title ?? 'Team result';
  const ids = $derived(new Set(runs.map((r) => r.id)));
  const receipt = $derived(JSON.stringify([...ids]));
  // Invalidate only on a relevant change, not every activity poll.
  const visibility = $derived(
    JSON.stringify(
      live
        .filter((r) => ids.has(r.id))
        .map((r) => [r.id, r.runstate, r.stages.map((stage) => stage.children)])
    )
  );

  let root: HTMLDivElement;
  let visible = $state(false);
  let retry = $state(0);
  let results = $state<WorkflowResult[]>([]);
  let failed = $state(false);
  let selected = $state('');
  let busy = $state(false);
  let message = $state('');
  let review = $state<{
    task: string;
    path: string;
    patch?: string;
    saved?: boolean;
    loading?: boolean;
  }>();

  onMount(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          visible = true;
          observer.disconnect();
        }
      },
      { rootMargin: '350px' }
    );
    observer.observe(root);
    return () => observer.disconnect();
  });
  const issues = $derived(
    runs.filter((r) => ['Failed', 'Needs input', 'Ready for review'].includes(r.status))
  );
  const outputs = $derived(
    results
      .flatMap((row) => row.files.map((file) => ({ file, row })))
      .sort((a, b) => Number(!!b.file.media) - Number(!!a.file.media))
  );
  const copies = $derived(results.filter((row) => row.copy));
  const apps = $derived(
    copies.filter((row) => row.copy?.app || row.copy?.preview || row.copy?.starting)
  );
  let showSource = $state(false);
  const active = $derived(
    apps.length && !showSource
      ? undefined
      : (outputs.find((o) => o.file.id === selected) ?? outputs[0])
  );
  const primary = $derived(active?.row ?? apps[0] ?? copies[0]);
  const currentCopy = $derived(copies.find((r) => r.task === primary?.copyTask));
  const changes = $derived(copies.reduce((count, r) => count + (r.copy?.changes.length ?? 0), 0));
  const checks = $derived(results.flatMap((row) => row.checks));
  const blockers = $derived(results.reduce((sum, r) => sum + r.blockers, 0));
  const finished = $derived(
    runs.every((run) => run.status === 'Completed') && !blockers && checks.every((c) => c.passed)
  );

  const failedChecks = $derived(checks.filter((c) => !c.passed).length);
  const evidence = $derived(
    [
      changes && changes + (changes === 1 ? ' changed file' : ' changed files'),
      checks.length &&
        (failedChecks
          ? failedChecks + (failedChecks === 1 ? ' failed check' : ' failed checks')
          : checks.length + (checks.length === 1 ? ' check' : ' checks')),
      runs.length + (runs.length === 1 ? ' run' : ' runs')
    ]
      .filter(Boolean)
      .join(' · ')
  );

  let help = $state('');
  const launchWindow = 120_000;
  let generation = 0;
  let setup: { task: string; until: number } | undefined;
  let launch = $state<{
    run: string;
    task: string;
    active?: string;
    control?: string;
    observed: boolean;
    since: number;
  }>();
  // The launch intent belongs to this exact parent, receipt and assignment.
  // A later poll can update the card, but never open a preview on its own.
  $effect.pre(() => {
    path;
    line;
    receipt;
    results = [];
    selected = '';
    showSource = false;
    review = undefined;
    setup = undefined;
    launch = undefined;
    help = '';
    message = '';
    failed = false;
    busy = false;
    return () => {
      generation++;
    };
  });
  $effect(() => {
    if (launch && launch.active !== tabs?.selection) launch.active = undefined;
  });

  function openApp(row: WorkflowResult) {
    if (!row.copy?.preview) return;
    tabs?.openApp({ name: runName(row.run), url: row.copy.preview, parent, line, task: row.task });
  }

  function checkLaunch(next: WorkflowResult[]) {
    if (!launch) return;
    const target = launch;
    const row = next.find((r) => r.task === target.task && r.run === target.run);
    const copy = row?.copy;
    const elapsed = Date.now() - target.since;
    if (!copy || elapsed >= launchWindow || (target.control && target.control !== copy.control)) {
      launch = undefined;
      return;
    }
    if (copy.preview && row) {
      launch = undefined;
      if (target.active !== undefined && target.active === tabs?.selection) openApp(row);
    } else if (copy.starting || copy.control) {
      target.observed = true;
      target.control = copy.control;
    } else if (target.observed || elapsed >= 5000) {
      launch = undefined;
      message = 'No preview is running for this copy. Try again.';
    }
  }

  // Only one GET at a time. Cancel a pending read before a control action.
  // Keep the card and its disclosure state mounted between snapshots.
  $effect(() => {
    if (!visible || busy) return;
    receipt;
    visibility;
    retry;
    const url = path + '?' + new URLSearchParams({ line });
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (document.hidden) {
        timer = setTimeout(refresh, 5000);
        return;
      }
      try {
        const next = await send<WorkflowResult[]>(url, 'GET', undefined, undefined, signal);
        if (signal.aborted) return;
        results = next;
        failed = false;
        checkLaunch(next);
        if (setup && next.some((r) => r.task === setup?.task && r.copy?.needsSetup === false)) {
          setup = undefined;
          message = '';
        }
      } catch {
        if (signal.aborted) return;
        failed = true;
        if (launch && Date.now() - launch.since >= launchWindow) launch = undefined;
      }
      if (
        launch ||
        (setup && Date.now() < setup.until) ||
        results.some((r) => r.copy?.preview || r.copy?.starting || r.copy?.control)
      )
        timer = setTimeout(refresh, launch ? 1000 : 5000);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  });

  async function preview(
    row: WorkflowResult,
    action: 'preview' | 'static' | 'restart' | 'stop' | 'help' = 'preview'
  ) {
    if (busy || !results.includes(row)) return;
    if (action === 'preview' && row.copy?.preview) {
      launch = undefined;
      openApp(row);
      return;
    }
    const start = action === 'preview' || action === 'restart' || action === 'static';
    if (start && (launch?.task === row.task || row.copy?.starting)) return;
    const current = generation;
    setup = undefined;
    busy = true;
    if (start)
      launch = { run: row.run, task: row.task, active: tabs?.selection, observed: false, since: 0 };
    else if (launch?.task === row.task) launch = undefined;
    help = '';
    message = '';
    try {
      const { status } = await send<{ status: string }>(path, 'POST', {
        action,
        line,
        task: row.task,
        ...(action === 'restart' || action === 'stop' ? { control: row.copy?.control } : {})
      });
      if (current !== generation) return;
      if (status === 'ready' || status === 'busy') {
        if (start && launch) launch.since = Date.now();
        return;
      }
      if (start) launch = undefined;
      if (status === 'stopped' || action === 'restart')
        results = results.map((r) =>
          r === row && r.copy
            ? { ...r, copy: { ...r.copy, control: undefined, preview: undefined, starting: false } }
            : r
        );
      if (status === 'stopped') return;
      if (status === 'waiting' && row.copy?.needsSetup)
        setup = { task: row.task, until: Date.now() + 10 * 60 * 1000 };
      if (status === 'failed' || status === 'unsupported' || status === 'unverified')
        help = row.task;
      const messages: Record<string, string> = {
        waiting: 'Review “Troubleshoot app preview” in this chat to continue.',
        developer: 'Enable Developer Mode with isolated copies in Folder settings, then try again.',
        profile: 'Choose a chat profile that supports Developer Mode, then try again.',
        plan: 'Switch out of Plan mode to run a server command.',
        unverified: 'This version needs a verified preview. Ask Uuli to set it up.',
        failed: 'The preview didn’t start. Try again or ask Uuli to investigate.',
        unsupported: 'This app needs help choosing a launch command.',
        declined: 'Preview cancelled.'
      };
      message = messages[status] ?? 'This copy is busy or unavailable. Check Activity and refresh.';
    } catch {
      if (current !== generation) return;
      if (start) launch = undefined;
      message = 'Couldn’t prepare a preview. Refresh and try again.';
    } finally {
      if (current === generation) busy = false;
    }
  }

  function refreshFiles() {
    message = '';
    help = '';
    retry++;
  }

  async function inspect(row: WorkflowResult, file?: string) {
    if (busy) return;
    const current = row.task;
    const request = generation;
    if (file && review?.task === current && review.path === file) {
      review = undefined;
      return;
    }
    busy = true;
    message = '';
    if (file) review = { task: current, path: file, loading: true };
    try {
      const response = await send<{ patch?: string; saved?: boolean; ok?: boolean }>(path, 'POST', {
        line,
        task: current,
        ...(file ? { action: 'review', file } : { action: 'folder' })
      });
      if (!results.includes(row)) return;
      if (file)
        review = { task: current, path: file, patch: response.patch, saved: response.saved };
      else if (!response.ok)
        message = 'Couldn’t open this working copy. Check the team chat for its latest location.';
    } catch {
      if (!results.includes(row)) return;
      if (file) review = undefined;
      message = 'Couldn’t check the working copy. Try refreshing the files.';
    } finally {
      if (request === generation) busy = false;
    }
  }
</script>

{#snippet links()}
  <nav aria-label="Run details" class="grid gap-1.5 text-small">
    {#each runs as run (run.id)}
      <a
        class="flex items-center gap-2 text-content-link hover:underline w-fit max-w-full"
        href={runLink(run.id)}
      >
        <span class="truncate">{run.title}</span>
        <span class="shrink-0 text-content-secondary">{run.status}</span>
        <Icon name="arrow-right" size={14} />
      </a>
    {/each}
  </nav>
{/snippet}

{#snippet copyActions(row: WorkflowResult)}
  {#if launch?.task === row.task || (!row.copy?.preview && (row.copy?.starting || row.copy?.control))}
    <Button size="sm" variant="secondary" busy>
      <span role="status">Starting preview…</span>
    </Button>
    {#if row.copy?.control && !row.copy.preview}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void preview(row, 'stop')}>
        Cancel
      </Button>
    {/if}
  {:else if row.copy?.preview || row.copy?.app}
    {#if row.copy.needsSetup && !row.copy.preview}
      <Button variant="primary" size="sm" disabled={busy} onclick={() => void preview(row, 'help')}>
        Set up preview
      </Button>
      {#if row.copy.staticFiles}
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onclick={() => void preview(row, 'static')}
        >
          Preview static files
        </Button>
      {/if}
    {:else if !row.copy.preview || tabs}
      <Button
        variant={apps[0] === row ? 'primary' : 'secondary'}
        size="sm"
        title={tabs ? 'Open the app in Uuli' : undefined}
        disabled={busy}
        onclick={() => void preview(row)}
      >
        <Icon name={row.copy.preview ? 'eye' : 'play'} size={15} />Preview app
      </Button>
    {/if}
    {#if row.copy.preview}
      <a
        class="pressable inline-flex items-center gap-1.5 text-small font-medium text-content-link rounded-8 min-h-8 px-1.5 hover:underline"
        data-uuli-browser
        href={row.copy.preview}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open in browser <Icon name="external" size={14} />
      </a>
      {#if row.copy.control}
        <div class="action-footer">
          <Button
            variant="quiet"
            size="sm"
            disabled={busy}
            onclick={() => void preview(row, 'restart')}
          >
            Restart
          </Button>
          <Button
            variant="quiet"
            size="sm"
            disabled={busy}
            onclick={() => void preview(row, 'stop')}
          >
            Stop
          </Button>
        </div>
      {/if}
    {/if}
  {/if}
  {#if help === row.task && !row.copy?.preview}
    <Button variant="secondary" size="sm" disabled={busy} onclick={() => void preview(row, 'help')}>
      Ask Uuli for help
    </Button>
  {/if}
  <Button variant="secondary" size="sm" disabled={busy} onclick={() => void inspect(row)}>
    <Icon name="folder" size={14} /> Open working copy
  </Button>
{/snippet}

{#snippet actions()}
  {#if currentCopy && !apps.includes(currentCopy)}{@render copyActions(currentCopy)}{/if}
{/snippet}

<div bind:this={root} class="grid min-w-0 gap-2">
  {#if primary}
    <ActionCard
      icon={active ? 'file' : 'layers'}
      tone={finished ? 'done' : 'neutral'}
      label={apps.length && !active
        ? 'Web app'
        : finished
          ? active
            ? 'Saved on this computer'
            : 'Working copy'
          : 'Team progress'}
      title={runName(primary.run)}
    >
      {#snippet headerEnd()}
        {#if active && outputs.length > 1}
          <Dropdown
            label="Saved files"
            size="sm"
            class="max-w-full @md:ms-auto @md:max-w-[45%]"
            value={active.file.id}
            options={outputs.map(({ file, row }) => ({
              value: file.id,
              label: file.name + (runs.length > 1 ? ' · ' + runName(row.run) : '')
            }))}
            onchange={(value) => (selected = value)}
          />
        {:else if active}
          <span class="text-small text-content-secondary copyable wrap-anywhere @md:ms-auto">
            {active.file.name}
          </span>
        {/if}
      {/snippet}
      {#if apps.length}
        {#each apps as app (app.task)}
          <div class="grid gap-2">
            {#if apps.length > 1}<strong class="wrap-anywhere">{runName(app.run)}</strong>{/if}
            {#if app.copy?.preview && launch?.task !== app.task}
              <p class="flex items-center gap-1.5 text-small text-content-secondary">
                <span class="size-1.5 rounded-full bg-status-success"></span>
                Running locally
              </p>
            {:else if !app.copy?.starting && !app.copy?.control && launch?.task !== app.task}
              <p class="text-small text-content-secondary">
                {app.copy?.needsSetup
                  ? `Want to try these changes on your ${platform.words.computer}? Choose “Set up preview” to review the plan before Uuli runs anything.`
                  : 'Preview the full app locally from this working copy.'}
              </p>
            {/if}
            <div class="action-footer">{@render copyActions(app)}</div>
          </div>
        {/each}
        {#if outputs.length}
          <button
            class="flex w-fit gap-1 items-center text-small text-content-link hover:underline"
            aria-expanded={showSource}
            onclick={() => (showSource = !showSource)}
          >
            <Icon name={showSource ? 'chevron-down' : 'chevron-right'} size={14} />Source files ({outputs.length})
          </button>
        {/if}
      {/if}
      {#if active}
        {#key active.file.id}
          <WorkOutput
            {parent}
            {line}
            file={active.file}
            child={active.row.child}
            {actions}
            refresh={refreshFiles}
          />
        {/key}
      {:else if !apps.length}
        <div class="action-footer">{@render actions()}</div>
      {/if}
      {#if message}<div class="action-footer text-small" role="status">
          {message}<Button size="sm" variant="quiet" onclick={refreshFiles}>Refresh files</Button>
        </div>{/if}
      {#if blockers}
        <p class="text-small text-content-secondary">
          {blockers}
          {blockers === 1 ? 'issue needs' : 'issues need'} review before you continue.
        </p>
      {/if}
      <details
        class="group/results text-small text-content-secondary border-border-subtle border-t pt-2"
      >
        <summary
          class="flex w-fit items-center gap-1 cursor-pointer list-none hover:text-accent-label"
        >
          <Icon name="chevron-right" size={14} class="shrink-0 group-open/results:rotate-90" />
          Review · {evidence}
        </summary>
        <div class="grid min-w-0 gap-3 pt-3">
          {#each copies as row (row.task)}
            {#if row.copy}
              {const copy = $derived(row.copy)}
              <div class="grid min-w-0 gap-2">
                {#if copies.length > 1 || row.run !== primary.run}
                  <p class="font-semibold wrap-anywhere">{runName(row.run)}</p>
                {/if}
                <div class="action-footer">
                  {#if row.task !== currentCopy?.task && !apps.includes(row)}{@render copyActions(
                      row
                    )}{/if}
                  <a
                    class="text-content-link hover:underline"
                    href={'/chats/' + encodeURIComponent(row.child)}
                  >
                    Open team chat →
                  </a>
                </div>
                {#if copy.changes.length}
                  <div class="max-h-96 overflow-auto">
                    {#each copy.changes as file}
                      {const expanded = $derived(
                        review?.task === row.task && review.path === file.path
                      )}
                      <button
                        type="button"
                        class="row pressable hover:bg-surface-card-hover flex w-full items-center gap-2 px-2 py-1 text-start font-mono text-caption"
                        disabled={busy}
                        aria-expanded={expanded}
                        onclick={() => void inspect(row, file.path)}
                      >
                        <span class="min-w-0 flex-1 wrap-anywhere">{file.path}</span>
                        {#if file.added !== undefined && file.removed !== undefined}
                          <span class="text-content-secondary">+{file.added} −{file.removed}</span>
                        {/if}
                        <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
                      </button>
                      {#if expanded && review}
                        {#if review.patch}
                          {#if review.saved}<p class="text-caption text-content-secondary">
                              Saved file
                            </p>{/if}
                          <div class="markdown copyable max-h-72 overflow-auto text-caption">
                            {@html renderFilePreview('changes.diff', review.patch)}
                          </div>
                        {:else}
                          <p class="text-small text-content-secondary" role="status">
                            {review.loading
                              ? 'Reading changes…'
                              : 'No current diff is available. Open the working copy to review this file.'}
                          </p>
                        {/if}
                      {/if}
                    {/each}
                  </div>
                {/if}
              </div>
            {/if}
          {/each}
          {#if active && !copies.some((r) => r.child === active?.row.child)}
            <a
              class="text-content-link w-fit hover:underline"
              href={'/chats/' + encodeURIComponent(active.row.child)}
            >
              View source chat →
            </a>
          {/if}
          <WorkflowChecks {checks} />
          {@render links()}
        </div>
      </details>
    </ActionCard>
  {:else}
    {@render links()}
    <WorkflowChecks {checks} />
    {#if failed}
      <button
        type="button"
        class="text-small text-content-link w-fit hover:underline"
        onclick={refreshFiles}
      >
        Try loading files again
      </button>
    {/if}
  {/if}
  {#each primary ? issues : [] as run (run.id)}
    <a
      href={runLink(run.id)}
      class="text-small text-content-link w-fit wrap-anywhere hover:underline"
    >
      {run.status === 'Failed'
        ? 'Review what stopped'
        : run.status === 'Needs input'
          ? 'Respond in'
          : 'Review'}
      {run.title} →
    </a>
  {/each}
</div>
