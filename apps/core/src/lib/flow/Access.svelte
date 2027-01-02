<script lang="ts">
  import PhotosChoice from '#lib/people/PhotosChoice.svelte';
  import NoteDay from './NoteDay.svelte';
  import { mayNote } from './day-choice.ts';
  import type { AccessChoice, Guardrail } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { api, type SourcesAnswer } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    CONTENT,
    canStart,
    setupDisclosure,
    type ConnectedPicks,
    PERSONAL,
    READ_SOURCE,
    withContent,
    withRead,
    withSource,
    type ReadField
  } from './read-my-mac.ts';
  import Connected from './Connected.svelte';
  import { AI_NAME } from '#lib/settings/words.ts';
  import { nextDeep } from '#lib/switches.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import SetupInfo from './SetupInfo.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { FullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import { sourceTile } from '#lib/switches.ts';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import SourceTiles from '#lib/settings/SourceTiles.svelte';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  let {
    firstRun = false,
    picks = $bindable(),
    checking = false,
    onback,
    onsettings,
    noteDay = $bindable(false),
    onstart,
    guards = $bindable(),
    guardOn = $bindable(),
    choice = $bindable()
  }: {
    firstRun?: boolean;
    picks?: ConnectedPicks;
    checking?: boolean;
    onback?: () => void;
    onsettings: () => void;
    noteDay?: boolean;
    onstart: (choice: AccessChoice) => void;
    choice: AccessChoice;
    guards: Guardrail[];
    guardOn: Record<string, boolean>;
  } = $props();

  let data = $state<SourcesAnswer | null>(null);
  let error = $state('');
  const selected = (key: ReadField) => !!choice.sources[READ_SOURCE[key]] && !!choice.deep?.[key];
  const canRead = (key: ReadField) =>
    platform.can(READ_SOURCE[key]) &&
    (key !== 'documents' || !!data?.folders.length || selected(key));
  const showGroup = $derived(
    CONTENT.every((key) => canRead(key) && choice.sources[READ_SOURCE[key]]) &&
      !choice.deep?.aiTurns
  );
  const allContent = $derived(CONTENT.every(selected));
  const labels = $derived({
    documents: 'Document text',
    searches:
      platform.os === 'linux' ? 'Page titles, URLs and searches' : 'Browser history and searches',
    aiPrompts: choice.deep?.aiTurns ? 'All your AI prompts' : 'First prompt in each AI session',
    messages: w.chats.name,
    calendar: 'Calendar',
    mail: !platform.can('mail')
      ? 'Mail'
      : choice.deep?.mailAttachments
        ? 'Mail and attachments'
        : 'Apple Mail'
  });
  const descriptions = $derived({
    documents: platform.can('scan-text')
      ? 'Text from documents in the folders you select, including PDFs and scans.'
      : 'Text from documents in the folders you select, including searchable PDFs.',
    searches:
      platform.os === 'win32'
        ? 'Page titles, searches and web addresses, including query values that may contain private information.'
        : platform.os === 'linux'
          ? 'Page titles, full addresses including query text, and searches. To skip browser history, turn off Sites you visit under Basic sources.'
          : 'Page titles, web addresses and searches in your browser history.',
    aiPrompts: choice.deep?.aiTurns
      ? 'Messages you typed in your AI sessions, excluding replies.'
      : 'The first message you typed in each Claude Code, Codex, Grok Build, Cursor or Antigravity session.',
    messages: w.chats.reads,
    calendar: 'Event titles, times and attendee counts from your calendars.',
    mail: !platform.can('mail')
      ? 'Mail messages and attachments.'
      : 'Senders, subjects and message text in Apple Mail, excluding Junk, Trash and Drafts. ' +
        (choice.deep?.mailAttachments
          ? 'Includes text from PDF and Office attachments.'
          : 'Uuli saves attachment names only.')
  });
  const disk = new FullDisk();

  // Topics to omit from drafts for others. The stored rules supply the initial selection.
  const CATEGORY_WORDS: Record<string, string> = {
    money: 'Money',
    health: 'Health',
    location: 'Where you live',
    'home-security': 'Home security',
    children: 'Children',
    relationships: 'Relationships',
    religion: 'Religion',
    politics: 'Politics',
    sexuality: 'Sexuality',
    'career-move': 'Job searches',
    'other-people': "Other people's HR",
    legal: 'Legal matters',
    body: 'Fitness and body',
    credentials: 'Passwords and keys'
  };

  function setFolder(path: string, on: boolean) {
    const folders = on ? [...choice.folders, path] : choice.folders.filter((f) => f !== path);
    choice = { ...choice, folders };
  }

  function setAllGuards(on: boolean) {
    for (const g of guards) guardOn[g.id] = on;
  }

  onMount(async () => {
    try {
      const [options, g] = await Promise.all([api.sources(), api.guardrails()]);
      // Never substitute a newly discovered folder for one that is gone.
      const folders = options.folders
        .map((f) => f.path)
        .filter((path) => choice.folders.includes(path));
      choice = { ...choice, folders };
      guards = g.builtins;
      for (const b of g.builtins) guardOn[b.id] ??= b.enabled;
      data = options;
      void disk.check();
    } catch (e) {
      error = String(e);
    }
  });

  const count = $derived(Object.values(choice.sources).filter(Boolean).length);
  const canNote = $derived(mayNote(choice, true, platform.os));
  const basic = $derived(
    data?.sources
      .filter(sourceTile)
      .filter((s) => platform.os === 'linux' || platform.can(s.kind)) ?? []
  );
  const available = $derived(
    platform.os === 'linux' ? basic.filter((s) => platform.can(s.kind)) : basic
  );
  const basicCount = $derived(available.filter((s) => choice.sources[s.kind]).length);
  $effect(() => {
    if (firstRun && !canNote) noteDay = false;
  });
  function showOptions(event: Event & { currentTarget: HTMLDetailsElement }) {
    const panel = event.currentTarget;
    if (platform.linuxDesktop && panel.open) panel.scrollIntoView({ block: 'nearest' });
  }
  const places = $derived(choice.folders.length);
  const kept = $derived(guards.filter((g) => guardOn[g.id]).length);
  const writer = $derived(
    !choice.agent || choice.aiReadsText !== true
      ? `Uuli builds your reveal on this ${w.computer}.`
      : `${data?.agents.find((a) => a.cli === choice.agent?.cli)?.label ?? 'Your AI'} can use a summary and relevant passages for your reveal.`
  );

  function start() {
    onstart({
      ...choice,
      deep: choice.deep && { ...choice.deep, fullDisk: disk.granted ?? choice.deep.fullDisk }
    });
  }
</script>

<svelte:window onfocus={disk.check} />
<svelte:document
  onvisibilitychange={() => {
    if (document.visibilityState === 'visible') void disk.check();
  }}
/>

{#snippet row(key: ReadField)}
  <div class="border-border-subtle flex min-h-11 items-center justify-between gap-3 border-t">
    <div class="flex min-w-0 items-center gap-1">
      <span class="text-small font-medium">{labels[key]}</span>
      <SetupInfo title={labels[key]}><p>{descriptions[key]}</p></SetupInfo>
      <Unavailable feature={READ_SOURCE[key]} />
    </div>
    <Toggle
      label={labels[key]}
      checked={selected(key)}
      disabled={!canRead(key)}
      onchange={(on) => (choice = withRead(choice, key, on))}
    />
  </div>
  {#if firstRun && selected(key) && (key === 'aiPrompts' || key === 'mail')}
    {const child = $derived(key === 'mail' ? 'mailAttachments' : 'aiTurns')}
    {const title = $derived(
      child === 'aiTurns' ? 'Include every prompt you type' : 'Include text from Mail attachments'
    )}
    <div class="ms-4 flex min-h-10 justify-between items-center text-small gap-3">
      {title}
      <Toggle
        label={title}
        checked={!!choice.deep?.[child]}
        onchange={(on) => (choice = { ...choice, deep: nextDeep(choice.deep, { [child]: on }) })}
      />
    </div>
  {/if}
{/snippet}

<div
  class={[
    'access mx-auto flex w-full max-w-[54rem] flex-col gap-4',
    { bounded: platform.linuxDesktop }
  ]}
>
  <header class="flex flex-col items-center gap-1 text-center">
    <h1 class="text-level-2 font-bold">Choose what Uuli reads</h1>
    <p class="text-content-secondary text-body">
      {firstRun ? 'Choose sources, folders and what to share before the first scan.' : writer}
    </p>
  </header>

  {#if error}
    <p class="text-status-danger-label text-body text-center" role="alert">
      Uuli could not look around: {error}
    </p>
  {:else if !data}
    <p class="text-content-muted text-body flex items-center justify-center gap-2" role="status">
      <span class="flex gap-0.5" aria-hidden="true">
        {#each [0, 1, 2] as d (d)}
          <span
            class="think-dot bg-accent size-1.5 rounded-full"
            style:animation-delay="{d * 160}ms"
          ></span>
        {/each}
      </span>
      Looking around
    </p>
  {:else}
    <div class="source-options">
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section class="card in-turn px-4 py-2">
          <div class="flex min-h-10 items-center justify-between gap-2">
            <h2 class="text-body font-semibold">More context</h2>
            {#if showGroup}
              <Button
                size="sm"
                variant="quiet"
                onclick={() => (choice = withContent(choice, !allContent))}
              >
                {allContent ? 'Clear all three' : 'Include all three'}
              </Button>
            {/if}
          </div>
          {#each CONTENT as key (key)}{@render row(key)}{/each}
        </section>
        <section class="card in-turn px-4 py-2">
          <h2 class="text-body flex min-h-10 items-center font-semibold">
            {platform.os === 'win32' ? 'Notifications & activity' : 'Messages, calendar and mail'}
          </h2>
          {#each PERSONAL.filter((key) => platform.os === 'linux' || platform.can(READ_SOURCE[key])) as key (key)}{@render row(
              key
            )}{/each}
          {#if platform.can('people')}<PhotosChoice
              enabled={choice.photos === true}
              onchange={(photos) => (choice = { ...choice, photos })}
            />{#if data?.saved?.photos && !choice.photos}<p class="text-small text-content-muted">
                After the scan, you can delete saved face previews in Your people.
              </p>{/if}{/if}
          {#if firstRun && !platform.sample && (canNote || platform.linuxDesktop)}
            <NoteDay disabled={!canNote} apps={choice.sources.apps} bind:noteDay />
          {/if}
        </section>
      </div>
      <div class="card in-turn divide-border-subtle divide-y px-4">
        <details ontoggle={showOptions}>
          <summary class="text-small cursor-pointer py-3 font-medium">
            Basic sources <span class="text-content-muted ms-1">
              {basicCount} of {available.length}
            </span>
          </summary>
          <div class="pb-4">
            <SourceTiles
              options={basic}
              selected={choice.sources}
              onchange={(kind, on) => (choice = withSource(choice, kind, on))}
            />
          </div>
        </details>
        {#if data.folders.length}
          <details ontoggle={showOptions}>
            <summary class="text-small cursor-pointer py-3 font-medium">
              Folders <span class="text-content-muted ms-1">{places} of {data.folders.length}</span>
            </summary>
            <div class="pb-4">
              {#if data.folders.some((f) => f.redirected)}
                <p class="text-caption text-content-muted mb-2">
                  Redirected folders can include files from another computer. Select them only if
                  you want Uuli to read them.
                </p>
              {/if}
              <div class="flex flex-wrap gap-2">
                {#each data.folders as f (f.path)}
                  {const on = $derived(choice.folders.includes(f.path))}
                  <button
                    type="button"
                    aria-pressed={on}
                    onclick={() => setFolder(f.path, !on)}
                    title={f.kind === 'code'
                      ? `${f.path}: where ${f.repos} of your code projects live`
                      : platform.os === 'linux'
                        ? `${f.path} · Names, sizes and dates of files. Turn on Document text to include supported documents’ contents.`
                        : `${f.path}: file names, where downloads came from, and with documents on, what is inside`}
                    class="text-body pressable flex h-8.5 items-center gap-1.5 rounded-full border ps-2.5 pe-3.5 font-medium {on
                      ? 'bg-surface-inset border-border-strong text-content-primary'
                      : 'border-border-subtle text-content-muted hover:text-content-secondary hover:border-border-control'}"
                  >
                    <span class="flex size-4 items-center justify-center">
                      {#if on}
                        <Icon
                          name="check"
                          size={14}
                          stroke={2.6}
                          class="text-accent-label pop-in"
                        />
                      {:else}
                        <Icon name="plus" size={13} />
                      {/if}
                    </span>
                    {f.name}{#if f.redirected}
                      · Redirected{/if}{#if f.repos}<span class="text-content-muted font-normal">
                        {f.repos}
                        {f.repos === 1 ? 'project' : 'projects'}
                      </span>{/if}
                  </button>
                {/each}
              </div>
            </div>
          </details>
        {/if}
        {#if guards.length}
          <details ontoggle={showOptions}>
            <summary class="text-small cursor-pointer py-3 font-medium">
              Topics to leave out of drafts <span class="text-content-muted ms-1">
                {kept} of {guards.length}
              </span>
            </summary>
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p class="text-small text-content-secondary">
                Uuli can still use these topics in private answers.
              </p>
              <span class="text-small flex gap-1">
                <button
                  type="button"
                  class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
                  onclick={() => setAllGuards(true)}
                >
                  Select all
                </button>
                <button
                  type="button"
                  class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable h-7 rounded-8 px-2 font-medium"
                  onclick={() => setAllGuards(false)}
                >
                  Clear selection
                </button>
              </span>
            </div>
            <div class="flex flex-wrap gap-1.5 pb-4" title="Mark a topic only if it worries you">
              {#each guards as g (g.id)}
                {const marked = $derived(guardOn[g.id])}
                <button
                  type="button"
                  aria-pressed={marked}
                  onclick={() => (guardOn[g.id] = !guardOn[g.id])}
                  class="text-small pressable flex h-7 items-center gap-1.5 rounded-full border px-3 font-medium {marked
                    ? 'bg-surface-inset border-border-control text-content-primary'
                    : 'border-border-subtle text-content-muted'}"
                >
                  {CATEGORY_WORDS[g.category ?? ''] ?? g.phrase}
                  {#if marked}
                    <Icon name="check" size={12} stroke={2.6} class="text-accent-label pop-in" />
                  {/if}
                </button>
              {/each}
            </div>
          </details>
        {/if}
        {#if !firstRun && platform.can('full-disk-access') && disk.granted === false && (selected('mail') || selected('messages') || selected('calendar') || selected('searches'))}
          <div class="text-small flex min-h-11 items-center justify-between gap-2">
            <span>Some sources need Full Disk Access.</span>
            <Button size="sm" variant="secondary" onclick={onsettings}>Open Settings</Button>
          </div>
        {/if}
      </div>
      {#if firstRun && choice.agent}
        <Connected
          choice={{ ...choice, agent: choice.agent }}
          ai={AI_NAME[choice.agent.cli]}
          shareNames={false}
          saved={picks}
          ontool={(key, on) => (choice = { ...choice, [key]: on })}
          onchange={(next) => (picks = next)}
        />
      {/if}
    </div>
    <div class="flex shrink-0 flex-col items-center gap-2.5 pb-3">
      {#if count === 0 && !firstRun}
        <p class="text-content-secondary text-small" role="status">Choose at least one source.</p>
      {:else if selected('documents') && !places}
        <p class="text-content-secondary text-small" role="status">
          Choose a folder to read document text.
        </p>
      {/if}
      <Button size="lg" disabled={!canStart(choice)} busy={checking} onclick={start}>
        {firstRun ? 'Get Started' : 'Get to know me'}
      </Button>
      {#if firstRun}<Button variant="quiet" disabled={checking} onclick={onback}>Back</Button>{/if}
      {#if firstRun}<footer class="text-center text-small text-content-secondary max-w-[42rem]">
          {setupDisclosure(choice, picks, choice.agent ? AI_NAME[choice.agent.cli] : '', w.system)}
        </footer>{/if}
    </div>
  {/if}
</div>

<style>
  .source-options {
    display: contents;
  }
  /* Keep the heading and the next step visible as each group opens.
     Very short windows and phone widths keep a single scrolling page. */
  @media (min-width: 701px) and (min-height: 500px) {
    .bounded {
      min-block-size: 0;
      flex: 1;
    }
    .bounded .source-options {
      min-block-size: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: inherit;
      margin: -0.25rem -0.625rem;
      padding: 0.625rem;
      scroll-padding-block: 0.625rem;
      mask-image: linear-gradient(
        to bottom,
        transparent,
        black 0.625rem,
        black calc(100% - 0.625rem),
        transparent
      );
    }
    .bounded .source-options > div {
      flex-shrink: 0;
    }
  }
  @media (max-height: 720px) and (min-width: 701px) {
    .access {
      gap: 0.5rem;
    }
    .access .min-h-11,
    .access .min-h-10 {
      min-height: 2.375rem;
    }
    .access summary {
      padding-block: 0.5rem;
    }
  }
</style>
