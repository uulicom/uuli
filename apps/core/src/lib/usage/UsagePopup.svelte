<script lang="ts" module>
  import type { ProviderLimits, UsageReport } from './glance.ts';

  // The last answers, so the popup opens with something to read while it asks again.
  const last = $state<{ limits?: ProviderLimits[]; report?: UsageReport }>({});
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cubicOut, quadIn } from 'svelte/easing';
  import { Tween } from 'svelte/motion';
  import { ms, still } from '#lib/ui/motion.ts';
  import { get } from '#lib/api.ts';
  import ProviderMark from '#lib/chats/ProviderMark.svelte';
  import { acpMark, marks, type ProviderMarkId } from '#lib/chats/provider-marks.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import {
    countdown,
    keepExpired,
    limitRows,
    LOW,
    nextExpiry,
    partial,
    PERIOD_KEY,
    PERIODS,
    savedPeriod,
    savedTab,
    savePreference,
    TAB_KEY,
    tokenRows,
    type TokenCount,
    type TokenRow,
    type UsagePeriod,
    type UsageTab
  } from './glance.ts';

  /**
   * Usage at a glance, beside its sidebar icon. The icon stays a plain link to the page. Resting
   * the pointer on it, or reaching it with the keyboard, opens this; Tab then moves into it.
   */
  let { children }: { children: Snippet<[{ open: boolean; id: string }]> } = $props();

  const id = $props.id();
  const compact = new Intl.NumberFormat(undefined, {
    notation: 'compact',
    maximumFractionDigits: 1
  });
  const whole = new Intl.NumberFormat();

  let root = $state<HTMLElement>();
  let open = $state(false);
  let tab = $state<UsageTab>(savedTab());
  let displayed = $state<UsageTab>('limits');
  const reveal = new Tween(1);
  let period = $state<UsagePeriod>(savedPeriod());
  let now = $state(Date.now());
  let failed = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A press goes to the page. The popup stays away until the pointer leaves and comes back.
  let pressed = false;
  let pinned = false;

  function pin() {
    clearTimeout(timer);
    pinned = true;
  }
  function pointerDown(e: PointerEvent) {
    if (!open || !(e.target instanceof Element)) return;
    if (!root?.contains(e.target)) hide();
    // Keep the popup through focus changes, even when pressing the selected option.
    else if (e.target.closest('[role="radio"]')) pin();
  }

  const limits = $derived(last.limits && limitRows(last.limits, now));
  const tokens = $derived(last.report?.period === period ? tokenRows(last.report) : undefined);
  const incomplete = $derived(
    tokens?.all &&
      [tokens.all, ...tokens.rows].some((row) =>
        [row.total, row.input, row.output, row.cacheRead, row.cacheWrite].some((c) =>
          partial(c, row.requests)
        )
      )
  );

  function show(delay = 0) {
    clearTimeout(timer);
    if (open) return;
    timer = setTimeout(() => {
      // The page may have changed the period since.
      period = savedPeriod();
      tab = savedTab();
      displayed = tab;
      void reveal.set(1, { duration: 0 });
      now = Date.now();
      open = true;
    }, delay);
  }
  function hide(delay = 0) {
    clearTimeout(timer);
    pinned = false;
    if (delay) timer = setTimeout(() => (open = false), delay);
    else open = false;
  }
  const focusInside = () => !!root?.contains(document.activeElement);

  function enter(e: PointerEvent) {
    if (e.pointerType !== 'touch' && !pressed) show(120);
  }
  function leave() {
    pressed = false;
    // Keyboard focus inside keeps it open.
    if (pinned || root?.querySelector(':focus-visible')) clearTimeout(timer);
    else hide(200);
  }
  function focusIn(e: FocusEvent) {
    if (!pressed && e.target instanceof Element && e.target.matches(':focus-visible')) show();
  }
  function focusOut(e: FocusEvent) {
    const next = e.relatedTarget;
    if (next instanceof Node && root?.contains(next)) return;
    if (pinned && !next) return;
    if (pinned || !root?.matches(':hover')) hide();
  }
  function click(e: MouseEvent) {
    const link = e.target instanceof Element && e.target.closest('a');
    if (!link) return;
    // The popup's own link goes away with it, so the pointer is no longer here.
    pressed = !link.closest('[role="dialog"]') && link.matches(':hover');
    hide();
  }
  function key(e: KeyboardEvent) {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    dismiss();
  }
  function dismiss() {
    const back = focusInside();
    hide();
    if (!back) return;
    // Focus comes back to the icon without opening the popup again.
    pressed = true;
    root?.querySelector<HTMLElement>('a')?.focus();
    pressed = false;
  }

  async function pickTab(next: UsageTab) {
    pin();
    if (next === tab) return;
    tab = next;
    savePreference(TAB_KEY, next);

    // Fetch immediately, but swap the rows only when the old view has folded away.
    if (next !== displayed && !still) {
      await reveal.set(0, { duration: ms(110), easing: quadIn });
      if (!open || tab !== next) return;
    }
    displayed = next;
    void reveal.set(1, { duration: ms(180), easing: cubicOut });
  }
  function pickPeriod(next: UsagePeriod) {
    pin();
    period = next;
    savePreference(PERIOD_KEY, next);
  }

  $effect(() => () => clearTimeout(timer));
  $effect(() => {
    if (!open) return;
    const wanted = tab;
    const range = period;
    const request = new AbortController();
    const { signal } = request;
    failed = false;
    async function load() {
      now = Date.now();
      try {
        if (wanted === 'limits') {
          const data = await get<{ plans: ProviderLimits[] }>('/api/usage/summary', signal);
          if (!signal.aborted) last.limits = keepExpired(last.limits, data.plans, Date.now());
        } else {
          const data = await get<UsageReport>('/api/usage?period=' + range, signal);
          if (!signal.aborted) last.report = data;
        }
        if (!signal.aborted) failed = false;
      } catch {
        if (!signal.aborted) failed = true;
      }
    }
    void load();
    const again = setInterval(load, 60_000);
    return () => {
      request.abort();
      clearInterval(again);
    };
  });
  // Redraw the moment a reading expires, not at the next load.
  $effect(() => {
    const at = open && last.limits ? nextExpiry(last.limits, now) : undefined;
    if (!at) return;
    const redraw = setTimeout(
      () => (now = Date.now()),
      Math.min(Math.max(at - Date.now(), 0) + 1, 2 ** 31 - 1)
    );
    return () => clearTimeout(redraw);
  });
