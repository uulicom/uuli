<script lang="ts">
  import FeeDay from './FeeDay.svelte';
  import { addDays, type Day } from '@uuli/contract';
  import { tick } from 'svelte';
  import ProviderMark from '#lib/chats/ProviderMark.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import InfoTip from '#lib/ui/InfoTip.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import { staleWords, type FeeChange } from './fee-change.ts';
  import { dayCount } from './span.ts';
  import {
    cadenceOf,
    CADENCES,
    compare,
    daysWords,
    estimateWords,
    earliestFeeDay,
    feeDates,
    feeProblem,
    feeShare,
    gapLines,
    HOW_IT_WORKS,
    lastDay,
    MAX_USD,
    multipleWords,
    nextPeriod,
    notice,
    requestWords,
    spanText,
    usdWords,
    WHOSE_WORK,
    type Cadence,
    type FeeDraft,
    type FeeValue,
    type SubscriptionReport
  } from './subscriptions.ts';

  /**
   * What the person paid for each AI plan, beside its login folder's work on the same days. It
   * fetches nothing: `onsave` and `onremove` keep the change, and answer with the reason when it was
   * not kept.
   */
  let {
    report,
    failed = false,
    stale,
    editing = $bindable(false),
    onsave,
    onremove,
    onreload
  }: {
    report?: SubscriptionReport;
    failed?: boolean;
    /** The last change was kept, but `report` is from before it. */
    stale?: FeeChange['action'];
    /** A form is open, so the owner can hold back a refresh. */
    editing?: boolean;
    onsave: (fee: FeeDraft) => Promise<string | undefined>;
    onremove: (id: string) => Promise<string | undefined>;
    onreload: () => void;
  } = $props();

  type Billed = Cadence | 'other';
  let draft = $state<Omit<FeeDraft, 'usd'> & { usd: number | null }>();
  let billed = $state<Billed>('month');
  let problem = $state<string | null>(null);
  let busy = $state(false);
  let removing = $state<FeeValue>();
  let amount = $state<HTMLInputElement>();
  let add = $state<HTMLDivElement>();
  $effect(() => {
    editing = !!draft;
  });

  const fees = $derived(report?.fees ?? []);
  // A disconnected account stays a choice only while its own fee is open.
  const choices = $derived.by(() => {
    const list = (report?.accounts ?? []).map((a) => ({
      value: a.id,
      label: `${a.label} (${a.provider})`
    }));
    const own = fees.find((f) => f.id === draft?.id);
    return own && !list.some((c) => c.value === own.account)
      ? [...list, { value: own.account, label: `${own.label} (${own.provider})` }]
      : list;
  });
  const followed = (fee: FeeValue) =>
    fees.some((f) => f.account === fee.account && f.from > fee.to);

  async function open(next: NonNullable<typeof draft>) {
    draft = { ...next };
    billed = cadenceOf(next) ?? 'other';
    problem = null;
    await tick();
    amount?.focus();
  }
  function start() {
    const { today, accounts } = report!;
    void open({ account: accounts[0].id, usd: null, from: today, to: lastDay(today, 'month') });
  }
  async function close() {
    draft = undefined;
    await tick();
    add?.querySelector('button')?.focus();
  }
  function fit(from: Day, to: Day) {
    if (!draft || !report) return;
    const dates = feeDates(from, to, billed, report.today);
    if (dates) {
      Object.assign(draft, dates);
      problem = null;
    }
  }

  async function keep(change: () => Promise<string | undefined>) {
    busy = true;
    const why = await change();
    busy = false;
    if (why) problem = why;
    else await close();
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!draft || !report || busy) return;
    const fee: FeeDraft = { ...draft, usd: draft.usd ?? 0 };
    problem = feeProblem(fee, fees, report.today);
    if (!problem) await keep(() => onsave(fee));
  }
  async function remove() {
    const id = removing!.id;
    await keep(() => onremove(id));
    removing = undefined;
  }
</script>

