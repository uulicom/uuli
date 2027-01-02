<script lang="ts">
  import Telemetry from './Telemetry.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { DAY_MS, HOUR_MS } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { get } from '#lib/api.ts';
  import { fieldValue } from '#lib/keepers/custom-due.ts';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import { changeDiagnostics, customRange, unavailable } from './diagnostic-export.ts';

  type History = { available: boolean; bytes: number; days: number; limit: number };
  let history = $state<History | null>();
  let busy = $state<'clear' | 'export' | null>(null);
  let generation = $state(0);
  let confirming = $state(false);
  let message = $state('');
  const options = [
    { id: 'day', label: 'Last 24 hours' },
    { id: 'week', label: 'Last 7 days' },
    { id: 'custom', label: 'Custom' }
  ] as const;
  let range = $state<'day' | 'week' | 'custom'>('day');
  let now = $state(Date.now());
  let start = $state(fieldValue(new Date(Date.now() - HOUR_MS)));
  let end = $state(fieldValue(new Date()));
  const custom = $derived(customRange(start, end, now, history?.days));

  $effect(() => {
    void range;
    void start;
    void end;
    message = '';
  });

  async function load() {
    history = await get<History>('/api/diagnostics').catch(() => null);
  }

  onMount(() => {
    void load();
    const timer = setInterval(() => (now = Date.now()), 30000);
    return () => clearInterval(timer);
  });

  async function save() {
    if (busy) return;
    now = Date.now();
    const selection = range === 'custom' ? custom : { range };
    if (!selection) return;
    busy = 'export';
    message = '';
    message = await changeDiagnostics({ action: 'export', ...selection });
    busy = null;
  }

  async function clear() {
    if (busy) return;
    busy = 'clear';
    message = await changeDiagnostics({ action: 'clear' });
    generation++;
    confirming = false;
    await load();
    busy = null;
  }

  function size(bytes: number) {
    if (bytes < 1000) return bytes === 1 ? '1 byte' : bytes + ' bytes';
    if (bytes < 1000000) return Math.round(bytes / 1000) + ' KB';
    return Number((bytes / 1000000).toFixed(1)) + ' MB';
  }
</script>

<section id="diagnostics" tabindex="-1" class="grid gap-3">
  <h2 class="text-heading font-semibold">Diagnostics</h2>
  {#key generation}<Telemetry />{/key}
  {#if history === undefined}
    <p class="text-small text-content-muted" role="status">Checking diagnostics…</p>
  {:else if !history?.available}
    <div class="card flex flex-wrap items-center justify-between gap-3 p-4">
      <p class="text-small text-content-secondary">{unavailable}</p>
      <Button size="sm" variant="secondary" onclick={load}>Retry</Button>
    </div>
  {:else}
    <div class="card divide-border-subtle divide-y">
      <div class="grid gap-4 p-4">
        <div>
          <h3 class="text-body font-semibold">Export a report</h3>
          <p class="text-small text-content-secondary mt-1 max-w-[40rem]">
            The ZIP shows which features ran, when they ran and what went wrong. It includes app and
            {platform.words.system} versions, timings and counts. It leaves out chat text, file contents,
            people’s names, paths and passwords.
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-body font-medium">Time range</span>
          <Segmented bind:value={range} options={[...options]} label="Time range" />
        </div>
        {#if range === 'custom'}
          {const min = $derived(fieldValue(new Date(now - history.days * DAY_MS)))}
          {const max = $derived(fieldValue(new Date(now)))}
          <div class="flex flex-wrap gap-3">
            <label class="text-small text-content-secondary grid min-w-0 flex-1 basis-52 gap-1.5">
              From
              <input
                type="datetime-local"
                bind:value={start}
                {min}
                {max}
                class="field h-8.5 min-w-0 px-2"
              />
            </label>
            <label class="text-small text-content-secondary grid min-w-0 flex-1 basis-52 gap-1.5">
              Through
              <input
                type="datetime-local"
                bind:value={end}
                {min}
                {max}
                class="field h-8.5 min-w-0 px-2"
              />
            </label>
          </div>
          {#if !custom}
            <p role="alert" class="text-small text-status-caution-label">
              Choose a start and end time in order within the last {history.days} days.
            </p>
          {/if}
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-small text-content-muted">
            {#if platform.os === 'win32'}
              Uuli saves the ZIP in Downloads. Windows may share or sync this folder. Uuli does not
              upload the report.
            {:else}
              Uuli saves the ZIP in Downloads. Exporting doesn’t send it.
            {/if}
          </p>
          <Button
            busy={busy === 'export'}
            disabled={!!busy || (range === 'custom' && !custom)}
            onclick={save}
          >
            Export diagnostics
          </Button>
        </div>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <h3 class="text-body font-medium">Local history</h3>
          <p class="text-small text-content-muted mt-0.5">
            {size(history.bytes)} of {size(history.limit)} used. Uuli keeps up to {history.days} days.
          </p>
        </div>
        <Button variant="danger" size="sm" disabled={!!busy} onclick={() => (confirming = true)}>
          Clear history…
        </Button>
      </div>
    </div>
  {/if}
  <p role="status" class="copyable text-small text-content-secondary empty:hidden wrap-anywhere">
    {message}
  </p>
</section>

{#if confirming}
  <Confirm
    title="Clear all diagnostic history for this profile?"
    confirm="Clear history"
    busy={busy === 'clear'}
    onconfirm={clear}
    oncancel={() => {
      if (!busy) confirming = false;
    }}
  >
    <p>
      This also clears queued reports and the local copy of the last report sent. Your chats, memory
      and reports saved in Downloads stay in place.
    </p>
  </Confirm>
{/if}
