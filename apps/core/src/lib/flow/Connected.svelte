<script lang="ts">
  import type { AccessChoice } from '@uuli/contract';
  import { untrack } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import {
    connectedPicks,
    experienceLeft,
    NONE_CONNECTED,
    vendorOf,
    withConnected,
    type ConnectedPicks
  } from './read-my-mac.ts';

  /**
   * "Uuli works best fully connected": the setup step that says plainly why the sensitive switches
   * start on, shows what each sends and what turning it off costs, and lets the user turn any or all
   * of them off before anything is read. docs/decisions/2026-12-10_uuli-asks-how-connected-at-setup.md
   */
  let {
    choice,
    ai,
    shareNames,
    ondone
  }: {
    /** The choice so far, with an AI picked: this step is skipped when the AI is None. */
    choice: AccessChoice & { agent: NonNullable<AccessChoice['agent']> };
    /** The AI app's name as the user knows it, such as "Claude Code". */
    ai: string;
    shareNames: boolean;
    /** `sort` is null when the step did not show it: no messages or mail are read. */
    ondone: (choice: AccessChoice, sort: boolean | null, names: boolean) => void;
  } = $props();

  interface Row {
    key: keyof ConnectedPicks;
    title: string;
    /** What it sends, while on. */
    on: string;
    /** What the user loses, while off. */
    off: string;
  }

  const vendor = $derived(vendorOf(choice.agent.cli));
  // Sorting reads new lines only when messages or mail are read.
  const sorts = $derived(!!choice.sources.messages || !!choice.sources.mail);
  // The screen starts from the choice it was opened with; the picks are the user's from there.
  let picks = $state<ConnectedPicks>(untrack(() => connectedPicks(choice, true, shareNames)));

  const rows = $derived.by(() => {
    const all: Row[] = [
      {
        key: 'text',
        title: `${ai} reads what Uuli keeps`,
        on: `${ai} reads the passages an answer needs, other people's messages included, marked as theirs.`,
        off: `Answers come from Uuli's notes about you, not what was said. "What did Sam say about Friday?" can't be answered.`
      },
      {
        key: 'names',
        title: 'Let my AI know their names',
        on: 'Uuli can include people’s names in your reveal and in answers to connected AI apps.',
        off: 'Uuli uses roles or contact numbers for these labels. Names in shared text and replies to your questions can still appear.'
      },
      {
        key: 'files',
        title: 'Chats open and change files when you ask',
        on: 'A chat can read your files, and change them in Documents, Desktop and Downloads, with Undo.',
        off: 'A chat can\'t look in a file or make one. "Sum up the lease" or "tidy my Downloads" won\'t work.'
      }
    ];
    if (sorts)
      all.push({
        key: 'sort',
        title: `${ai} sorts new messages`,
        on: `As messages arrive, ${ai} reads the new lines to keep your list current.`,
        off: 'Your list fills only from what you add. Asks and promises in your messages go unnoticed.'
      });
    return all;
  });

  const left = $derived(
    experienceLeft(
      picks,
      rows.map((r) => r.key)
    )
  );

  function done(p: ConnectedPicks) {
    ondone(withConnected(choice, p, new Date()), sorts ? p.sort : null, p.names);
  }
</script>

<div class="mx-auto flex w-full max-w-[36rem] flex-col items-center gap-5 pb-10 text-center">
  <h1 class="text-level-2 font-bold tracking-tight">Uuli works best fully connected</h1>
  <p class="text-content-secondary text-body">
    We want Uuli to be as good for you as it can be, and it is at its best when {ai} can use what Uuli
    knows. These switches let your AI see people’s names, their words or your files. They start on. Turn
    off any you don’t want, now or later in Settings.
  </p>

  <div class="w-full" aria-live="polite">
    <div class="flex gap-1" aria-hidden="true">
      {#each rows as row, i (row.key)}
        <div
          class="h-1.5 flex-1 rounded-full transition-colors {i < left.on
            ? 'bg-accent'
            : 'bg-surface-inset'}"
        ></div>
      {/each}
    </div>
    <p
      class="text-small mt-2 {left.on === left.of ? 'text-accent-label' : 'text-content-secondary'}"
    >
      {left.words}
    </p>
  </div>

  <div class="card divide-border-subtle w-full divide-y text-start">
    {#each rows as row (row.key)}
      <div class="flex items-center gap-4 px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">{row.title}</div>
          <div
            class="text-small mt-0.5 {picks[row.key]
              ? 'text-content-muted'
              : 'text-content-secondary'}"
          >
            {picks[row.key] ? row.on : `Off: ${row.off}`}
          </div>
        </div>
        <Toggle bind:checked={picks[row.key]} label={row.title} />
      </div>
    {/each}
  </div>

  <p class="text-content-muted text-small max-w-[32rem]">
    Nothing goes to us. What goes to {ai} is covered by {vendor}’s terms for your plan. Settings,
    What left this Mac, lists every time something leaves.
  </p>
  <div class="flex flex-col items-center gap-2 pt-1">
    <Button size="lg" onclick={() => done(picks)}>Continue</Button>
    <Button variant="quiet" onclick={() => done(NONE_CONNECTED)}>Turn them all off</Button>
  </div>
</div>
