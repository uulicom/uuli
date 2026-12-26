<script lang="ts">
  import AskProvider from './AskProvider.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { READ_FAILED, send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import WindowInk from './WindowInk.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "Let Uuli see the window when you ask": an ask from the pill takes one picture of the window
   * in front, or of each full window the user marked. Included in Fully connected, or enabled here or from the HUD.
   * docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
   */
  let checked = $state(false);
  let mask = $state(true);
  let warm = $state(false);
  let busy = $state(false);
  async function privacy(key: 'mask' | 'warm', enabled: boolean) {
    busy = true;
    try {
      if (
        await runSave(
          () => send('/api/pill', 'POST', { action: 'picture-privacy', key, enabled }),
          toast
        )
      ) {
        if (key === 'mask') {
          mask = enabled;
          warm = false;
        } else warm = enabled;
      } else if (key === 'mask') mask = !enabled;
      else warm = !enabled;
    } finally {
      busy = false;
    }
  }
  let failed = $state(false);

  $effect(() => {
    void fetch('/api/pill')
      .then((r) => {
        if (!r.ok) throw new Error(`pill: ${r.status}`);
        return r.json();
      })
      .then((j: { on: boolean; mask: boolean; warm: boolean }) => {
        checked = j.on;
        mask = j.mask;
        warm = j.warm;
        failed = false;
      })
      .catch(() => (failed = true));
  });

  async function changed(on: boolean) {
    if (!(await runSave(() => send('/api/pill', 'POST', { on }), toast))) checked = !on;
  }
</script>

<AskProvider />
<div id="see-window" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
  <div class="min-w-0 flex-1">
    <div class="text-body font-medium">Let Uuli see the window when you ask</div>
    <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
      {#if failed}
        {READ_FAILED}
      {:else if platform.os !== 'darwin'}
        Ask Uuli includes the front window. You can leave it out, choose another window or draw
        across up to six windows. Ask sends your marks and each full window to your AI, including
        covered areas. Hide private details first. Without a focused app, Ask shares visible apps on
        the current screen. {#if platform.os === 'linux'}Automatic capture and drawing require the
          Uuli GNOME extension. The window picker supports X11 apps.{/if}
      {:else}
        When you ask from the pill, Uuli uses the front window or, when none is focused, the current
        screen. Drawing instead includes each full window you touch, even parts behind another
        window. Hide private details before asking. Uuli skips known password apps and sends each
        picture to your AI once, then discards it. Chat uses a description and keeps your request
        and answer. macOS asks for Screen Recording the first time.
      {/if}
    </div>
  </div>
  <Toggle
    bind:checked
    disabled={failed || busy}
    label="Let Uuli see the window when you ask"
    onchange={changed}
  />
</div>

{#if checked && !failed}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Hide sensitive text in screenshots</div>
      <div id="mask-help" class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        When off, your AI receives the screenshot as shown. When on, Uuli checks for sensitive text
        on this computer and covers what it detects. This can add 15–20 seconds to your first
        request, sometimes longer. Some details may still be visible.
      </div>
    </div>
    <Toggle
      bind:checked={mask}
      disabled={busy}
      label="Hide sensitive text in screenshots"
      describedBy="mask-help"
      onchange={(v) => privacy('mask', v)}
    />
  </div>
  {#if mask && platform.os === 'darwin'}
    <div class="flex items-center gap-4 ps-8 pe-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">Warm up text recognition</div>
        <div id="warm-help" class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          Speed up your first Ask Uuli screenshot by preparing text recognition in the background.
          This uses about 200 MB of extra memory during warmup, then the helper closes.
        </div>
      </div>
      <Toggle
        bind:checked={warm}
        disabled={busy}
        label="Warm up text recognition"
        describedBy="warm-help"
        onchange={(v) => privacy('warm', v)}
      />
    </div>
  {/if}
{/if}

{#if checked && platform.os === 'linux'}
  <div class="p-3"><WindowInk /></div>
{/if}
