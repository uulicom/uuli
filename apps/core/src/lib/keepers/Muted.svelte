<script lang="ts">
  import { get, send } from '#lib/api.ts';
  import { LOOK } from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "Stop listing these?": after a few "Not for me" from one channel, group or sender, Uuli offers
   * to stop listing from there. Stop listing mutes the place, with Undo; Keep listing ends the
   * offer. The places already muted sit under it with List again.
   * docs/decisions/2026-12-11_not-for-me-teaches-where-to-stop-listing.md
   */
  interface Place {
    conversation: string;
    app: string | null;
    name: string;
    count?: number;
  }

  /** Changes when the list does, so the offers are read again after a "Not for me". */
  let { tick }: { tick: unknown } = $props();

  let offers = $state<Place[]>([]);
  let muted = $state<Place[]>([]);
  let busy = $state(false);

  async function load() {
    try {
      const r = await get<{ offers: Place[]; muted: Place[] }>('/api/keepers/muted');
      offers = r.offers;
      muted = r.muted;
    } catch {
      // The list still shows; the offer waits for the next read.
    }
  }

  $effect(() => {
    void tick;
    void load();
  });

  const say = (p: Place) => [p.app, p.name].filter(Boolean).join(' · ');

  async function answer(p: Place, action: 'mute' | 'unmute' | 'keep') {
    busy = true;
    const done = await runSave(
      () =>
        send<{ ok: boolean }>('/api/keepers/muted', 'POST', {
          app: p.app,
          conversation: p.conversation,
          action
        }),
      toast
    );
    busy = false;
    if (!done) return;
    await load();
    if (action === 'mute')
      toast(`Uuli will not list what comes from ${say(p)}.`, async () => {
        await send('/api/keepers/muted', 'POST', {
          app: p.app,
          conversation: p.conversation,
          action: 'unmute'
        });
        await load();
      });
    else if (action === 'unmute') toast(`Listing from ${say(p)} again.`);
  }
</script>

{#each offers as p (`${p.app} ${p.conversation}`)}
  <div
    class="bg-surface-sunken mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-10 px-3 py-2.5"
    role="group"
    aria-label="Stop listing from {say(p)}?"
  >
    <p class="text-small min-w-0 flex-1 basis-56">
      <span class="font-semibold">Stop listing from {say(p)}?</span>
      <span class="text-content-secondary">
        You said "Not for me" to {p.count} things from there.
      </span>
    </p>
    <div class="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-3 {LOOK.secondary}"
        disabled={busy}
        onclick={() => answer(p, 'mute')}
      >
        Stop listing
      </button>
      <button
        type="button"
        class="text-small pressable h-7 rounded-8 px-2.5 {LOOK.secondary}"
        disabled={busy}
        onclick={() => answer(p, 'keep')}
      >
        Keep listing
      </button>
    </div>
  </div>
{/each}

{#if muted.length}
  <p class="text-caption text-content-muted mt-3 flex flex-wrap items-center gap-x-1 gap-y-1">
    Not listing from:
    {#each muted as p (`${p.app} ${p.conversation}`)}
      <span class="bg-surface-inset flex items-center gap-1 rounded-full py-0.5 ps-2 pe-1">
        {say(p)}
        <button
          type="button"
          class="pressable hover:text-content-primary rounded-full px-1.5 font-medium"
          disabled={busy}
          onclick={() => answer(p, 'unmute')}
        >
          List again
        </button>
      </span>
    {/each}
  </p>
{/if}
