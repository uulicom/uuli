<script lang="ts">
  import ModelPicker from '#lib/chats/ModelPicker.svelte';
  import type { AgentChoice, DetectedAgent } from '@uuli/contract';
  import { api } from '#lib/api.ts';
  import { refreshWatch } from '#lib/shell/watch.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { answersWithGone } from './words.ts';

  /**
   * "Uuli answers with": the AI behind every request Uuli makes, or None. The choices are the logins
   * the page's one read found; the core saves only a login its own look finds.
   */
  let {
    agents,
    saved,
    savedLogin,
    onpick
  }: {
    agents: DetectedAgent[];
    saved: AgentChoice | undefined;
    /** The saved AI's login as the server labels it; set whenever `saved` is. */
    savedLogin: string | null;
    onpick?: () => void;
  } = $props();

  let checked = $state('');
  let switching = $state(false);
  let savingModel = $state(false);
  const w = $derived(platform.words);
  const NONE = 'none';
  const keyOf = (cli: string, dir: string) => `${cli}|${dir}`;

  const choices = $derived(
    agents.flatMap((a) =>
      a.profiles.map((p) => ({
        key: keyOf(a.cli, p.dir),
        label: `${a.label} · ${p.label}`,
        agent: { cli: a.cli, profileDir: p.dir }
      }))
    )
  );
  /** What is stored, as the start screen keys it; set at a press, put back if the save fails. */
  let stored = $derived(saved ? keyOf(saved.cli, saved.profileDir ?? '') : NONE);
  /** The stored AI is not among the choices: nothing is selected until the user picks. */
  const gone = $derived(stored !== NONE && !choices.some((c) => c.key === stored));

  async function pick(key: string, agent: Parameters<typeof api.setAgent>[0]) {
    if (switching || savingModel || (key === stored && (!agent || !platform.linuxDesktop))) return;
    switching = true;
    checked = '';
    if (platform.linuxDesktop && agent) {
      try {
        const result = await api.checkChatProfile(agent);
        if (!result.ok) {
          toast(result.message || 'Couldn’t verify this AI profile.');
          switching = false;
          return;
        }
        checked = key;
      } catch {
        toast('Couldn’t verify this login. Your AI selection hasn’t changed.');
        switching = false;
        return;
      }
      if (key === stored) {
        switching = false;
        window.dispatchEvent(new Event('uuli-chat-models'));
        return;
      }
    }
    const was = stored;
    stored = key;
    if (!(await runSave(() => api.setAgent(agent), toast))) stored = was;
    else {
      onpick?.();
      window.dispatchEvent(new Event('uuli-chat-models'));
      void refreshWatch();
    }
    switching = false;
  }
</script>

<div class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
  <div class="min-w-0 flex-1 basis-56">
    <div class="text-body font-medium">Uuli answers with</div>
    <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
      {#if platform.os === 'linux'}
        {#if choices.length}
          Choose a profile to check its login before saving. Select it again to recheck. Choose None
          to keep working locally without AI.
        {:else}
          Sign in to an installed AI client or start a local model, then choose its profile here.
        {/if}
      {:else}
        The default AI for chats, the panel, Make and the rest. With None, Uuli asks no AI. What it
        does on this {w.computer} keeps working.
      {/if}
    </div>
    {#if gone && saved && savedLogin}
      <div class="text-content-secondary text-small mt-0.5 max-w-[34rem]" aria-live="polite">
        {answersWithGone(w, saved.cli, savedLogin)}
      </div>
    {:else if !choices.length && platform.os !== 'linux'}
      <div class="text-content-secondary text-small mt-0.5 max-w-[34rem]">
        No AI found on this {w.computer} yet.
      </div>
    {/if}
  </div>
  <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Uuli answers with">
    {#each [...choices, { key: NONE, label: 'None', agent: null }] as c (c.key)}
      {const on = $derived(!gone && stored === c.key)}
      <button
        type="button"
        role="radio"
        disabled={switching || savingModel}
        aria-checked={on}
        onclick={() => pick(c.key, c.agent)}
        class="text-small pressable inline-flex h-7 items-center rounded-full border px-3 font-medium {on
          ? 'bg-surface-inset border-border-strong text-content-primary'
          : 'border-border-subtle text-content-secondary hover:text-content-primary hover:border-border-control'}"
      >
        {c.label}{#if on && checked === c.key}
          · Verified{/if}
      </button>
    {/each}
  </div>
</div>

{#if !gone && stored !== NONE && !switching}
  {#key stored}<ModelPicker defaults bind:saving={savingModel} />{/key}
{/if}
