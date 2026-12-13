<script lang="ts">
  import { PRIVACY_MODES, type PrivacyMode } from './read-my-mac.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import UuliDraw from '#lib/brand/UuliDraw.svelte';

  let {
    preview = $bindable(),
    oncontinue
  }: { preview?: PrivacyMode; oncontinue: (choice: PrivacyMode) => void } = $props();
  const selected = $derived(PRIVACY_MODES.find((item) => item.id === preview));
  const features = [
    { label: 'Connect your AI', connected: true, balanced: true, private: false },
    { label: 'Chat with your AI', connected: true, balanced: true, private: false },
    { label: 'AI uses saved passages', connected: true, balanced: false, private: false },
    { label: 'Search your memory', connected: true, balanced: true, private: true }
  ] as const;
</script>

<section class="compare rise-in" aria-labelledby="privacy-title">
  <header>
    <UuliDraw width={90} />
    <h1 id="privacy-title">How should Uuli work for you?</h1>
    <p class="text-content-secondary text-body">
      <strong class="text-content-primary">
        Uuli stores your memory on this {platform.words.computer} in every mode.
      </strong>
      <br />If you connect an AI, its provider may keep what it receives.
    </p>
  </header>
  <div class="sheet">
    <table aria-label="Compare privacy modes">
      <thead>
        <tr>
          <th scope="col" class="choose">Choose a mode</th>
          {#each PRIVACY_MODES as item (item.id)}
            <th scope="col" class:chosen={preview === item.id}>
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
            <th scope="row">{row.label}</th>
            {#each PRIVACY_MODES as item}
              <td class:chosen={preview === item.id}>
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
            <td class:chosen={preview === item.id}>
              <label for={'mode-' + item.id}>
                {item.id === 'connected' ? 'Written by your AI' : 'Built locally by Uuli'}
              </label>
            </td>
          {/each}
        </tr>
        <tr>
          <th scope="row">What your AI receives</th>
          {#each PRIVACY_MODES as item}
            <td class:chosen={preview === item.id}>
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
            <td class:chosen={preview === item.id}>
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
    <p class="text-content-muted text-small">
      Review access before scanning. File and calendar changes start off in every mode.
    </p>
  </footer>
</section>

<style>
  .compare {
    inline-size: min(100%, 65rem);
    margin-inline: auto;
    display: grid;
    gap: clamp(0.8rem, 2.5vh, 1.4rem);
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
    color: var(--color-accent-label);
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
  .chosen {
    background: var(--color-accent-surface);
  }
  thead th.chosen {
    box-shadow: inset 0 2px var(--color-accent);
  }
  td:hover,
  thead th:has(label):hover {
    background-color: var(--color-surface-card-hover);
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
