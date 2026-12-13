<script lang="ts">
  import { untrack } from 'svelte';
  import { Popover } from 'bits-ui';
  import { PRIVACY_MODES, type PrivacyMode } from './read-my-mac.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';

  let {
    preview = $bindable(),
    oncontinue
  }: { preview?: PrivacyMode; oncontinue: (choice: PrivacyMode) => void } = $props();
  const returning = untrack(() => !!preview);
  const selected = $derived(PRIVACY_MODES.find((item) => item.id === preview));
  const features = [
    {
      label: 'Connect your AI',
      help: 'Choose an AI account to use with Uuli. Your mode controls what Uuli can send. Private keeps AI connections off.',
      connected: true,
      balanced: true,
      private: false
    },
    {
      label: 'Chat with your AI',
      help: 'Ask a question or get help with a draft. Balanced sends your question, text you select and counts. Fully connected can also include relevant passages from your memory.',
      connected: true,
      balanced: true,
      private: false
    },
    { label: 'AI uses saved passages', connected: true, balanced: false, private: false },
    { label: 'Search your memory', connected: true, balanced: true, private: true }
  ] as const;
</script>

{#snippet info(title: string, description: string)}
  <Popover.Root>
    <Popover.Trigger
      type="button"
      aria-label={'About ' + title}
      class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover inline-grid size-6 shrink-0 place-items-center rounded-full"
    >
      <Icon name="info" size={15} />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content
        aria-label={title}
        side="bottom"
        sideOffset={6}
        collisionPadding={12}
        class="bg-surface-card text-content-secondary border-border-control text-small z-50 grid w-[20rem] max-w-[calc(100vw-1.5rem)] gap-2 overflow-y-auto rounded-16 border p-4 text-start font-normal shadow-xl"
        style="max-block-size: var(--bits-popover-content-available-height);"
      >
        <div class="text-content-primary flex items-center justify-between gap-2">
          <strong class="text-body">{title}</strong>
          <Popover.Close
            type="button"
            aria-label="Close"
            class="pressable hover:bg-surface-card-hover grid size-6 place-items-center rounded-full"
          >
            <Icon name="x" size={14} />
          </Popover.Close>
        </div>
        <p>{description}</p>
        <p>If you connect an AI, its provider may keep what it receives.</p>
        <a
          class="text-content-link font-medium underline underline-offset-2"
          href="https://uuli.com/zero-data-retention-for-ai"
          target="_blank"
          rel="noopener noreferrer"
        >
          Zero data retention options by provider
        </a>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
{/snippet}

<section class="compare" class:rise-in={!returning} class:returning aria-labelledby="privacy-title">
  <header>
    <h1 id="privacy-title">How should Uuli work for you?</h1>
    <p class="text-content-secondary text-body">
      <strong class="text-content-primary">
        Uuli stores your memory on this {platform.words.computer} in every mode.
      </strong>
    </p>
  </header>
  <div class="sheet">
    <table aria-label="Compare privacy modes">
      <thead>
        <tr>
          <th scope="col" class="choose">Choose a mode</th>
          {#each PRIVACY_MODES as item (item.id)}
            <th
              scope="col"
              class:featured={item.id === 'connected'}
              class:chosen={preview === item.id}
            >
              <label>
                <span class="flex items-center gap-2">
                  <input
                    id={'mode-' + item.id}
                    name="privacy"
                    type="radio"
                    aria-label={item.title}
                    checked={preview === item.id}
                    value={item.id}
                    onchangecapture={() => (preview = item.id)}
                    class="accent-accent size-4 shrink-0"
                  />
                  <strong>{item.title}</strong>
                </span>
                <span class="benefit" class:highlight={item.id === 'connected'}>
                  {item.benefit}
                </span>
              </label>
            </th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each features as row}
          <tr>
            <th scope="row">
              {#if 'help' in row}
                <span class="inline-flex items-center gap-1">
                  {row.label}{@render info(row.label, row.help)}
                </span>
              {:else}
                {row.label}
              {/if}
            </th>
            {#each PRIVACY_MODES as item}
              <td class:featured={item.id === 'connected'} class:chosen={preview === item.id}>
                <label for={'mode-' + item.id} class="answer" class:yes={row[item.id]}>
                  <Icon name={row[item.id] ? 'check' : 'x'} size={15} stroke={2.2} />
                  {row[item.id] ? 'Yes' : 'No'}
                </label>
              </td>
            {/each}
          </tr>
        {/each}
        <tr>
          <th scope="row">Your reveal</th>
          {#each PRIVACY_MODES as item}
            <td class:featured={item.id === 'connected'} class:chosen={preview === item.id}>
              {#if item.id === 'connected'}
                <div class="reveal">
                  <label for={'mode-' + item.id}>Written by your AI</label>
                  {@render info(
                    'Written by your AI',
                    'Your AI turns a summary and relevant passages into a portrait of your work and interests. In Balanced and Private, Uuli builds this reveal locally.'
                  )}
                </div>
              {:else}
                <label for={'mode-' + item.id}>Built locally by Uuli</label>
              {/if}
            </td>
          {/each}
        </tr>
        <tr>
          <th scope="row">What your AI receives</th>
          {#each PRIVACY_MODES as item}
            <td class:featured={item.id === 'connected'} class:chosen={preview === item.id}>
              <label for={'mode-' + item.id}>{item.shared}</label>
            </td>
          {/each}
        </tr>
        <tr class="sample">
          <th scope="row">
            <span class="text-content-muted text-caption mb-1 block">Example</span>“What did I
            promise for Friday?”
          </th>
          {#each PRIVACY_MODES as item}
            <td class:featured={item.id === 'connected'} class:chosen={preview === item.id}>
              <label for={'mode-' + item.id}>{item.example}</label>
            </td>
          {/each}
        </tr>
      </tbody>
    </table>
  </div>
  <footer>
    <button
      type="button"
      class="pressable bg-action-primary text-action-primary-label hover:bg-action-primary-hover text-reading inline-flex h-11 items-center gap-2 rounded-12 px-6 font-semibold disabled:opacity-45"
      disabled={!selected}
      onclickcapture={() => {
        if (selected) oncontinue(selected.id);
      }}
    >
      {selected ? 'Continue with ' + selected.title : 'Choose a mode to continue'}<Icon
        name="arrow-right"
        size={16}
      />
    </button>
    <nav aria-label="Legal" class="text-content-muted text-small flex items-center gap-3">
      <a
        class="hover:text-content-primary underline underline-offset-2"
        href="https://uuli.com/privacy-policy"
        target="_blank"
        rel="noopener noreferrer"
      >
        Privacy Policy
      </a>
      <span aria-hidden="true">·</span>
      <a
        class="hover:text-content-primary underline underline-offset-2"
        href="https://uuli.com/terms-of-service"
        target="_blank"
        rel="noopener noreferrer"
      >
        Terms of Service
      </a>
    </nav>
  </footer>
</section>

<style>
  .compare {
    inline-size: min(100%, 65rem);
    margin-inline: auto;
    display: grid;
    gap: clamp(0.8rem, 2.5vh, 1.4rem);
  }
  .returning > * {
    animation: compare-in var(--motion-base) var(--ease-out-soft) var(--motion-fast) both;
  }
  .returning header {
    animation-delay: calc(var(--motion-fast) + var(--motion-step));
  }
  @keyframes compare-in {
    from {
      opacity: 0;
      translate: 0 0.4rem;
    }
    to {
      opacity: 1;
      translate: 0 0;
    }
  }
  header,
  footer {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: 0.56rem;
  }
  h1 {
    font-size: clamp(1.75rem, 3.6vw, 2.65rem);
    font-weight: 740;
    letter-spacing: -0.045em;
    line-height: 1.08;
  }
  .sheet {
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-control);
    background: color-mix(in srgb, var(--color-surface-card) 88%, transparent);
    backdrop-filter: blur(18px);
    overflow: clip;
  }
  table {
    inline-size: 100%;
    table-layout: fixed;
    border-collapse: separate;
    border-spacing: 0;
    text-align: start;
    font-size: var(--text-small);
    line-height: 1.4;
  }
  th,
  td {
    text-align: start;
    vertical-align: middle;
  }
  th {
    font-weight: 550;
  }
  th:first-child {
    inline-size: 20%;
    padding-inline: clamp(0.5rem, 1.8vw, 1.25rem);
    padding-block: 0.45rem;
  }
  thead th {
    background: var(--color-surface-inset);
  }
  thead strong {
    font-size: clamp(0.96rem, 1.8vw, 1.17rem);
    letter-spacing: -0.025em;
  }
  thead label {
    padding-block: 0.9rem;
  }
  .choose {
    font-size: var(--text-body);
  }
  .benefit {
    display: block;
    font-weight: 450;
    color: var(--color-content-secondary);
    margin-block-start: 0.15rem;
  }
  .highlight {
    color: var(--color-band-2);
  }
  tbody :is(td, th) {
    border-block-start: 1px solid var(--color-border-subtle);
  }
  tr > :not(:first-child) {
    border-inline-start: 1px solid var(--color-border-subtle);
  }
  label {
    display: block;
    cursor: pointer;
    padding: 0.56rem clamp(0.6rem, 1.5vw, 1.15rem);
  }
  td {
    color: var(--color-content-secondary);
  }
  .reveal {
    display: flex;
    align-items: center;
    padding-inline-end: 0.4rem;
  }
  .reveal label {
    padding-inline-end: 0.25rem;
  }
  .answer {
    display: flex;
    align-items: center;
    gap: 0.42rem;
    font-weight: 550;
  }
  .yes {
    color: var(--color-status-success-label);
  }
  .sample {
    background: color-mix(in srgb, var(--color-surface-inset) 48%, transparent);
  }
  .sample td {
    color: var(--color-content-primary);
  }
  .featured {
    background-image: linear-gradient(
      105deg,
      color-mix(in srgb, var(--color-band-4) 12%, transparent),
      color-mix(in srgb, var(--color-band-4) 4%, transparent)
    );
  }
  thead th.featured {
    background-image: linear-gradient(
      110deg,
      color-mix(in srgb, var(--color-band-4) 19%, transparent),
      color-mix(in srgb, var(--color-band-3) 8%, transparent)
    );
  }
  thead th:is(.featured, .chosen) {
    position: relative;
  }
  thead th:is(.featured, .chosen)::before {
    content: '';
    position: absolute;
    inset-inline: 0;
    inset-block-start: 0;
    block-size: 3px;
    background: var(--color-accent);
    pointer-events: none;
  }
  thead th.featured::before {
    background: linear-gradient(
      90deg,
      var(--color-band-1),
      var(--color-band-2) 40%,
      var(--color-band-4)
    );
  }
  table:has(.chosen) .featured:not(.chosen) {
    background-image: none;
  }
  table:has(.chosen) .featured:not(.chosen)::before {
    content: none;
  }
  .chosen {
    background-color: var(--color-accent-surface);
    box-shadow:
      inset 1px 0 var(--color-accent-line),
      inset -1px 0 var(--color-accent-line);
  }
  thead th.chosen {
    background-color: color-mix(in srgb, var(--color-accent) 16%, var(--color-surface-card));
  }
  :is(td, thead th:has(label)):not(.chosen):hover {
    background-color: color-mix(in srgb, var(--color-accent) 10%, var(--color-surface-card));
  }
  @media (max-height: 800px) and (min-width: 701px) {
    .compare {
      gap: 0.85rem;
    }
    label {
      padding-block: 0.42rem;
    }
    thead label {
      padding-block: 0.65rem;
    }
  }
  @media (max-width: 700px) {
    .compare {
      min-inline-size: 0;
    }
    table,
    thead,
    tbody {
      display: block;
    }
    tr {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    th:first-child {
      grid-column: 1/-1;
      inline-size: 100%;
      text-align: center;
    }
    thead label > span:first-child,
    .answer {
      flex-direction: column;
      align-items: center;
      text-align: center;
    }
    label {
      padding: 0.5rem;
      overflow-wrap: anywhere;
    }
    .reveal {
      flex-direction: column;
      padding: 0;
      text-align: center;
    }
    .reveal label {
      padding: 0.5rem 0.5rem 0;
    }
    .benefit {
      text-align: center;
      font-size: var(--text-caption);
    }
    th,
    td {
      font-size: var(--text-caption);
    }
    .answer {
      flex-direction: row;
      justify-content: center;
    }
    .sample span {
      display: inline;
      margin-inline-end: 0.4rem;
    }
  }
</style>
