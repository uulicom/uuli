<script lang="ts">
  import { onMount } from 'svelte';
  import { api, READ_FAILED, type ToldRow } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { AI_READS, switchText, type AiReads } from '#lib/switches.ts';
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
  const promptsText = $derived(switchText('aiPrompts', platform.words));
  const turnsText = $derived(switchText('aiTurns', platform.words));

  let loaded = $state(false);
  let failed = $state(false);
  let { prompts = false }: { prompts?: boolean } = $props();
  let mode = $state<'manual' | 'automatic' | 'ask'>('manual');
  let saving = $state(false);
  /** Offer to remove lines inferred by earlier builds after learning has stopped. */
  let asking = $state(false);
  let ai = $state<AiReads>('off');
  /** Read only to know whether there is something learned from a chat to keep or remove. */
  let rows = $state<ToldRow[]>([]);

  async function loadRows() {
    ({ mode, rows } = await api.learned());
  }

  onMount(async () => {
    try {
      if (prompts) ({ ai } = await api.reads());
      else await loadRows();
      loaded = true;
    } catch {
      failed = true;
    }
  });

  /**
   * Saves the learning switch. A refused save says so and the switch shows what is still stored.
   * Existing lines stay unless the person separately chooses to remove them.
   */
  async function learnChanged(next: typeof mode) {
    const on = next === 'automatic';
    saving = true;
    asking = false;
    try {
      if (
        await runSave(() => api.setLearning({ on, ask: next === 'ask', removeAll: false }), toast)
      ) {
        asking = mode === 'automatic' && !on && rows.some((r) => r.by === 'chat');
        mode = next;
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
      if (
        await runSave(
          () => api.setLearning({ on: false, ask: mode === 'ask', removeAll: true }),
          toast
        )
      ) {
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
    {#if !prompts}
      <div class="flex flex-col gap-3 px-4 py-3">
        <fieldset disabled={saving}>
          <legend class="text-body mb-2 font-medium">{LEARN}</legend>
          {#each [['manual', 'Manual', 'Use Remember This on a message you choose.'], ['ask', 'Ask first', 'Suggest a note for simple preferences like “I prefer morning meetings.” You decide what to save.'], ['automatic', 'Automatic', 'Let Uuli save facts you tell it in new chats without asking each time.']] as const as option}
            <label
              class="flex cursor-pointer items-center gap-3 rounded-8 px-3 py-2 {mode === option[0]
                ? 'bg-surface-inset'
                : 'hover:bg-surface-card-hover'}"
            >
              <input
                type="radio"
                name="learning"
                checked={mode === option[0]}
                class="accent-accent-label"
                onclick={(e) => {
                  e.preventDefault();
                  void learnChanged(option[0]);
                }}
              />
              <span class="flex flex-col">
                <span class="text-body font-medium">{option[1]}</span><span
                  class="text-small text-content-secondary"
                >
                  {option[2]}
                </span>
              </span>
            </label>
          {/each}
        </fieldset>
        <p class="text-small text-content-muted">
          Saved notes can inform future answers, including answers to connected AI apps. Changing
          this keeps existing notes and chat history.
        </p>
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
    {:else}<div id="first-prompt" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">{promptsText.label}</div>
          <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">{promptsText.reads}</div>
        </div>
        <Toggle
          checked={ai !== 'off'}
          label={promptsText.label}
          onchange={(on) => setAi(on ? 'first' : 'off')}
        />
      </div>
      <!-- Nested under the first: every message is read only on top of each first one. -->
      <div id="all-prompts" tabindex="-1" class="flex items-center gap-4 py-3 ps-8 pe-4">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">{turnsText.label}</div>
          <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">{turnsText.reads}</div>
        </div>
        <Toggle
          checked={ai === 'all'}
          label={turnsText.label}
          disabled={ai === 'off'}
          onchange={(on) => setAi(on ? 'all' : 'first')}
        />
      </div>
    {/if}
  </div>
{/if}
