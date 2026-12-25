<script lang="ts">
  import PillSees from './PillSees.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { hud, startHud } from './hud.svelte.ts';
</script>

<section class="card divide-border-subtle divide-y">
  {#if '__TAURI_INTERNALS__' in globalThis}
    <div id="floating-hud" tabindex="-1" class="flex items-center gap-4 p-4">
      <div class="min-w-0 flex-1">
        <h2 class="text-body font-semibold">Floating HUD</h2>
        <p id="hud-hint" class="text-small text-content-secondary mt-1">
          Ask Uuli, dictate or review chat activity over other windows.
        </p>
      </div>
      <Toggle
        bind:checked={hud.enabled}
        label="Floating HUD"
        describedBy="hud-hint"
        disabled={hud.busy}
        onchange={(on) => void startHud(on)}
      />
    </div>
    {#if hud.enabled}
      <PillSees />
      <div class="flex items-center gap-4 p-4">
        {#if hud.portal}
          <div class="min-w-0 flex-1">
            <h3 class="font-semibold">HUD shortcuts</h3>
            <p class="text-small text-content-secondary">
              Choose shortcuts for this session if your desktop supports them.
            </p>
          </div>
          <button
            class="text-accent-label"
            disabled={hud.busy}
            onclick={() => void startHud(true, false, true)}
          >
            Set up shortcuts
          </button>
        {:else}
          <div class="min-w-0 flex-1">
            <h3 class="font-semibold">Dictate with Ctrl + Alt + D</h3>
            <p class="text-small text-content-secondary">
              Press once to start and again to finish. {platform.os === 'win32'
                ? 'Uuli pastes into the original text field when it can verify it.'
                : 'Copy the transcript from the HUD.'}
            </p>
          </div>
          <Toggle
            bind:checked={hud.keys}
            label="Dictation shortcut"
            disabled={hud.busy}
            onchange={(on) => void startHud(true, on)}
          />
        {/if}
      </div>
    {/if}
    {#if hud.notice}<p role="status" class="text-small p-4">{hud.notice}</p>{/if}
  {/if}
</section>
