<script lang="ts">
  import type { Observation } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { answerLine, answers, loadAnswers, unanswerLine } from './answers.svelte.ts';

  /**
   * The answer to the question a reveal line asks, as the reveal's AI gave it (`question`): Yes
   * and No when it expects yes or no, a box when it is open. The answer is kept as something the
   * user told Uuli, shown here with Undo. A line that asks nothing shows nothing.
   */
  let { observation }: { observation: Observation } = $props();

  const question = $derived(observation.question?.text.trim() || null);
  const yesNo = $derived(observation.question?.expects === 'yes_no');
  const answer = $derived(answers.by[observation.id]);
  let words = $state('');
  let busy = $state(false);
  let failed = $state(false);

  onMount(() => void loadAnswers());

  async function send(answer: { button: 'yes' | 'no' } | { words: string }) {
    if ('words' in answer && !answer.words.trim()) return;
    busy = true;
    failed = !(await answerLine(observation, answer));
    busy = false;
    if (!failed) words = '';
  }

  async function undo() {
    busy = true;
    failed = !(await unanswerLine(observation));
    busy = false;
  }
</script>

{#if question}
  <div class="answer">
    {#if answer}
      <p class="said">
        <span class="tag">You answered</span>
        <span class="words">{answer.words}</span>
      </p>
      <button type="button" class="quiet" disabled={busy} onclick={undo}>Undo</button>
    {:else if yesNo}
      <button type="button" class="pick" disabled={busy} onclick={() => send({ button: 'yes' })}>
        Yes
      </button>
      <button type="button" class="pick" disabled={busy} onclick={() => send({ button: 'no' })}>
        No
      </button>
    {:else}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          send({ words: words.trim() }).catch(() => {
            busy = false;
            failed = true;
          });
        }}
      >
        <input
          bind:value={words}
          disabled={busy}
          placeholder="Your answer"
          aria-label="Your answer to: {question}"
        />
        <button type="submit" class="pick" disabled={busy || !words.trim()}>Save</button>
      </form>
    {/if}
    {#if failed}<p class="failed" role="alert">That did not save. Try again.</p>{/if}
  </div>
{/if}

<style>
  .answer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
    margin-block-start: 0.75rem;
  }
  .said {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin: 0;
    padding: 0.5rem 0.75rem;
    border-radius: 0.75rem;
    background: var(--color-accent-surface);
  }
  .tag {
    font-size: var(--text-level-6);
    color: var(--color-content-muted);
  }
  .words {
    color: var(--color-content-primary);
  }
  form {
    display: flex;
    flex: 1;
    gap: 0.5rem;
    min-inline-size: 0;
  }
  input {
    flex: 1;
    min-inline-size: 0;
    block-size: 2rem;
    padding-inline: 0.75rem;
    border: 1px solid var(--color-border-control);
    border-radius: 0.5rem;
    background: var(--color-surface-inset);
    color: var(--color-content-primary);
    font: inherit;
  }
  .pick,
  .quiet {
    block-size: 2rem;
    padding-inline: 0.875rem;
    border-radius: 999px;
    color: var(--color-action-quiet-label);
    font: inherit;
    cursor: pointer;
  }
  .pick {
    border: 1px solid var(--color-border-control);
    background: transparent;
  }
  .quiet {
    border: 0;
    background: transparent;
  }
  .failed {
    margin: 0;
    color: var(--color-status-danger-label);
  }
</style>
