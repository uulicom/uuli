<script lang="ts">
  import { dayOf } from '@uuli/contract';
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
  import { costLede, type CostLens, type CostReport } from '#lib/usage/cost.ts';
  import CostView from '#lib/usage/CostView.svelte';
  import PriceUpdates from '#lib/usage/PriceUpdates.svelte';
  import { latest } from '#lib/usage/latest.ts';
  import LimitsView from '#lib/usage/LimitsView.svelte';
  import SubscriptionValue from '#lib/usage/SubscriptionValue.svelte';
  import {
    followPeriod,
    linkedTab,
    savedSpan,
    savedTab,
    saveSpan,
    saveTab,
    type Tab
  } from '#lib/usage/preferences.ts';
  import { ALL, spanOf, type Lens, type UsageReport } from '#lib/usage/report.ts';
  import {
    PAGE_PERIODS,
    spanDays,
    spanKey,
    spanQuery,
    spanWords,
    type Span
  } from '#lib/usage/span.ts';
  import TokensView from '#lib/usage/TokensView.svelte';
  import WorkloadEfficiency from '#lib/usage/WorkloadEfficiency.svelte';
  import UsageDates from '#lib/usage/UsageDates.svelte';

  // A link names its tab (/usage?tab=limits). Without one, open the tab chosen here last.
  let chosen = $state<Tab>(savedTab());
  const tab = $derived(linkedTab(page.url.searchParams.get('tab')) ?? chosen);
  function choose(next: Tab) {
    chosen = next;
    saveTab(next);
    void goto('/usage?tab=' + next, { replace: true, reset: false });
  }

  let span = $state.raw<Span>(savedSpan());
  // Held here so they outlast the reload a new period brings.
  let provider = $state(ALL);
  let lens = $state<Lens>('Providers');
  let tokens = $state<UsageReport & Pick<TokenReport, 'workflowUsage'>>();
  let costs = $state<CostReport>();
  let costLens = $state<CostLens>('Models');
  let value = $state<ReturnType<typeof SubscriptionValue>>();
  let limits = $state<LimitsReport>();
  let failed = $state<Tab | null>(null);
  let now = $state(Date.now());
  const today = $derived(dayOf(now));
  // Only a report for the span on screen is shown.
  function current<T extends Parameters<typeof spanOf>[0]>(held: T | undefined) {
    const answered = held && spanOf(held);
    return answered && spanKey(answered) === spanKey(span) ? held : undefined;
  }
  const report = $derived(current(tokens));
  const cost = $derived(current(costs));
  function pick(next: Span) {
    span = next;
    saveSpan(next);
  }
  // Custom opens on the days already shown, or on a week after 24h, which has no days of its own.
  const pickKind = (kind: (typeof PAGE_PERIODS)[number] | 'custom') =>
    pick(kind === 'custom' ? (spanDays(span, Date.now()) ?? spanDays('7d', Date.now())!) : kind);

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
    if (tab === 'cost')
      return request.run(
        (signal) => get<CostReport>('/api/usage/cost?' + spanQuery(span), signal),
        (next) => {
          costs = next;
          loaded();
        },
        () => (failed = 'cost')
      );
    const path = '/api/usage?' + spanQuery(span);
    return request.run(
      (signal) => get<NonNullable<typeof tokens>>(path, signal),
      (next) => {
        tokens = next;
        loaded();
      },
      () => (failed = 'tokens')
    );
  }
  // Runs again for a new tab and, on Tokens and Cost, a new period.
  $effect(() => {
    // An earlier period's failure says nothing about this one.
    failed = null;
    void refresh();
  });
  onMount(() => followPeriod((next) => (span = next)));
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
    if (tab === 'cost') return costLede(cost, new Date(now));
    const totals = report?.views[0].totals;
    if (!totals) return 'How much your AI reads and writes for each part of Uuli.';
    const when = spanWords(span, new Date(now));
    if (!totals.requests) return 'Uuli has no AI requests saved ' + when + '.';
    if (!totals.reported) return 'Your AI reported no token counts ' + when + '.';
    return 'Your AI used ' + totals.tokens.toLocaleString() + ' tokens ' + when + '.';
  });
</script>

<Page title="Usage" width="wide" {lede}>
  {#snippet actions()}
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      {#if tab !== 'limits'}
        <!-- The inset leaves room for the whole focus ring, which a scrolling box would clip. -->
        <div class="-m-1 max-w-[calc(100%+0.5rem)] scroll-px-1 overflow-x-auto p-1">
          <Segmented
            label="Time period"
            options={[
              ...PAGE_PERIODS.map((id) => ({ id, label: id })),
              { id: 'custom' as const, label: 'Custom' }
            ]}
            bind:value={() => (typeof span === 'string' ? span : 'custom'), pickKind}
          />
        </div>
      {/if}
      <Segmented
        label="Usage view"
        options={[
          { id: 'tokens', label: 'Tokens' },
          { id: 'cost', label: 'Cost' },
          { id: 'limits', label: 'Limits' }
        ]}
        bind:value={() => tab, choose}
      />
    </div>
  {/snippet}
  {#if tab !== 'limits' && typeof span !== 'string'}
    <UsageDates range={span} {today} onpick={pick} />
  {/if}
  {#if failed === tab}
    <p role="alert" class="text-body">
      Couldn’t load {{ tokens: 'token usage', cost: 'your cost estimate', limits: 'your limits' }[
        tab
      ]}.
      <button type="button" class="pressable text-accent-label" onclick={() => refresh()}>
        Reload
      </button>
    </p>
  {/if}
  {#if tab === 'limits' && limits}
    <LimitsView report={limits} {now} />
  {:else if tab === 'cost' && cost}
    <CostView report={cost} bind:lens={costLens}>
      {#snippet updates()}
        <PriceUpdates
          onupdated={() => {
            void refresh();
            value?.check();
          }}
        />
      {/snippet}
    </CostView>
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
  {#if tab === 'cost'}
    <!-- Each fee has its own dates. Kept out of the block above, so a new time period never clears
         a fee being typed. -->
    <SubscriptionValue bind:this={value} />
  {/if}
</Page>
