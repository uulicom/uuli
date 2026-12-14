<script lang="ts">
  import { onMount } from 'svelte';
  type Status = { ready: boolean; bytes: number; total: number };
  let download = $state<Status | null>(null);
  let failed = $state(false);
  let running = false;
  let timer: ReturnType<typeof setInterval>;
  async function refresh() {
    const response = await fetch('/api/models');
    if (response.ok) download = await response.json();
  }
  async function start() {
    if (running) return;
    failed = false;
    running = true;
    try {
      await refresh();
      if (!download || download.ready) return;
      timer = setInterval(() => void refresh().catch(() => {}), 1000);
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
    const retry = () => {
      if (failed) void start();
    };
    window.addEventListener('online', retry);
    return () => {
      clearInterval(timer);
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
      Preparing local search ({Math.floor(download.bytes / 1000000)} of {Math.ceil(
        download.total / 1000000
      )} MB). Voice, dictation and reactions download when used. Your data stays on this Mac.
    {/if}
  </aside>
{/if}
