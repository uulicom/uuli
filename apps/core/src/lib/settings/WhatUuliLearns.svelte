<script lang="ts">
  import { onMount } from 'svelte';
  import { api, READ_FAILED, type ToldRow } from '#lib/api.ts';
  import { AI_READS, SWITCHES, type AiReads } from '#lib/switches.ts';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { readsOffLine } from './words.ts';

  /**
   * "What Uuli learns": whether Uuli keeps what the user tells it about themselves in a chat, and
   * how much of what they type to their AI it reads. What it kept is listed on What matters. A
   * switch whose save is refused goes back to what is stored and says it did not save, so the
   * screen never shows a change that did not happen.
   */

  const LEARN = 'Learn from my chats';
  const PROMPTS = SWITCHES.aiPrompts;
  const TURNS = SWITCHES.aiTurns;

  let loaded = $state(false);
  let failed = $state(false);
  let learnOn = $state(false);
  let saving = $state(false);
  /** Offer to remove lines inferred by earlier builds after learning has stopped. */
  let asking = $state(false);
  let ai = $state<AiReads>('off');
  /** Read only to know whether there is something learned from a chat to keep or remove. */
  let rows = $state<ToldRow[]>([]);

  async function loadRows() {
    ({ on: learnOn, rows } = await api.learned());
  }

  onMount(async () => {
    try {
      await loadRows();
      ({ ai } = await api.reads());
      loaded = true;
    } catch {
      failed = true;
    }
  });

  /**
   * Saves the learning switch. A refused save says so and the switch shows what is still stored.
   * Existing lines stay unless the person separately chooses to remove them.
   */
  async function learnChanged(on: boolean) {
    saving = true;
    asking = false;
    try {
      if (await runSave(() => api.setLearning({ on, removeAll: false }), toast)) {
        asking = !on && rows.some((r) => r.by === 'chat');
      } else {
        learnOn = !on;
      }
    } finally {
      saving = false;
    }
  }

  async function answer(removeAll: boolean) {
    asking = false;
    if (!removeAll) return;
    saving = true;
    try {
      if (await runSave(() => api.setLearning({ on: false, removeAll: true }), toast)) {
        await loadRows().catch(() => (failed = true));
      } else {
        asking = true;
      }
    } finally {
      saving = false;
    }
  }

  async function setAi(level: AiReads) {
    const was = ai;
    ai = level;
    if (!(await runSave(() => api.setAiReads(level), toast))) {
      ai = was;
      return;
    }
    const line = readsOffLine(AI_READS[was], AI_READS[level]);
    if (line) toast(line);
  }
</script>

{#if failed}
  <p class="text-status-danger-label text-small" role="alert">
    {READ_FAILED}
  </p>
{/if}
{#if loaded}
  <div class="card divide-border-subtle divide-y">
    <div class="flex flex-col gap-3 px-4 py-3">
      <div class="flex items-center gap-4">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">{LEARN}</div>
          <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
            When on, Uuli can save facts you tell it in chat as notes for future answers, including
            answers to an AI you connect. Review or remove them on What matters. With this off, use
            Keep as a note on your own message to save it once. Your chat history stays in Chats.
          </div>
        </div>
        <Toggle bind:checked={learnOn} disabled={saving} label={LEARN} onchange={learnChanged} />
      </div>
      {#if asking}
        <div class="flex flex-wrap items-center gap-2" role="group" aria-label={LEARN}>
          <p class="text-body min-w-0 flex-1 basis-56">
            Keep the lines Uuli inferred from chats in earlier versions?
          </p>
          <Button size="sm" variant="secondary" onclick={() => answer(false)}>Keep</Button>
          <Button size="sm" variant="danger" onclick={() => answer(true)}>Remove all</Button>
        </div>
      {/if}
    </div>
    <div class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">{PROMPTS.label}</div>
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">{PROMPTS.reads}</div>
      </div>
      <Toggle
        checked={ai !== 'off'}
        label={PROMPTS.label}
        onchange={(on) => setAi(on ? 'first' : 'off')}
      />
    </div>
    <!-- Nested under the first: every message is read only on top of each first one. -->
    <div class="flex items-center gap-4 py-3 ps-8 pe-4">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">{TURNS.label}</div>
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">{TURNS.reads}</div>
      </div>
      <Toggle
        checked={ai === 'all'}
        label={TURNS.label}
        disabled={ai === 'off'}
        onchange={(on) => setAi(on ? 'all' : 'first')}
      />
    </div>
  </div>
{/if}
