<script lang="ts">
  import { onMount } from 'svelte';
  import { send } from '../api.ts';
  import Toggle from '../ui/Toggle.svelte';
  let enabled = $state(true);
  let busy = $state(true);
  let failed = $state(false);
  async function update(next?: boolean) {
    busy = true;
    failed = false;
    try {
      const response =
        next === undefined
          ? await (async () => {
              const r = await fetch('/api/runtime');
              if (!r.ok) throw Error();
              return r.json();
            })()
          : await send<{ background: boolean }>('/api/runtime', 'POST', { background: next });
      enabled = response.background;
    } catch {
      if (next !== undefined) enabled = !next;
      failed = true;
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void update();
  });
</script>

<section class="card flex items-center gap-4 p-4">
  <div class="min-w-0 flex-1">
    <h2 class="text-body font-semibold">Keep Uuli running on close</h2>
    <p id="background-hint" class="text-small text-content-secondary mt-1">
      Close the window and keep your chats, terminals, previews and phone connection running.
    </p>
    {#if failed}<p class="text-small text-status-danger-label" role="alert">
        Couldn’t verify this setting. <button class="underline" onclick={() => update()}>
          Check again
        </button>
      </p>{/if}
  </div>
  <Toggle
    label="Keep Uuli running on close"
    describedBy="background-hint"
    bind:checked={enabled}
    disabled={busy}
    onchange={(v) => update(v)}
  />
</section>
