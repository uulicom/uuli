<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { get } from '#lib/api.ts';
  import WorkflowUsage from '#lib/chats/WorkflowUsage.svelte';
  import type { TokenReport } from '#lib/server/ai/usage.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Page from '#lib/ui/Page.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import {
    keepExpired,
    limitRows,
    limitsLede,
    nextExpiry,
    type LimitsReport
  } from '#lib/usage/limits.ts';
  import { latest } from '#lib/usage/latest.ts';
  import LimitsView from '#lib/usage/LimitsView.svelte';
  import {
    followPeriod,
    linkedTab,
    savedPeriod,
    savedTab,
    savePeriod,
    saveTab,
    type Tab
  } from '#lib/usage/preferences.ts';
  import {
    ALL,
    PERIODS,
    spanWords,
    type Lens,
    type Period,
    type UsageReport
  } from '#lib/usage/report.ts';
  import TokensView from '#lib/usage/TokensView.svelte';
  import WorkloadEfficiency from '#lib/usage/WorkloadEfficiency.svelte';

  // A link names its tab (/usage?tab=limits). Without one, open the tab chosen here last.
  let chosen = $state<Tab>(savedTab());
  const tab = $derived(linkedTab(page.url.searchParams.get('tab')) ?? chosen);
  function choose(next: Tab) {
    chosen = next;
    saveTab(next);
    void goto('/usage?tab=' + next, { replace: true, reset: false });
  }

  let period = $state<Period>(savedPeriod());
  // Held here so they outlast the reload a new period brings.
  let provider = $state(ALL);
  let lens = $state<Lens>('Providers');
  let tokens = $state<UsageReport & Pick<TokenReport, 'workflowUsage'>>();
  let limits = $state<LimitsReport>();
  let failed = $state<Tab | null>(null);
  let now = $state(Date.now());
  const report = $derived(tokens?.period === period ? tokens : undefined);

  const request = latest();
  function loaded() {
    now = Date.now();
    failed = null;
  }
  function refresh() {
    if (tab === 'limits')
      // Limits have no period, so a new one leaves this tab alone.
      return request.run(
        (signal) => get<LimitsReport>('/api/usage/summary', signal),
        (next) => {
          limits = keepExpired(limits, next, Date.now());
          loaded();
        },
        () => (failed = 'limits')
      );
    const path = '/api/usage?period=' + period;
    return request.run(
      (signal) => get<NonNullable<typeof tokens>>(path, signal),
      (next) => {
        tokens = next;
        loaded();
      },
      () => (failed = 'tokens')
    );
  }
  // Runs again for a new tab and, on Tokens, a new period.
  $effect(() => {
    // An earlier period's failure says nothing about this one.
    failed = null;
    void refresh();
  });
  onMount(() => followPeriod((next) => (period = next)));
  onMount(() => {
    const check = () => {
      if (!document.hidden) void refresh();
    };
    const poll = setInterval(check, 60_000);
    const tick = setInterval(() => (now = Date.now()), 20_000);
    window.addEventListener('focus', check);
    return () => {
      request.stop();
      clearInterval(poll);
      clearInterval(tick);
      window.removeEventListener('focus', check);
    };
  });
  // Redraw the moment a reading expires, not at the next tick.
  $effect(() => {
    const at = limits && nextExpiry(limits, now);
    if (!at) return;
    const timer = setTimeout(() => (now = Date.now()), Math.min(at - Date.now() + 1, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  });

  const lede = $derived.by(() => {
    if (tab === 'limits') {
      if (!limits) return 'What each of your AI plans has left.';
      return limitsLede(limitRows(limits, now));
    }
    const totals = report?.views[0].totals;
    if (!totals) return 'How much your AI reads and writes for each part of Uuli.';
    const span = 'the last ' + spanWords(period);
    if (!totals.requests) return 'Your AI had no requests in ' + span + '.';
    if (!totals.reported) return 'Your AI reported no token counts in ' + span + '.';
    return 'Your AI used ' + totals.tokens.toLocaleString() + ' tokens in ' + span + '.';
  });
</script>

<Page title="Usage" width="wide" {lede}>
  {#snippet actions()}
    <div class="flex flex-wrap items-center gap-2">
      {#if tab === 'tokens'}
        <Segmented
          label="Time period"
          options={PERIODS.map((id) => ({ id, label: id }))}
          bind:value={
            () => period,
            (next) => {
              period = next;
              savePeriod(next);
            }
          }
        />
      {/if}
      <Segmented
        label="Usage view"
        options={[
          { id: 'tokens', label: 'Tokens' },
          { id: 'limits', label: 'Limits' }
        ]}
        bind:value={() => tab, choose}
      />
    </div>
  {/snippet}
  {#if failed === tab}
    <p role="alert" class="text-body">
      Couldn’t load {tab === 'limits' ? 'your limits' : 'token usage'}.
      <button type="button" class="pressable text-accent-label" onclick={() => refresh()}>
        Reload
      </button>
    </p>
  {/if}
  {#if tab === 'limits' && limits}
    <LimitsView report={limits} {now} />
  {:else if tab === 'tokens' && report}
    <TokensView {report} bind:provider bind:lens />
    {#if report.workflowUsage['By Workflow'].length && provider === ALL}
      <WorkloadEfficiency usage={report.workflowUsage} />
      <WorkflowUsage usage={report.workflowUsage} />
    {/if}
    <p class="text-caption text-content-muted">
      Uuli keeps this report on your {platform.words.computer}. Input includes cached tokens when
      reported.
    </p>
  {:else if failed !== tab}
    <p class="text-body text-content-secondary" role="status">Loading usage…</p>
  {/if}
</Page>
