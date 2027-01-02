<script lang="ts">
  /**
   * The answer to Uuli's focus question: its own choices and a box for their own words. The focus
   * asks what they want to work on, so with no choices it is open and gets the box alone. The
   * answer is handed to the host and kept nowhere; `answered` is only so the controls can step
   * aside once the person has spoken.
   */
  let {
    answered = undefined,
    choices = undefined,
    onanswer,
    onfocus = undefined
  }: {
    answered?: string;
    /** The question's own answers. */
    choices?: string[];
    onanswer: (text: string) => void;
    /** Typing has started: the player stops its countdown and waits. */
    onfocus?: () => void;
  } = $props();

  /**
   * The longest answer the box takes: no less than a note keeps (`NOTE_MAX_CHARS`, 280), so an
   * answer is never cut short of what Uuli would keep of it.
   */
  const ANSWER_MAX = 300;

  let typed = $state('');
  /** No choices: the box is the answer, wider and first. */
  const open = $derived(!choices?.length);

  function send(event: SubmitEvent) {
    event.preventDefault();
    const text = typed.trim();
    if (text) onanswer(text);
  }
</script>

{#if answered !== undefined}
  <p class="noted rv-a-rise" role="status">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="m5 12.5 4.5 4.5 9.5-10"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    <span>Noted: <strong>{answered}</strong></span>
  </p>
{:else}
  <div class="answer">
    {#each choices ?? [] as c (c)}
      <button type="button" class="choice" onclick={() => onanswer(c)}>{c}</button>
    {/each}
    <form class={['typed', { wide: open }]} onsubmit={send}>
      <input
        type="text"
        bind:value={typed}
        placeholder={open ? 'Your answer' : 'or a word'}
        aria-label="Answer in your own words"
        maxlength={ANSWER_MAX}
        autocomplete="off"
        {onfocus}
      />
      <button type="submit" class="send" aria-label="Send answer" disabled={!typed.trim()}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5 12h14m-5.5-6 6 6-6 6"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    </form>
  </div>
{/if}

<style>
  .answer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
  }
  .choice,
  .typed {
    block-size: 2.75rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-control);
    background: color-mix(in oklab, var(--color-surface-card) 70%, transparent);
    color: var(--color-content-primary);
    font: inherit;
    font-size: var(--text-level-4);
    font-weight: 600;
  }
  .choice {
    padding-inline: 1.4rem;
    cursor: pointer;
    transition:
      background-color var(--motion-fast) ease-out,
      border-color var(--motion-fast) ease-out,
      color var(--motion-fast) ease-out;
  }
  .choice:hover {
    background: var(--color-action-primary);
    border-color: var(--color-action-primary);
    color: var(--color-action-primary-label);
  }
  .typed {
    display: flex;
    align-items: center;
    padding-inline: 1.1rem 0.3rem;
    font-weight: 500;
  }
  .typed.wide {
    inline-size: min(26rem, 100%);
  }
  .typed.wide input {
    flex: 1;
    inline-size: auto;
    min-inline-size: 0;
  }
  .typed:focus-within {
    border-color: var(--color-border-strong);
  }
  .typed input {
    inline-size: 7.5rem;
    background: none;
    border: 0;
    outline: none;
    color: inherit;
    font: inherit;
    user-select: text;
    -webkit-user-select: text;
    cursor: text;
  }
  /* The pill is the visible field, so the ring belongs on it, not on the bare input inside. */
  .typed:has(input:focus-visible) {
    outline: 2px solid var(--color-focus-ring);
    outline-offset: 3px;
  }
  .typed input::placeholder {
    color: var(--color-content-muted);
  }
  .send {
    display: grid;
    place-items: center;
    inline-size: 2.1rem;
    block-size: 2.1rem;
    border: 0;
    border-radius: 999px;
    background: var(--color-action-primary);
    color: var(--color-action-primary-label);
    cursor: pointer;
  }
  .send:disabled {
    background: transparent;
    color: var(--color-content-disabled);
    cursor: default;
  }
  .noted {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    block-size: 2.75rem;
    font-size: var(--text-level-4);
    color: var(--color-content-secondary);
  }
  .noted svg {
    color: var(--color-status-success-label);
  }
  .noted strong {
    color: var(--color-content-primary);
    font-weight: 600;
  }
</style>
