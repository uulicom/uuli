<script lang="ts">
  import { READ_FAILED, send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "Let Uuli see the window when you ask": an ask from the pill takes one picture of the window
   * in front, or of the part of the screen the user marked. Off until they turn it on, here or
   * the first time the pill asks.
   * docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
   */
  let checked = $state(false);
  let failed = $state(false);

  $effect(() => {
    void fetch('/api/pill')
      .then((r) => {
        if (!r.ok) throw new Error(`pill: ${r.status}`);
        return r.json();
      })
      .then((j: { on: boolean }) => {
        checked = j.on;
        failed = false;
      })
      .catch(() => (failed = true));
  });

  async function changed(on: boolean) {
    if (!(await runSave(() => send('/api/pill', 'POST', { on }), toast))) checked = !on;
  }
</script>

<div id="see-window" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
  <div class="min-w-0 flex-1">
    <div class="text-body font-medium">Let Uuli see the window when you ask</div>
    <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
      {#if failed}
        {READ_FAILED}
      {:else}
        When you ask from the pill over another app, Uuli takes one picture of the window in front,
        or of the part you mark. It covers detected secrets and sends the picture to your AI once.
        The chat uses a description of the picture. The request and answer stay in your chat
        history. Uuli discards the picture and skips password apps. macOS asks for Screen Recording
        the first time.
      {/if}
    </div>
  </div>
  <Toggle
    bind:checked
    disabled={failed}
    label="Let Uuli see the window when you ask"
    onchange={changed}
  />
</div>
