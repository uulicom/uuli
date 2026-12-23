<script lang="ts">
  import type { Reveal } from '@uuli/contract';
  import { fellBackLine } from '#lib/flow/run-words.ts';
  import { platform } from '#lib/platform.svelte.ts';

  /**
   * The calm before: nothing plays, nothing speaks, until the person chooses
   * how they want it. Sound is never the default, because the listener may be
   * on a call. They can skip to Home.
   */
  let {
    name = undefined,
    fellBack = false,
    claudeFailure,
    about,
    hasVoice,
    continuing = false,
    onchoose,
    onshort = undefined
  }: {
    name?: string;
    fellBack?: boolean;
    claudeFailure?: Reveal['claudeFailure'];
    /** How long it runs, in words: "About a minute". */
    about: string;
    /** No voice was given: one way in, and it is silent. */
    hasVoice: boolean;
    continuing?: boolean;
    onchoose: (sound: boolean) => void;
    /** Skip straight to Home. */
    onshort?: () => void;
  } = $props();
</script>

<div class="gate">
  <p class="rv-eyebrow rv-a-rise" style:--d="900ms">
    {name ? `${name}, this is for you` : 'This is for you'}
  </p>
  <h1 class="rv-a-rise" style:--d="1050ms">
    {continuing ? 'Pick up where you left off.' : 'Uuli is ready.'}
  </h1>
  {#if fellBack}
    <p class="sub fallback rv-a-rise" style:--d="1250ms" role="status">
      {fellBackLine(platform.words, claudeFailure)}
    </p>
  {:else}
    <p class="sub rv-a-rise" style:--d="1250ms">
      {continuing
        ? 'Your reveal will continue from the last line you saw.'
        : `${about}. Every word is on screen.`}
    </p>
  {/if}
  {#if platform.audioIssue}
    <p class="sub rv-a-rise" style:--d="1350ms">{platform.audioIssue}</p>
  {/if}
  <div class="choices rv-a-rise" style:--d="1500ms">
    {#if hasVoice}
      <button type="button" class="primary" onclick={() => onchoose(true)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 9.5v5h3.5l5 4v-13l-5 4H4Z"
            fill="currentColor"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linejoin="round"
          />
          <path
            d="M16 9c1.2 1.7 1.2 4.3 0 6m2.8-8.5c2.5 3.3 2.5 7.7 0 11"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
        </svg>
        {continuing ? 'Continue with sound' : 'Play with sound'}
      </button>
    {/if}
    <button type="button" class={hasVoice ? 'quiet' : 'primary'} onclick={() => onchoose(false)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect
          x="3.5"
          y="5.5"
          width="17"
          height="13"
          rx="3"
          stroke="currentColor"
          stroke-width="1.8"
        />
        <path
          d="M7.5 11.5h4m3 0h2m-9 3.5h2m3 0h4"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
        />
      </svg>
      {continuing ? 'Continue reading' : 'Read it'}
    </button>
  </div>
  {#if onshort}
    <button type="button" class="short rv-a-rise" style:--d="1650ms" onclick={onshort}>
      Skip to Home
    </button>
  {/if}
</div>

<style>
  .gate {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-block-start: calc(var(--mark-top) + var(--mark-size) + 2.75rem);
    text-align: center;
  }
  h1 {
    margin: 0.9rem 0 0;
    font-size: clamp(2.6rem, 2.4vw + 3vh, 4.25rem);
    line-height: 1.05;
    font-weight: 800;
    letter-spacing: -0.035em;
  }
  .sub {
    margin: 0.9rem 0 0;
    font-size: var(--text-level-3);
    color: var(--color-content-secondary);
  }
  .fallback {
    max-inline-size: min(32rem, 90%);
    text-wrap: balance;
  }
  .choices {
    display: flex;
    gap: 0.75rem;
    margin-block-start: 2.25rem;
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    block-size: 3.25rem;
    padding-inline: 1.6rem;
    border-radius: 999px;
    font: inherit;
    font-size: var(--text-level-4);
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color var(--motion-fast) ease-out,
      border-color var(--motion-fast) ease-out;
  }
  .primary {
    border: 1px solid var(--color-action-primary);
    background: var(--color-action-primary);
    color: var(--color-action-primary-label);
  }
  .primary:hover {
    background: var(--color-action-primary-hover);
  }
  .quiet {
    border: 1px solid var(--color-border-control);
    background: color-mix(in oklab, var(--color-surface-card) 60%, transparent);
    color: var(--color-action-secondary-label);
  }
  .quiet:hover {
    border-color: var(--color-border-strong);
  }
  .short {
    margin-block-start: 1rem;
    block-size: 2.5rem;
    padding-inline: 1rem;
    border: 0;
    background: transparent;
    font-size: var(--text-body);
    font-weight: 600;
    color: var(--color-content-secondary);
  }
  @media (max-height: 42rem) {
    .gate {
      padding-block-start: calc(var(--mark-top) + var(--mark-size) - 1rem);
      overflow-y: auto;
    }
    .choices {
      margin-block-start: 1rem;
    }
    .short {
      flex-shrink: 0;
      margin-block-start: 0.35rem;
    }
  }
  .short:hover {
    color: var(--color-content-primary);
  }
</style>