<section class="card value grid gap-5 p-5 tabular-nums md:p-6" aria-label="Subscription value">
  <div class="flex flex-wrap items-start justify-between gap-x-7 gap-y-3">
    <div class="min-w-0 flex-1 basis-72">
      <div class="flex items-center gap-1">
        <h2 class="text-heading font-semibold">Subscription value</h2>
        <InfoTip label="How subscription value is worked out" lines={HOW_IT_WORKS} />
      </div>
      <p class="text-small text-content-secondary">Your plan fees beside API prices.</p>
    </div>
    {#if report?.accounts.length && !draft}
      <div bind:this={add}>
        <Button variant="secondary" onclick={start}>Add a fee</Button>
      </div>
    {/if}
  </div>

  {#if draft && report}
    <form class="bg-surface-inset rounded-12 grid gap-4 p-4" novalidate onsubmit={save}>
      <h3 class="text-body font-semibold">{draft.id ? 'Change this fee' : 'Add a fee'}</h3>
      <div class="inputs grid gap-4">
        <div class="text-small grid content-start gap-1.5">
          <span class="font-medium">Account</span>
          <Dropdown
            label="Account"
            options={choices}
            bind:value={draft.account}
            disabled={busy}
            class="w-full"
          />
        </div>
        <label class="text-small grid content-start gap-1.5 font-medium">
          You paid, in US dollars
          <input
            bind:this={amount}
            bind:value={draft.usd}
            class="field text-small h-8 w-full px-2.5 font-normal"
            type="number"
            inputmode="decimal"
            min="0.01"
            max={MAX_USD}
            step="0.01"
            disabled={busy}
          />
        </label>
        <div class="text-small grid content-start justify-items-start gap-1.5">
          <span class="font-medium">Billed</span>
          <Segmented
            label="Billed"
            options={[
              { id: 'month', label: CADENCES.month },
              { id: 'year', label: CADENCES.year },
              { id: 'other', label: 'Other' }
            ]}
            bind:value={
              () => billed,
              (next: Billed) => {
                billed = next;
                if (draft) fit(draft.from, draft.to);
              }
            }
          />
        </div>
        <FeeDay
          label="First day"
          value={draft.from}
          minimum={earliestFeeDay(report.today)}
          maximum={report.today}
          {busy}
          onpick={(from) => {
            if (!draft) return;
            const to =
              draft.to < from
                ? from
                : draft.to > addDays(from, 365)
                  ? addDays(from, 365)
                  : draft.to;
            fit(from, to);
          }}
        />
        {#if billed === 'other'}
          <FeeDay
            label="Last day"
            value={draft.to}
            minimum={draft.from}
            maximum={addDays(draft.from, 365)}
            {busy}
            onpick={(to) => {
              if (draft) fit(draft.from, to);
            }}
          />
        {/if}
      </div>
      {#if draft.from && draft.to && draft.from <= draft.to}
        <p class="text-caption text-content-secondary">
          Covers {spanText(draft, report.today)}, {dayCount(draft).toLocaleString('en-US')}
          {dayCount(draft) === 1 ? 'day' : 'days'}.
        </p>
      {/if}
      {#if problem}
        <p class="text-small text-status-caution-label" role="alert">{problem}</p>
      {/if}
      <div class="flex flex-wrap justify-end gap-2">
        {#if fees.some((f) => f.id === draft?.id)}
          <Button
            variant="danger"
            class="me-auto"
            disabled={busy}
            onclick={() => (removing = fees.find((f) => f.id === draft?.id))}
          >
            Remove
          </Button>
        {/if}
        <Button variant="quiet" disabled={busy} onclick={close}>Cancel</Button>
        <Button type="submit" {busy}>Save fee</Button>
      </div>
    </form>
  {/if}

  {#if failed || stale}
    <p role="alert" class="text-body">
      {stale ? staleWords(stale) : 'Couldn’t load your subscription fees.'}
      <button type="button" class="pressable text-accent-label" onclick={onreload}>Reload</button>
    </p>
  {/if}
  {#if report && fees.length}
    {const { today } = $derived(report)}
    <ul class="divide-border-subtle divide-y">
      {#each fees as fee (fee.id)}
        {const every = $derived(cadenceOf(fee))}
        {const share = $derived(feeShare(fee))}
        {const gaps = $derived(gapLines(fee, today))}
        {const note = $derived(notice(fee, today))}
        {const compared = $derived(compare(fee))}
        {const lead = $derived(
          fee.coverage.days ? dayCount({ from: fee.from, to: fee.coverage.days.from }) - 1 : 0
        )}
        <li class="grid gap-3.5 py-5 first:pt-0 last:pb-0">
          <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div class="flex min-w-0 items-center gap-2.5">
              <span aria-hidden="true" class="inline-flex">
                <ProviderMark id={fee.cli} size={20} />
              </span>
              <div class="min-w-0">
                <h3 class="text-body font-semibold wrap-anywhere">{fee.label}</h3>
                <p class="text-caption text-content-secondary">
                  {fee.provider} · {every ? CADENCES[every] + ' · ' : ''}{spanText(
                    fee,
                    today
                  )}{fee.connected ? '' : ' · Not connected now'}
                </p>
              </div>
            </div>
            <div class="flex flex-wrap gap-1">
              {#if !fee.coverage.running && fee.connected && !followed(fee)}
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={busy || !!draft}
                  aria-label={'Add the next period for ' + fee.label}
                  onclick={() => open(nextPeriod(fee))}
                >
                  Add next period
                </Button>
              {/if}
              <Button
                size="sm"
                variant="quiet"
                disabled={busy || !!draft}
                aria-label={`Change the ${fee.label} fee for ${spanText(fee, today)}`}
                onclick={() =>
                  open({
                    id: fee.id,
                    account: fee.account,
                    usd: fee.usd,
                    from: fee.from,
                    to: fee.to
                  })}
              >
                Change
              </Button>
            </div>
          </div>
          <dl class="figures grid gap-x-7 gap-y-3">
            <div>
              <dt class="text-caption text-content-secondary">You paid</dt>
              <dd class="text-heading font-semibold">{usdWords(fee.usd)}</dd>
              {#if compared && share !== null && share < fee.usd}
                <dd class="text-caption text-content-secondary">
                  {usdWords(share)} for these days
                </dd>
              {/if}
            </div>
            <div>
              <dt class="text-caption text-content-secondary">At API prices</dt>
              <dd class="text-heading font-semibold">{estimateWords(fee)}</dd>
              {#if fee.estimate?.requests}
                <dd class="text-caption text-content-secondary">
                  {requestWords(fee.estimate)}
                </dd>
              {/if}
            </div>
            <div>
              <dt class="text-caption text-content-secondary">Against your fee</dt>
              <dd class="text-heading font-semibold">{multipleWords(fee)}</dd>
            </div>
          </dl>
          <div class="grid gap-1.5">
            <!-- The line under it says how many. -->
            <div
              class="bg-surface-sunken flex h-1.5 overflow-hidden rounded-full"
              aria-hidden="true"
            >
              {#if fee.coverage.days}
                <span
                  class="bg-accent rounded-full"
                  style:margin-inline-start={(lead / fee.coverage.total) * 100 + '%'}
                  style:inline-size={(dayCount(fee.coverage.days) / fee.coverage.total) * 100 + '%'}
                ></span>
              {/if}
            </div>
            <div class="text-caption text-content-secondary flex min-h-6 items-center gap-1">
              <p>{daysWords(fee)} {compared ? 'compared' : 'on record'}</p>
              {#if gaps.length}
                <InfoTip
                  label={`What is left out for ${fee.label}, ${spanText(fee, today)}`}
                  lines={gaps}
                />
              {/if}
            </div>
          </div>
          {#if note}<p class="text-small text-content-secondary">{note}</p>{/if}
        </li>
      {/each}
    </ul>
    <p class="text-caption text-content-secondary">{WHOSE_WORK}</p>
  {:else if report && !draft}
    <p class="text-body text-content-secondary">
      {report.accounts.length
        ? 'No fees yet. Add what you paid and the days it covers.'
        : 'Connect an AI plan to add its fee.'}
    </p>
  {:else if !report && !failed}
    <p class="text-body text-content-secondary" role="status">Loading your fees…</p>
  {/if}
</section>

{#if removing && report}
  <Confirm
    title={`Remove the ${removing.label} fee for ${spanText(removing, report.today)}? This cannot be undone.`}
    confirm="Remove fee"
    {busy}
    onconfirm={remove}
    oncancel={() => (removing = undefined)}
  />
{/if}

<style>
  /* The card's own width picks the columns, since the sidebar's width varies. */
  .value {
    container-type: inline-size;
  }
  .figures,
  .inputs {
    grid-template-columns: minmax(0, 1fr);
  }
  @container (width >= 34rem) {
    .inputs {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .figures {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
</style>
