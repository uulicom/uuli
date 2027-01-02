<script lang="ts">
  import type { DefenderReport as Report, Finding, Level } from '#lib/server/defender.ts';
  import { clock, dateWords } from '@uuli/contract';
  import { ms } from '#lib/ui/motion.ts';
  import { slide } from 'svelte/transition';
  import { firewallComparison } from '#lib/firewall.ts';
  import { onMount } from 'svelte';
  import KeeperRow from '#lib/keepers/KeeperRow.svelte';
  import { kept, refreshKept } from '#lib/keepers/store.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Page from '#lib/ui/Page.svelte';
  import Section from '#lib/ui/Section.svelte';
  import { platform } from '#lib/platform.svelte.ts';

  /**
   * Defender: how safe this Mac is today, and messages that look like scams. Uuli
   * can enable the firewall on request. Other fixes are guided.
   */
  let report = $state<Report | null>(null);
  let loading = $state(true);
  let open = $state<Record<string, boolean>>({});
  const scams = $derived(kept.open.filter((k) => k.kind === 'scam'));
  /** Each platform exposes its own read-only checks. */
  const off = platform.why('defender');
  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  let comparison = $state<ReturnType<typeof firewallComparison> | null>(null);
  let failed = $state(false);

  let enabling = $state(false);
  let manual = $state(false);
  let notice = $state('');

  async function enableFirewall() {
    if (loading || failed || off || !report) return;
    enabling = true;
    manual = false;
    loading = true;
    comparison = null;
    notice = 'Waiting for macOS…';
    try {
      const response = await fetch('/api/defender', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-uuli-action': 'enable-firewall' },
        body: JSON.stringify({ action: 'enable-firewall' })
      });
      const outcome = response.ok ? (await response.json()).outcome : 'failed';
      switch (outcome) {
        case 'requested':
          notice = '';
          break;
        case 'on':
          notice = 'The firewall was already on when Uuli checked.';
          break;
        case 'busy':
          notice = 'Another firewall request is in progress. Check again when it finishes.';
          break;
        case 'cancelled':
          notice = 'You cancelled the firewall change.';
          break;
        case 'unverified':
          notice = 'Uuli couldn’t confirm the firewall was off, so it skipped the change.';
          break;
        default:
          notice = 'Uuli couldn’t complete the request. You can use Network settings.';
      }
    } catch {
      notice =
        'Uuli lost contact with the firewall request. Check again if approval is still pending.';
    } finally {
      enabling = false;
      loading = false;
      await load(true, true);
    }
  }

  async function load(fresh = false, afterRequest = false) {
    if (off || (fresh && loading)) return;
    if (!afterRequest) notice = '';
    const before = report;
    comparison = null;
    failed = false;
    loading = true;
    try {
      if (fresh) void refreshKept().catch(() => {});
      const response = await fetch(`/api/defender${fresh ? '?fresh=1' : ''}`, {
        cache: 'no-store'
      });
      const next: Report | null = response.ok ? await response.json() : null;
      if (!next?.score || !Array.isArray(next.findings) || !Number.isFinite(Date.parse(next.at)))
        throw new Error('Report unavailable');
      if (fresh && before) {
        if (Date.parse(next.at) <= Date.parse(before.at)) throw new Error('Stale report');
        if (platform.os === 'darwin')
          comparison = firewallComparison(before, next, new Date().toISOString());
      }
      report = next;
      for (const f of next.findings) if (f.level === 'bad') open[f.id] = true;
    } catch {
      failed = true;
      if (before && platform.os === 'darwin')
        comparison = firewallComparison(before, null, new Date().toISOString());
    } finally {
      loading = false;
    }
  }

  onMount(() => void load());

  async function pane(url: string) {
    await fetch('/api/defender', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pane: url })
    });
  }

  const AREA_WORDS: Record<Finding['area'], string> = {
    protection: 'Built-in protection',
    exposure: 'Open to the network',
    secrets: 'Keys and passwords',
    // Read once: the table is loaded before any screen draws.
    software: `What runs on this ${platform.words.computer}`
  };
  const AREA_ORDER: Finding['area'][] = ['protection', 'exposure', 'secrets', 'software'];
  const ORDER: Record<Level, number> = { bad: 0, warn: 1, info: 2, good: 3 };
  /** The summary bar and its legend, most serious first. */
  const LEVELS: { id: Level; words: string; fill: string }[] = [
    { id: 'bad', words: 'to fix first', fill: 'bg-status-danger' },
    { id: 'warn', words: 'worth fixing', fill: 'bg-status-caution' },
    { id: 'info', words: 'good to know', fill: 'bg-content-disabled' },
    { id: 'good', words: 'good', fill: 'bg-status-success' }
  ];
  const TINT: Record<Level, string> = {
    bad: 'bg-status-danger-surface text-status-danger-label',
    warn: 'bg-status-caution-surface text-status-caution-label',
    info: 'bg-surface-inset text-content-secondary',
    good: 'bg-status-success-surface text-status-success-label'
  };

  const byArea = (x: Finding, y: Finding) =>
    ORDER[x.level] - ORDER[y.level] || AREA_ORDER.indexOf(x.area) - AREA_ORDER.indexOf(y.area);
  const findings = $derived(report?.findings ?? []);
  const attention = $derived(
    findings.filter((f) => f.level === 'bad' || f.level === 'warn').sort(byArea)
  );
  const notes = $derived(findings.filter((f) => f.level === 'info').sort(byArea));
  const good = $derived(findings.filter((f) => f.level === 'good').sort(byArea));
  const total = $derived(report ? LEVELS.reduce((n, l) => n + report!.score[l.id], 0) : 0);

  const verdict = $derived.by(() => {
    if (failed) return 'The latest check failed.';
    if (!report) return '';
    if (platform.os === 'linux')
      return 'A local check of screen locking, app protection and firewall settings.';
    const { bad, warn } = report.score;
    if (bad)
      return `${bad} thing${bad === 1 ? '' : 's'} to fix first, and ${warn} more worth a look.`;
    if (warn)
      return `Nothing urgent. ${warn} thing${warn === 1 ? '' : 's'} would make this ${w.computer} safer.`;
    return `This ${w.computer} looks well looked after.`;
  });
