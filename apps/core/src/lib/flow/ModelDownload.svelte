<script lang="ts">
  import { onMount } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  type Status = { ready: boolean; bytes: number; total: number };
  let download = $state<Status | null>(null);
  let failed = $state(false);
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setInterval>;
  async function refresh() {
    const response = await fetch('/api/models');
    if (!response.ok) throw Error();
    const status = await response.json();
    if (!stopped && running) download = status;
  }
  async function start() {
    if (running) return;
    failed = false;
    running = true;
    try {
      await refresh();
      if (stopped || !download) return;
      if (!download.ready) timer = setInterval(() => void refresh().catch(() => {}), 1000);
      const response = await fetch('/api/models', { method: 'POST' });
      if (!response.ok) throw Error();
      download = null;
    } catch {
      failed = true;
    } finally {
      clearInterval(timer);
      running = false;
    }
  }
  onMount(() => {
    void start();
    // Search may already be ready when a voice controls download was interrupted.
    const retry = () => void start();
    window.addEventListener('online', retry);
    return () => {
      clearInterval(timer);
      stopped = true;
      window.removeEventListener('online', retry);
    };
  });
</script>

{#if failed || (download && !download.ready)}
  <aside
    class="bg-surface-card text-content-primary text-small fixed inset-x-4 bottom-4 z-50 mx-auto w-fit max-w-md rounded-12 px-4 py-3 shadow-md"
    role="status"
  >
    {#if failed}
      Local search needs a download. Check your connection and available space.
      <button class="font-semibold underline" onclick={start}>Retry</button>
    {:else if download}
      <div class="flex items-center justify-between gap-4 font-semibold">
        {download.bytes >= download.total ? 'Verifying local search' : 'Downloading local search'}
        <span class="text-content-muted tabular-nums">
          {Math.round(download.bytes / 1000000)} of {Math.round(download.total / 1000000)} MB
        </span>
      </div>
      <progress
        class="my-2 block h-1.5 w-full accent-accent-label"
        aria-label="Local search download"
        value={download.bytes}
        max={download.total}
      ></progress>
      If you use default dictation, Uuli downloads Parakeet V2 (661 MB) in the background after search.
      {#if platform.macDesktop}
        Voice controls also download in the background (320 MB).
      {/if}
      Your files stay on this computer.
    {/if}
  </aside>
{/if}
