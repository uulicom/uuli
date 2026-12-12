<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * Asks an older setup once whether a chat may change files (2026-12-07,
   * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md). Shown only once reads are on. Either
   * answer is saved, so it is never asked again; Settings, Your AI changes it later.
   */
  let show = $state(false);
  let busy = $state(false);

  $effect(() => {
    void fetch('/api/live-writes')
      .then((r) =>
        r.ok ? (r.json() as Promise<{ asked: boolean; picked: boolean; reads: boolean }>) : null
      )
      .then((j) => (show = !!j && !j.asked && j.picked && j.reads))
      .catch(() => {});
  });

  async function answer(on: boolean) {
    busy = true;
    if (await runSave(() => send('/api/live-writes', 'POST', { on }), toast)) show = false;
    busy = false;
  }
</script>

{#if show}
  <div
    class="card mx-auto mb-2 flex w-full max-w-[44rem] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
  >
    <p class="text-small min-w-0 flex-1">
      Uuli can now change files when you ask: in folders you add, what you ask for at once and
      anything else after your Apply, and in a repo you start a work session in. Everything has
      Undo.
    </p>
    <div class="flex shrink-0 gap-2">
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void answer(false)}>
        Not now
      </Button>
      <Button variant="secondary" size="sm" disabled={busy} onclick={() => void answer(true)}>
        Let Uuli change files
      </Button>
    </div>
  </div>
{/if}
