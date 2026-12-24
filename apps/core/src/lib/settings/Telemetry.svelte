<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import type { sharingStatus } from '#lib/server/telemetry.ts';
  type Sharing = Awaited<ReturnType<typeof sharingStatus>>;
  let status = $state<Sharing>();
  let busy = $state(false);
  let error = $state('');
  let inspecting = $state(false);
  let copied = $state(false);
  let raw = $state(false);
  async function copy() {
    if (!status?.last) return;
    try {
      await navigator.clipboard.writeText(status.last);
      copied = true;
    } catch {
      error = 'Select the report text to copy it.';
    }
  }

  async function refresh() {
    error = '';
    try {
      status = await get<Sharing>('/api/telemetry');
    } catch {
      error = 'Couldn’t check sharing. Try again.';
    }
  }
  onMount(() => {
    void refresh();
    function counted() {
      if (status) status.daily.today = true;
    }
    window.addEventListener('daily-counted', counted);
    return () => window.removeEventListener('daily-counted', counted);
  });
  async function save(enabled: boolean, performance: boolean) {
    busy = true;
    error = '';
    try {
      status = await send<Sharing>('/api/telemetry', 'POST', { enabled, performance });
    } catch {
      await refresh();
      error = 'Couldn’t save that change. Try again.';
    } finally {
      busy = false;
    }
  }
  async function saveDaily(daily: boolean) {
    busy = true;
    error = '';
    try {
      status = await send<Sharing>('/api/telemetry', 'POST', { daily });
      window.dispatchEvent(new Event('daily-choice'));
    } catch {
      error = 'Couldn’t save that change. Try again.';
    } finally {
      busy = false;
    }
  }
  async function inspect() {
    if (!inspecting) await refresh();
    inspecting = !inspecting;
    copied = false;
    raw = false;
  }
</script>

<div class="card grid min-w-0 gap-3 p-4">
  {#if status}
    {#if status.daily.mode !== 'off'}
      <div class="flex items-start justify-between gap-4">
        <div>
          <h3 class="text-body font-semibold">Daily active count</h3>
          <p id="daily-detail" class="text-small text-content-secondary mt-1 max-w-[40rem]">
            Count this installation once each day you use Uuli. No device ID or content is sent.
            {#if status.daily.mode === 'live'}Uuli verifies the app version, build and platform.{/if}
            {#if status.daily.mode === 'preview'}Dev tests the verification work locally. Nothing is
              sent. {status.daily.today ? 'Counted today.' : 'No count today.'}{/if}
          </p>
        </div>
        <Toggle
          label="Daily active count"
          describedBy="daily-detail"
          checked={status.daily.enabled}
          disabled={busy || (status.privateMode && !status.daily.enabled)}
          onchange={saveDaily}
        />
      </div>
    {/if}
    <div class="flex items-start justify-between gap-4">
      <div>
        <h3 class="text-body font-semibold">Share anonymous telemetry</h3>
        <p id="sharing-note" class="text-small text-content-secondary mt-1 max-w-[40rem]">
          Automatically send Uuli error codes, timings and device details when the app or an AI run
          fails. Reports exclude your name, chats, files and paths.
        </p>
      </div>
      <Toggle
        checked={status.enabled}
        disabled={busy || (status.privateMode && !status.enabled)}
        label="Share anonymous telemetry"
        describedBy="sharing-note"
        onchange={(value) => save(value, false)}
      />
    </div>
    {#if status.enabled}
      <div class="bg-surface-inset rounded-10 flex items-start justify-between gap-4 p-3">
        <div>
          <h4 class="text-body font-medium">Also share slowdowns and reliability metrics</h4>
          <p id="performance-note" class="text-small text-content-secondary mt-1">
            Send timing summaries and Reveal outcomes (including AI fallback) every 15 minutes while
            Uuli is idle.
          </p>
        </div>
        <Toggle
          checked={status.performance}
          disabled={busy || status.privateMode}
          label="Also share slowdowns and reliability metrics"
          describedBy="performance-note"
          onchange={(value) => save(true, value)}
        />
      </div>
    {/if}
    {#if status.privateMode || !status.available}
      <p class="text-small text-content-secondary flex items-center gap-2">
        <Icon name="shield" size={15} />
        {status.privateMode
          ? 'Sharing is paused in Private mode.'
          : 'This build keeps all reports on this device.'}
      </p>
    {/if}
    <div class="flex flex-wrap items-center gap-3">
      <Button size="sm" variant="secondary" onclick={inspect} aria-expanded={inspecting}>
        {inspecting ? 'Hide report' : 'View last report sent'}
      </Button>
      <a
        class="text-small text-accent-label inline-flex items-center gap-1 hover:underline"
        href="/settings#left"
      >
        What left this {platform.words.computer}<Icon name="arrow-right" size={14} />
      </a>
    </div>
    {#if status.references?.length}
      <details class="text-small text-content-secondary">
        <summary class="cursor-pointer">Recent error references</summary>
        <ul class="mt-2 grid gap-1">
          {#each status.references as item}
            <li class="flex flex-wrap items-center justify-between gap-2">
              <span>{new Date(item.at).toLocaleString()} · {item.event}</span>
              <code class="copyable">ref: {item.reference}</code>
            </li>
          {/each}
        </ul>
      </details>
    {/if}
    {#if inspecting}
      {#if status.last}
        <div class="rounded-10 bg-surface-inset grid gap-1 p-3">
          <div class="flex items-center justify-between">
            <h4 class="text-small font-medium">Last report sent</h4>
            <div class="flex items-center gap-1">
              <Button variant="quiet" size="sm" onclick={() => (raw = !raw)}>
                {raw ? 'Format JSON' : 'Show raw'}
              </Button>
              <Button variant="quiet" size="sm" onclick={copy}>
                <Icon name="copy" size={14} />{copied ? 'Copied' : 'Copy JSON'}
              </Button>
            </div>
          </div>
          <pre
            class="copyable text-small max-h-64 overflow-auto wrap-anywhere whitespace-pre-wrap">{raw
              ? status.last
              : JSON.stringify(JSON.parse(status.last), null, 2)}</pre>
        </div>
      {:else}
        <p role="status" class="text-small text-content-secondary">
          No report has been sent from this device.
        </p>
      {/if}
    {/if}
  {:else if !error}
    <p role="status" class="text-small text-content-muted">Checking sharing…</p>
  {/if}
  {#if error}<div role="alert" class="text-small text-content-secondary flex items-center gap-2">
      {error}<Button variant="quiet" size="sm" onclick={refresh}>Retry</Button>
    </div>{/if}
</div>
