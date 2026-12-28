<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import type { storageReport } from '#lib/server/storage.ts';
  let sizes = $state<Awaited<ReturnType<typeof storageReport>>>();
  let busy = $state(false);
  let confirm = $state(false);
  let message = $state('');
  const size = (n: number) =>
    new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
      n >= 1e9 ? n / 1e9 : n >= 1e6 ? n / 1e6 : n / 1e3
    ) + (n >= 1e9 ? ' GB' : n >= 1e6 ? ' MB' : ' KB');
  async function measure(optimize = false) {
    if (busy) return;
    busy = true;
    confirm = false;
    message = '';
    const before = sizes?.database;
    try {
      if (optimize) {
        const response = await fetch('/api/storage', {
          method: 'POST',
          headers: { 'x-uuli-optimize': 'confirmed' }
        });
        const { result } = await response.json();
        if (result === 'space') {
          message = 'Free some disk space before optimizing.';
          return;
        }
        if (result === 'busy') {
          message = 'Wait for active chats or storage work to finish, then try again.';
          return;
        }
        if (result !== 'done') throw Error();
      }
      const response = await fetch('/api/storage');
      if (!response.ok) throw Error();
      const next = await response.json();
      sizes = next;
      if (optimize && before !== undefined)
        message =
          before > next.database
            ? 'The database is ' + size(before - next.database) + ' smaller.'
            : 'Finished. The database did not shrink.';
    } catch {
      message = optimize
        ? 'Uuli could not finish checking storage. Check the size again.'
        : 'Uuli could not measure storage. Try again.';
    } finally {
      busy = false;
    }
  }
</script>

<section class="card flex flex-col gap-2 px-4 py-3" aria-labelledby="storage-title">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 id="storage-title" class="text-body font-medium">Storage on this device</h3>
    <Button variant="secondary" size="sm" disabled={busy} onclick={() => measure()}>
      {busy ? 'Working…' : sizes ? 'Refresh' : 'Check storage'}
    </Button>
  </div>
  {#if sizes}
    {@const s = sizes}
    <dl class="text-small flex flex-col gap-1 tabular-nums">
      {#each [['Database', s.database], ['Searchable passages', s.passages], ['App history', s.history], ['Memory events', s.events], ['Other database space', Math.max(0, s.database - s.history - s.passages - s.events)], ['Downloaded models', s.models], ['Chat media folder', s.media]] as [label, n], i}
        <div
          class="flex justify-between gap-2"
          class:ps-4={i > 0 && i < 5}
          class:text-content-muted={i > 0 && i < 5}
        >
          <dt>{label}</dt>
          <dd>{size(Number(n))}</dd>
        </div>
      {/each}
    </dl>
    <p class="text-content-muted text-small">
      {s.pieces.toLocaleString()} passages · {s.moments.toLocaleString()} moments · {s.nodes.toLocaleString()}
      connected records
    </p>
    <p class="text-content-muted text-small">
      Database sizes include indexes and reusable space. System logs and files saved elsewhere are
      excluded.
    </p>
    {#if confirm}
      <p class="text-small">
        Uuli will rebuild selected database tables to reclaim unused space. Your records stay
        intact. Uuli may pause for several minutes. Keep it open until this finishes.
      </p>
      <div class="flex gap-2">
        <Button variant="secondary" size="sm" onclick={() => (confirm = false)}>
          Cancel
        </Button><Button size="sm" onclick={() => measure(true)}>Optimize now</Button>
      </div>
    {:else}
      <div>
        <Button variant="secondary" size="sm" disabled={busy} onclick={() => (confirm = true)}>
          Optimize storage
        </Button>
      </div>
    {/if}
  {/if}
  <div role="status" class="text-small text-content-secondary">{message}</div>
</section>
