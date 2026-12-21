<script lang="ts">
  import type { AgentCli } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { READ_FAILED, send } from '#lib/api.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { AI_NAME, ownSetupLine, type OwnSetupRead } from './words.ts';

  /**
   * Whether Uuli's calls load the AI app's own setup (its hooks and plugins), a row under Your
   * AI's tools. Off by default. The user's own instructions and memory never load (`callEnv`),
   * whatever this says. Uuli reads what the installed app can leave out at server start; until that read lands the switch waits, asking again once a second, and after
   * `MAX_ASKS` it says the screen could not read it rather than leaving the row checking for ever.
   * A read the server says failed has its own line (`ownSetupLine`).
   */
  type OwnSetup = { cli: AgentCli; on: boolean } & OwnSetupRead;

  const MAX_ASKS = 15;
  const TITLE = "Let Uuli's calls use your AI app's own setup";

  let setup = $state<OwnSetup | null>(null);
  let checked = $state(false);
  let asks = $state(0);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function ask() {
    asks += 1;
    let again: boolean;
    try {
      const j = (await (await fetch('/api/agent-tools')).json()) as { ownSetup: OwnSetup | null };
      setup = j.ownSetup;
      if (setup) checked = setup.on;
      again = setup?.available === null;
    } catch {
      // Asked again, as a read still running is; a row never shown stays hidden.
      again = true;
    }
    if (again && asks < MAX_ASKS) timer = setTimeout(ask, 1000);
  }

  onMount(() => {
    void ask();
    return () => clearTimeout(timer);
  });

  /** After the last ask, a read that never landed is one this screen could not make. */
  const gaveUp = $derived(setup?.available === null && asks >= MAX_ASKS);

  /** A refused save says so, and the switch goes back to what is stored. */
  async function changed(on: boolean) {
    const saved = await runSave(() => send('/api/agent-tools', 'POST', { ownSetup: on }), toast);
    if (!saved) checked = !on;
  }
</script>

{#if setup && setup.cli !== 'grok' && setup.cli !== 'agy' && setup.cli !== 'ollama' && setup.cli !== 'lmstudio'}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">{TITLE}</div>
      <div class="text-content-muted text-small mt-0.5 max-w-[34rem]" aria-live="polite">
        {gaveUp ? READ_FAILED : ownSetupLine({ ...setup, app: AI_NAME[setup.cli] })}
        {#if !gaveUp && setup.available === true && setup.cli === 'claude'}
          Your own instructions and memory in it never load, so how you set it up for your own work
          does not change how Uuli talks to you.
        {/if}
      </div>
      {#if setup.available === true && setup.cli === 'codex'}
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          Codex's own instructions file still loads: Codex has no way to leave it out.
        </div>
      {/if}
    </div>
    <Toggle bind:checked label={TITLE} disabled={setup.available !== true} onchange={changed} />
  </div>
{/if}