</script>

<svelte:window
  onpointerdowncapture={pointerDown}
  onkeydowncapture={key}
  onstorage={(e) => {
    if (e.key === PERIOD_KEY) period = savedPeriod();
  }}
/>

{#snippet count(c: TokenCount, requests: number, style = '')}
  {const some = $derived(
    partial(c, requests)
      ? ', from ' + whole.format(c.from) + ' of ' + whole.format(requests) + ' requests'
      : ''
  )}
  <td
    class="figure py-1.5 text-end align-top font-mono whitespace-nowrap {style}"
    title={c.sum === null ? 'Not reported' : whole.format(c.sum) + some}
  >
    {#if c.sum === null}<span aria-hidden="true">–</span><span class="sr-only">Not reported</span>
    {:else}{compact.format(c.sum)}{#if some}<span class="sr-only">{some}</span>{/if}{/if}
  </td>
{/snippet}
{#snippet coverage(row: TokenRow)}
  {#if partial(row.total, row.requests)}
    <!-- This line wraps before the figures run out of room. -->
    <span class="text-caption text-content-secondary block font-normal whitespace-normal">
      {whole.format(row.total.from)} of {whole.format(row.requests)} counted
    </span>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div
  bind:this={root}
  class="relative"
  onpointerenter={enter}
  onpointerleave={leave}
  onfocusin={focusIn}
  onfocusout={focusOut}
  onclick={click}
>
  {@render children({ open, id })}
  {#if open}
    <!-- The padding joins the icon to the popup, so the pointer can cross without closing it. The
      attribute makes a native preview leave room, since those sit above the page (web-preview.ts). -->
    <div data-bits-floating-content-wrapper class="absolute start-full bottom-0 z-50 ps-2">
      <div
        {id}
        role="dialog"
        aria-label="Usage at a glance"
        style:grid-template-rows={`max-content minmax(0, ${reveal.current}fr) max-content`}
        class="popup border-border-control bg-surface-card text-content-primary shadow-3 text-small grid content-end gap-3 rounded-14 border p-3.5"
      >
        <div class="border-border-subtle flex items-center justify-between border-b pb-2">
          <a href="/usage?tab={tab}" class="pressable text-accent-label rounded-6 font-medium">
            View full usage
          </a>
          <button
            type="button"
            aria-label="Close usage"
            onclick={dismiss}
            class="pressable text-content-secondary hover:bg-surface-inset grid size-7 place-items-center rounded-8"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div
          class="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain"
          style:opacity={reveal.current}
          style:overflow={reveal.current < 1 ? 'hidden' : undefined}
        >
          {#if displayed === 'limits'}
            {#if limits?.rows.length}
              <ul class="scroll grid min-h-0 gap-3 overflow-y-auto tabular-nums">
                {#each limits.rows as row (row.id)}
                  <li class="provider grid items-start gap-x-3">
                    <span class="flex min-w-0 items-start gap-2 font-medium">
                      {#if Object.hasOwn(marks, row.cli)}<span
                          aria-hidden="true"
                          class="mt-px flex"
                        >
                          <ProviderMark id={row.cli as ProviderMarkId} size={15} />
                        </span>{/if}
                      <span class="grid min-w-0">
                        <span class="truncate" title={row.name}>{row.name}</span>
                        {#if row.signIn}<span
                            class="text-caption text-content-muted truncate font-normal"
                            title={row.signIn}
                          >
                            {row.signIn}
                          </span>{/if}
                        {#if row.limited}<span
                            class="bg-status-caution-surface text-status-caution-label text-caption justify-self-start rounded-full px-2"
                          >
                            Limited
                          </span>{/if}
                      </span>
                    </span>
                    <ul class="grid gap-1">
                      {#each row.windows as w (w.label)}
                        <li
                          class="window grid items-center gap-x-2 {w.left !== null && w.left <= LOW
                            ? 'text-status-caution-label'
                            : 'text-content-primary'}"
                        >
                          <span class="text-caption text-content-secondary">{w.label}</span>
                          {#if w.left === null}
                            <span
                              class="border-border-control h-1.5 rounded-full border border-dashed"
                              aria-hidden="true"
                            ></span>
                            <span class="expired text-caption text-content-secondary text-end">
                              Expired
                            </span>
                          {:else}
                            <span
                              class="bg-surface-inset h-1.5 overflow-hidden rounded-full"
                              aria-hidden="true"
                            >
                              <span
                                class="block h-full rounded-full {w.left <= LOW
                                  ? 'bg-status-caution'
                                  : 'bg-accent'}"
                                style:inline-size={w.left + '%'}
                              ></span>
                            </span>
                            <span class="text-end font-semibold">
                              {w.left}%<span class="sr-only"> left</span>
                            </span>
                            <span class="text-caption text-content-secondary text-end">
                              {#if w.resetsAt}<span class="sr-only">Resets in </span>{countdown(
                                  w.resetsAt,
                                  now
                                )}{:else}<span aria-hidden="true">–</span><span class="sr-only">
                                  Reset time not reported
                                </span>{/if}
                            </span>
                          {/if}
                        </li>
                      {/each}
                      {#if !row.windows.length}
                        <li class="text-caption text-content-secondary">No reading to show.</li>
                        <!-- The bars have room, so say why this AI is still last. -->
                      {:else if row.limited && row.room !== 0}
                        <li class="text-caption text-content-secondary">
                          Stopped by a limit not shown in these readings.
                        </li>
                      {/if}
                    </ul>
                  </li>
                {/each}
              </ul>
            {/if}
            {#if limits?.waiting.length}
              <p class="text-caption text-content-secondary">
                Waiting for a new reading: {limits.waiting
                  .map((row) => row.name + (row.signIn ? ' (' + row.signIn + ')' : ''))
                  .join(', ')}
              </p>
            {:else if limits && !limits.rows.length}
              <p class="text-content-secondary">
                None of your AIs has reported its limits lately. They appear here after your next
                request.
              </p>
            {/if}
          {:else if tokens?.all}
            <div class="scroll min-h-0 overflow-auto">
              <table class="w-full border-separate border-spacing-0 tabular-nums">
                <thead class="text-caption text-content-secondary">
                  <tr>
                    <th scope="col" class="text-start font-medium">Provider</th>
                    {#each ['Total', 'Input', 'Output', 'Cache read', 'Cache write'] as name}
                      <th scope="col" class="figure text-end font-medium">{name}</th>
                    {/each}
                  </tr>
                </thead>
                <tbody class="text-content-secondary">
                  {#each tokens.rows as row (row.name)}
                    {const mark = $derived(acpMark(row.name))}
                    <tr>
                      <th
                        scope="row"
                        class="text-content-primary py-1.5 text-start align-top font-medium"
                      >
                        <span class="flex items-start gap-1.5">
                          <!-- The name follows, so the icon is not read out. -->
                          <span aria-hidden="true" class="mt-px flex shrink-0">
                            {#if mark}<ProviderMark id={mark} size={15} />
                            {:else}<Icon name="plug" size={15} />{/if}
                          </span>
                          <span>{row.name}{@render coverage(row)}</span>
                        </span>
                      </th>
                      {@render count(row.total, row.requests, 'font-semibold text-content-primary')}
                      {@render count(row.input, row.requests)}
                      {@render count(row.output, row.requests)}
                      {@render count(row.cacheRead, row.requests)}
                      {@render count(row.cacheWrite, row.requests)}
                    </tr>
                  {/each}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" class="py-1.5 text-start font-semibold whitespace-nowrap">
                      All{@render coverage(tokens.all)}
                    </th>
                    {@render count(
                      tokens.all.total,
                      tokens.all.requests,
                      'font-semibold text-accent-label'
                    )}
                    {#each [tokens.all.input, tokens.all.output, tokens.all.cacheRead, tokens.all.cacheWrite] as c}
                      {@render count(c, tokens.all.requests, 'font-semibold text-content-primary')}
                    {/each}
                  </tr>
                </tfoot>
              </table>
            </div>
            <p class="text-caption text-content-muted">
              Input includes cached tokens.{#if incomplete}{' '}Each figure covers only the requests
                that reported it.{/if}
            </p>
          {:else if tokens}
            <p class="text-content-secondary">No AI requests in this period.</p>
          {/if}

          {#if failed && displayed === tab}
            <p role="alert" class="text-content-secondary">
              Couldn’t load usage. Uuli will try again in a minute.
            </p>
          {:else if displayed === 'limits' ? !limits : !tokens}
            <p role="status" class="text-content-secondary">Loading usage…</p>
          {/if}
        </div>

        <!-- On narrow windows the period wraps above the view switch. -->
        <div
          class="border-border-subtle flex shrink-0 flex-wrap-reverse items-center justify-between gap-2 border-t pt-2.5"
        >
          <Segmented
            label="Usage view"
            options={[
              { id: 'limits', label: 'Remaining' },
              { id: 'tokens', label: 'Tokens used' }
            ]}
            bind:value={() => tab, pickTab}
          />
          {#if displayed === 'tokens'}
            <Segmented
              label="Time period"
              options={PERIODS.map((p) => ({ id: p, label: p }))}
              bind:value={() => period, pickPeriod}
            />
          {/if}
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  /* Selecting a label must not move the neighbouring buttons. */
  .popup :global([role='radio']) {
    font-weight: 600;
  }
  .popup {
    inline-size: min(29rem, 100vw - 5rem);
    max-block-size: min(32rem, 100dvh - 5rem);
  }
  .figure {
    padding-inline-start: 0.875rem;
  }
  /* Below its full width the popup gives up the wider gaps before it scrolls sideways. */
  @media (max-width: 34rem) {
    .figure {
      padding-inline-start: 0.5rem;
    }
  }
  /* Fixed side columns keep every bar the same width, so lengths compare across AIs. */
  .provider {
    grid-template-columns: minmax(0, 7rem) minmax(0, 1fr);
  }
  .window {
    grid-template-columns: 3.1rem minmax(2rem, 1fr) 3rem 3.4rem;
  }
  .expired {
    grid-column: span 2;
  }
  .scroll {
    overscroll-behavior: contain;
  }
  @media (max-height: 480px) {
    .scroll {
      flex-shrink: 0;
    }
  }
  thead th {
    position: sticky;
    inset-block-start: 0;
    background: var(--color-surface-card);
    padding-block-end: 0.25rem;
    vertical-align: bottom;
  }
  /* Faint enough to guide the eye along a row without competing with the pinned totals. */
  tbody tr:nth-child(even) {
    background: color-mix(in srgb, var(--color-content-primary) 3%, transparent);
  }
  tfoot :is(th, td) {
    position: sticky;
    inset-block-end: 0;
    border-block-start: 1px solid var(--color-border-control);
    background: var(--color-surface-inset);
  }
  tfoot th {
    padding-inline-start: 0.5rem;
    border-start-start-radius: var(--radius-8);
    border-end-start-radius: var(--radius-8);
  }
  tbody th,
  thead th:first-child {
    padding-inline-start: 0.5rem;
  }
  /* Room for a coverage line, given up when the figures need it. */
  thead th:first-child {
    inline-size: 32%;
  }
  tfoot td:last-child {
    border-start-end-radius: var(--radius-8);
    border-end-end-radius: var(--radius-8);
  }
  tr > :last-child {
    padding-inline-end: 0.5rem;
  }
</style>
