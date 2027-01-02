<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { priceWords, type PriceStatus } from './cost.ts';

  /** The switch for downloading new API prices. Off until the user turns it on. */
  let { onupdated }: { onupdated: () => void } = $props();

  const PATH = '/api/usage/prices';
  let status = $state<PriceStatus>();
  let busy = $state(false);
  let error = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function show(next: PriceStatus) {
    const saved = next.last?.result === 'updated' && next.last.at !== status?.last?.at;
    const first = !status;
    status = next;
    clearTimeout(timer);
    if (next.checking && !closed) timer = setTimeout(load, 1000);
    if (saved && !first) onupdated();
  }
  async function load() {
    try {
      const next = await get<PriceStatus>(PATH);
      // A choice being saved answers with its own, newer status.
      if (!busy) show(next);
      error = '';
    } catch {
      error = 'Couldn’t load price updates.';
    }
  }
  async function save(on: boolean) {
    busy = true;
    error = '';
    try {
      show(await send<PriceStatus>(PATH, 'POST', { on }));
    } catch {
      await get<PriceStatus>(PATH).then(show, () => {});
      error = 'Couldn’t save that change. Try again.';
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void load();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  });
</script>

<section class="card grid gap-2 p-5 md:p-6" aria-label="Price updates">
  <div class="flex items-start justify-between gap-4">
    <div class="min-w-0">
      <h2 class="text-heading font-semibold">Keep API prices up to date</h2>
      <p id="price-updates-note" class="text-small text-content-secondary mt-1 max-w-[42rem]">
        Get new models and price changes without waiting for an app update. Uuli downloads one
        public price file, at most once a day. The request says nothing about you or your usage. Its
        host can see your IP address.
      </p>
    </div>
    {#if status}
      <Toggle
        bind:checked={() => status?.on ?? false, () => {}}
        label="Keep API prices up to date"
        describedBy="price-updates-note"
        disabled={busy || (!status.on && (!status.available || status.privateMode))}
        onchange={() => save(!status?.on)}
      />
    {/if}
  </div>
  {#if status}
    <p class="text-small text-content-secondary" role="status">{priceWords(status)}</p>
  {/if}
  {#if error}
    <p role="alert" class="text-small">
      {error}
      {#if !status}
        <button type="button" class="pressable text-accent-label" onclick={load}>Reload</button>
      {/if}
    </p>
  {/if}
</section>
