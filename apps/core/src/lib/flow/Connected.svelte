<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { AccessChoice } from '@uuli/contract';
  import { untrack } from 'svelte';

  import Toggle from '#lib/ui/Toggle.svelte';
  import { connectedPicks, experienceLeft, vendorOf, type ConnectedPicks } from './read-my-mac.ts';

  /**
   * "Choose what your AI can use": the setup step that says plainly why the sensitive switches
   * start on, shows what each sends and what turning it off costs, and lets the user turn any or all
   * of them off before anything is read. docs/decisions/2026-12-10_uuli-asks-how-connected-at-setup.md
   */
  let {
    choice,
    ai,
    shareNames,
    saved,
    ontool,
    onchange
  }: {
    /** The choice so far, with an AI picked: this step is skipped when the AI is None. */
    choice: AccessChoice & { agent: NonNullable<AccessChoice['agent']> };
    /** The AI app's name as the user knows it, such as "Claude Code". */
    ai: string;
    shareNames: boolean;
    saved?: ConnectedPicks;
    ontool: (key: 'liveWrites' | 'liveCalendar' | 'agentTools' | 'pillSees', on: boolean) => void;
    onchange: (picks: ConnectedPicks) => void;
  } = $props();

  interface Row {
    key: keyof ConnectedPicks;
    title: string;
    /** What it sends, while on. */
    on: string;
    /** What the user loses, while off. */
    off: string;
  }

  const vendor = $derived(vendorOf(choice.agent.cli, platform.words.computer));
  // Sorting reads new lines only when messages or mail are read.
  const sorts = $derived(!!choice.sources.messages || !!choice.sources.mail);
  // The screen starts from the choice it was opened with; the picks are the user's from there.
  let picks = $state<ConnectedPicks>(
    untrack(
      () =>
        saved ??
        connectedPicks(
          choice,
          choice.aiReadsText === true,
          choice.aiReadsText === true && shareNames
        )
    )
  );

  const rows = $derived.by(() => {
    const all: Row[] = [
      {
        key: 'text',
        title: `${ai} reads what Uuli keeps`,
        on:
          platform.os === 'linux'
            ? `${ai} can read relevant saved passages, agent instructions and earlier messages in this chat.`
            : `${ai} reads the passages an answer needs, other people's messages included, marked as theirs.`,
        off: 'Your AI gets your current question and local counts. The reveal stays local. Background AI, images and chat tools pause.'
      },
      {
        key: 'names',
        title: 'Let my AI know their names',
        on: 'Uuli can include people’s names in your reveal and in answers to connected AI apps.',
        off: 'Uuli uses roles or contact numbers for these labels. Names in shared text and replies to your questions can still appear.'
      },
      {
        key: 'files',
        title: 'Open files when you ask',
        on: `Your AI can read files and your past sessions in other AI apps on this ${platform.words.computer} during a chat. Changes need separate permission.`,
        off: `Chats cannot open files on your ${platform.words.computer}.`
      }
    ];
    if (sorts)
      all.push({
        key: 'sort',
        title: `${ai} sorts new ${platform.os === 'win32' ? 'chat alerts' : 'messages'}`,
        on: `As ${platform.os === 'win32' ? 'alerts' : 'messages'} arrive, ${ai} reads the new lines to keep your list current.`,
        off: 'Tasks only shows what you add. Asks and promises in your messages go unnoticed.'
      });
    return picks.text ? all : all.slice(0, 1);
  });

  const tools = $derived([
    {
      key: 'liveWrites',
      title: 'Create and edit files',
      detail: 'Review proposed changes before they are applied.',
      visible: picks.files && platform.can('files')
    },
    {
      key: 'liveCalendar',
      title: 'Change calendar events',
      detail: 'Removing an event always needs your approval.',
      visible: !!choice.deep?.calendar && platform.can('calendar')
    },
    {
      key: 'pillSees',
      title: 'Let Uuli see the window when you ask',
      detail:
        'HUD questions can send your AI a screenshot of the entire front window, including covered areas. Text masking is optional in HUD settings.',
      visible: true
    },
    {
      key: 'agentTools',
      title: 'Use connected tools',
      detail: 'Review requests from your AI to use its integrations.',
      visible: true
    }
  ] as const);
  const shown = $derived(tools.filter((tool) => picks.text && tool.visible));
  const left = $derived(
    experienceLeft(
      picks,
      rows.map((r) => r.key)
    )
  );
  const enabled = $derived(left.on + shown.filter((tool) => choice[tool.key]).length);
</script>

<div class="mx-auto flex w-full max-w-[42rem] flex-col items-center gap-2 text-center">
  <h2 class="text-title font-semibold tracking-tight">What your AI can use</h2>
  <p class="text-content-secondary text-body">
    Review what {ai} can see and do. You can change them in Settings. Learning from chats and studying
    your writing have separate controls.
  </p>
  {#if platform.os !== 'linux' || left.of > 1}
    <p class="text-small text-content-secondary" aria-live="polite">
      {enabled} of {left.of + shown.length} permissions selected
    </p>
  {/if}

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
        <Toggle
          checked={picks[row.key]}
          label={row.title}
          onchange={(value) => {
            picks = { ...picks, [row.key]: value };
            onchange(picks);
          }}
        />
      </div>
    {/each}
    {#each shown as tool (tool.key)}
      <div class="flex items-center gap-4 px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">{tool.title}</div>
          <div class="text-small mt-0.5 text-content-secondary">{tool.detail}</div>
        </div>
        <Toggle
          label={tool.title}
          checked={!!choice[tool.key]}
          onchange={(on) => ontool(tool.key, on)}
        />
      </div>
    {/each}
  </div>

  <p class="text-content-muted text-small max-w-[32rem]">
    {#if platform.os === 'linux' && (choice.agent.cli === 'ollama' || choice.agent.cli === 'lmstudio')}
      Uuli connects to {ai} on this computer. Check the model you select in {ai} to see where it runs.
    {:else}
      Nothing goes to us. What goes to {ai} is covered by {vendor}’s terms for your plan. Settings,
      What left this {platform.words.computer}, lists every time something leaves.
    {/if}
  </p>
</div>
