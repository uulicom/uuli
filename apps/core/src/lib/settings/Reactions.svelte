<script lang="ts">
  import { api, READ_FAILED } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "Uuli reacts to your messages": one emoji on what you send in a chat, picked on this computer,
   * never sent anywhere. On unless turned off; saves at once. When the reaction model is not on
   * this computer, the row says so and the switch shows off and cannot be pressed, since Uuli does
   * not react; the stored choice is left as it is, so the model arriving later brings the switch
   * back as the user left it.
   */
  let checked = $state(true);
  let present = $state(true);
  let failed = $state(false);

  $effect(() => {
    void fetch('/api/reactions')
      .then((r) => {
        if (!r.ok) throw new Error(`reactions: ${r.status}`);
        return r.json();
      })
      .then((j: { on: boolean; present: boolean }) => {
        checked = j.on;
        present = j.present;
      })
      .catch(() => (failed = true));
  });

  /** The switch goes back when the core refuses it, so it never shows what is not saved. */
  async function changed(on: boolean) {
    if (!(await runSave(() => api.setReactions(on), toast))) checked = !on;
  }
</script>

<div class="card flex items-center gap-4 px-4 py-3">
  <div class="min-w-0 flex-1">
    <div class="text-body font-medium">Uuli reacts to your messages</div>
    <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
      {#if failed}
        {READ_FAILED}
      {:else if present}
        Now and then, an emoji on what you send: 🎉 for good news, 😔 for hard news, 🤔 for a
        question worth thinking about. Picked on this computer. Click one to take it back.
      {:else}
        The reaction model is not on this computer yet, so Uuli does not react.
      {/if}
    </div>
  </div>
  {#if present}
    <Toggle
      bind:checked
      disabled={failed}
      label="Uuli reacts to your messages"
      onchange={changed}
    />
  {:else}
    <Toggle checked={false} disabled label="Uuli reacts to your messages" />
  {/if}
</div>