</script>

{#snippet actions()}
  <Button
    size="sm"
    variant="secondary"
    busy={loading && !enabling}
    disabled={!!off || enabling}
    title={off}
    onclick={() => load(true)}
  >
    {#if !loading}<Icon name="refresh" size={14} />{/if}
    Check again
  </Button>
{/snippet}

{#snippet items(names: string[], label: string)}
  <ul
    class="text-content-secondary text-small max-h-56 space-y-1.5 overflow-y-auto px-3 py-2"
    aria-label={label}
  >
    {#each names as name}
      <li class="copyable wrap-anywhere">{name}</li>
    {/each}
  </ul>
{/snippet}

{#snippet finding(f: Finding, i: number)}
  {const quick = $derived(
    platform.os === 'darwin' && f.id === 'firewall' && f.firewall === 'off' && !failed
  )}
  <article class="card in-turn overflow-hidden" style:--i={Math.min(i, 8)}>
    <button
      type="button"
      class="hover:bg-surface-card-hover ease-out-soft flex w-full items-start gap-3 px-4 py-3 text-start transition-colors duration-(--motion-fast)"
      aria-expanded={!!open[f.id]}
      onclick={() => (open[f.id] = !open[f.id])}
    >
      <span class="grid size-8 shrink-0 place-items-center rounded-full {TINT[f.level]}">
        <Icon name={f.level === 'info' ? 'info' : 'alert'} size={16} />
      </span>
      <span class="min-w-0 flex-1">
        <span class="text-body block font-semibold">{f.title}</span>
        <span class="text-content-muted text-small mt-0.5 block">{f.detail}</span>
      </span>
      <span class="text-content-muted text-caption mt-2 hidden shrink-0 md:block">
        {AREA_WORDS[f.area]}
      </span>
      <Icon
        name="chevron-right"
        size={16}
        class="text-content-muted mt-2 ease-out-soft transition-[rotate] duration-(--motion-fast) {open[
          f.id
        ]
          ? 'rotate-90'
          : 'rtl:rotate-180'}"
      />
    </button>
    {#if open[f.id]}
      <div
        class="flex flex-col gap-4 pe-4 pt-1 pb-4 ps-4 sm:ps-[3.75rem]"
        transition:slide={{ duration: ms(200) }}
      >
        {#if f.why}<p class="text-content-secondary text-small max-w-[40rem]">{f.why}</p>{/if}
        {#if f.extensions?.length}
          <div
            class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] items-start gap-3"
          >
            {#each f.extensions as group (group.browser)}
              <section class="min-w-0 rounded-10 border border-border-subtle bg-surface-sunken">
                <h3
                  class="flex items-center gap-2 border-b border-border-subtle px-3 py-2 text-small font-semibold"
                >
                  <Icon name="globe" size={15} class="text-accent-label" />
                  {group.browser}
                  <span
                    class="ms-auto rounded-full bg-surface-inset px-2 text-caption text-content-secondary tabular-nums"
                  >
                    {group.names.length}
                  </span>
                </h3>
                {@render items(group.names, group.browser)}
              </section>
            {/each}
          </div>
        {:else if f.items?.length}
          <div class="bg-surface-sunken border-border-subtle rounded-10 border">
            {@render items(f.items, f.title)}
          </div>
        {/if}
        {#if quick}
          <div class="flex flex-col gap-2.5">
            <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button
                busy={enabling}
                disabled={loading}
                onclick={enableFirewall}
                aria-describedby="firewall-help"
              >
                {#if !enabling}<Icon name="shield" size={16} />{/if}
                {enabling ? 'Waiting for macOS…' : 'Turn on Firewall'}
              </Button>
              <Button
                variant="quiet"
                size="sm"
                aria-expanded={manual}
                aria-controls="firewall-steps"
                onclick={() => (manual = !manual)}
              >
                {manual ? 'Hide manual steps' : 'Manual steps'}
                <Icon name="chevron-down" size={14} class={manual ? 'rotate-180' : ''} />
              </Button>
            </div>
            <p id="firewall-help" class="text-small text-content-muted flex items-start gap-1.5">
              <Icon name="lock" size={14} class="mt-0.5" />
              macOS may ask for admin approval. Defender will verify the change.
            </p>
          </div>
        {/if}
        {#if f.fix?.length || f.pane}
          <div id={quick ? 'firewall-steps' : undefined} hidden={quick && !manual}>
            <div class="border-border-subtle flex flex-col items-start gap-3 border-t pt-3">
              {#if f.fix?.length}
                <ol class="flex max-w-[40rem] flex-col gap-2">
                  {#each f.fix as step, number (number)}
                    <li class="text-small text-content-secondary flex items-start gap-2.5">
                      <span
                        class="bg-surface-inset text-content-secondary text-caption grid size-5 shrink-0 place-items-center rounded-full font-semibold tabular-nums"
                        aria-hidden="true"
                      >
                        {number + 1}
                      </span>
                      <span class="min-w-0">{step}</span>
                    </li>
                  {/each}
                </ol>
              {/if}
              {#if f.pane}
                <Button variant="secondary" size="sm" onclick={() => pane(f.pane!)}>
                  Open {w.settingsApp}<Icon name="external" size={14} />
                </Button>
              {/if}
            </div>
          </div>
        {/if}
      </div>
    {/if}
  </article>
{/snippet}

<Page
  title="Defender"
  width="mid"
  lede={off
    ? `Uuli flags suspicious messages here. System checks are unavailable on ${w.system}.`
    : `${loading && !report ? `Checking this ${w.computer}…` : verdict} You decide what to change.`}
  actions={off ? undefined : actions}
>
  {#if notice || (loading && report && !enabling)}
    <p class="text-small text-content-secondary flex items-center gap-2" role="status">
      <Icon name={loading ? 'clock' : 'info'} size={16} />
      {notice}
      {loading && !enabling ? 'Checking again…' : ''}
    </p>
  {/if}
  {#if comparison}
    {const verified = $derived(comparison.result === 'on')}
    <div class="card flex items-start gap-3 px-4 py-3" role="status">
      <span
        class="grid size-8 shrink-0 place-items-center rounded-full {verified
          ? TINT.good
          : TINT.warn}"
      >
        <Icon name={verified ? 'shield' : 'alert'} size={16} />
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 class="text-body font-semibold">
            {comparison.result === 'unverified'
              ? 'Firewall status unverified'
              : comparison.result === comparison.before
                ? `Firewall is still ${comparison.result}`
                : `Firewall is now ${comparison.result}`}
          </h2>
          <span class="text-caption text-content-muted">
            {comparison.result === 'unverified' ? 'Attempted' : 'Checked'}
            <time datetime={comparison.at}>{clock(new Date(comparison.at))}</time>
          </span>
        </div>
        <p class="text-small text-content-secondary mt-1">
          Previous status was {comparison.before}. App exceptions and incoming connections weren’t
          tested.
        </p>
      </div>
    </div>
  {/if}
  {#if failed}
    <p role="alert">
      Defender couldn’t finish. {report
        ? 'The results below are from the previous check.'
        : 'Status unverified.'} Try Check again.
    </p>
  {/if}

  {#if !report && loading && !off}
    <p class="text-content-muted text-body flex items-center gap-2.5" aria-live="polite">
      <span
        class="size-3.5 animate-spin rounded-full border-2 border-current border-e-transparent"
        aria-hidden="true"
      ></span>
      Checking this {w.computer}…
    </p>
  {/if}

  {#if report}
    <div class="card settle-in flex flex-col gap-3 px-4 py-3.5">
      <div class="grow-in flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        {#each LEVELS as l (l.id)}
          {#if report.score[l.id]}
            <span class="h-full {l.fill}" style:flex-grow={report.score[l.id]}></span>
          {/if}
        {/each}
      </div>
      <ul class="flex flex-wrap gap-x-6 gap-y-1.5" aria-label="How the {total} checks split">
        {#each LEVELS as l (l.id)}
          <li
            class="text-small flex items-center gap-2 {report.score[l.id]
              ? 'text-content-secondary'
              : 'text-content-muted'}"
          >
            <span class="size-2 shrink-0 rounded-full {l.fill}" aria-hidden="true"></span>
            <span>
              <span
                class="font-semibold tabular-nums {report.score[l.id]
                  ? 'text-content-primary'
                  : ''}"
              >
                {report.score[l.id]}
              </span>
              {l.words}
            </span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if scams.length}
    <Section
      title="Messages that look like scams"
      count={scams.length}
      about="Pressure plus a link, a request for a code, or a brand's name inside someone else's web address. Don't tap the link; if it might be real, go to the company's own site yourself."
    >
      {#each scams as k (k.id)}<KeeperRow {k} onchange={refreshKept} />{/each}
    </Section>
  {:else if off && platform.os === 'win32'}
    <Empty icon="shield" title="No suspicious messages to review.">
      Uuli can check chat alerts for signs of a scam, such as a link with an urgent request for
      payment. It only sees the text in available notification previews.
      <a class="text-accent-label hover:underline" href="/settings#messages">
        Review chat alert settings
      </a>
    </Empty>
  {/if}

  {#if report}
    {#if attention.length}
      <Section title="Worth your attention" count={attention.length}>
        {#each attention as f, i (f.id)}{@render finding(f, i)}{/each}
      </Section>
    {/if}

    {#if notes.length}
      <Section title="Good to know" count={notes.length}>
        {#each notes as f, i (f.id)}{@render finding(f, i + attention.length)}{/each}
      </Section>
    {/if}

    {#if good.length}
      <Section title="Already good" count={good.length}>
        <ul class="card settle-in grid grid-cols-1 gap-x-2 p-1.5 md:grid-cols-2">
          {#each good as f (f.id)}
            <li class="flex items-start gap-2.5 px-2.5 py-2">
              <Icon name="check" size={16} stroke={2} class="text-status-success-label mt-0.5" />
              <span class="min-w-0">
                <span class="text-body block">{f.title}</span>
                <span class="text-content-muted text-small block">{f.detail}</span>
              </span>
            </li>
          {/each}
        </ul>
      </Section>
    {/if}

    <p class="text-content-muted text-caption">
      Checked {dateWords(report.at)}. These checks run locally and leave your settings unchanged.
    </p>
  {/if}
</Page>
