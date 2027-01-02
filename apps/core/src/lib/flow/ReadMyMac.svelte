<script lang="ts">
  import NoteDay from './NoteDay.svelte';
  import { mayNote } from './day-choice.ts';
  import type { AccessChoice } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { api, type SourcesAnswer } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { FullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import SetupInfo from './SetupInfo.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import {
    readyOptions,
    withContent,
    withRead,
    quickChoice,
    readsLine,
    type PrivacyMode,
    type ReadsAnswer
  } from './read-my-mac.ts';

  let {
    firstRun = false,
    onsettings,
    noteDay = $bindable(false),
    resume = $bindable(),
    answer,
    mode,
    agentKey,
    onstart,
    onchoose
  }: {
    firstRun?: boolean;
    onsettings: () => void;
    noteDay?: boolean;
    resume: AccessChoice | null;
    /** The answer about messages and the calendar; null on a run again, which keeps what was saved. */
    answer: ReadsAnswer;
    mode?: PrivacyMode;
    agentKey?: string;
    onstart: (choice: AccessChoice) => void;
    onchoose: (choice: AccessChoice) => void;
  } = $props();

  const w = $derived(platform.words);
  let data = $state<SourcesAnswer | null>(null);
  const disk = new FullDisk();
  let error = $state('');

  onMount(async () => {
    try {
      const [sources] = await Promise.all([api.sources(), disk.check()]);
      data = sources;
    } catch (e) {
      error = String(e);
    }
  });

  const choice = $derived(
    resume ??
      (data
        ? quickChoice({
            data,
            mode,
            can: (id) => platform.can(id),
            answer,
            fullDisk: !!disk.granted,
            agentKey
          })
        : null)
  );
  const shared = $derived(
    data?.folders
      .filter((f) => f.redirected && !choice?.folders.includes(f.path))
      .map((f) => f.name) ?? []
  );
  const options = $derived(
    mode === 'connected' && choice ? readyOptions(choice, platform.can('mail')) : null
  );
  const canAdd = $derived(
    options &&
      ((options.content && !choice?.deep?.documents) || (options.mail && !choice?.deep?.mail))
  );
  const missingChoice = $derived(
    choice &&
      (!Object.values(choice.sources).some(Boolean) ||
        (choice.deep?.documents && choice.sources.files && !choice.folders.length))
  );
  const line = $derived(choice && data ? readsLine(choice, data.agents, w) : '');
</script>

<svelte:window onfocus={disk.check} />

<div class="mx-auto flex w-full max-w-[36rem] flex-col items-center gap-5 text-center">
  <h1 class="text-level-2 font-bold tracking-tight text-balance">
    Uuli is ready to get to know you
  </h1>
  {#if error}
    <p class="text-status-danger-label text-body" role="alert">
      Uuli could not look around: {error}
    </p>
  {:else}
    <div class="text-content-secondary text-body max-w-[30rem] text-balance">
      Uuli will spend the next few minutes learning about you from your computer, and share what it
      found.
      {#if choice}
        <span class="inline-flex align-middle">
          <SetupInfo title="What Uuli will read and share">
            <p>{line}</p>
            <p>Review individual sources and folders under “Choose what it reads”.</p>
          </SetupInfo>
        </span>
      {/if}
    </div>
  {/if}
  {#if shared.length}
    <p class="text-small text-content-secondary max-w-[29rem] text-balance">
      Windows redirects {shared.join(', ')}. These folders may be shared with another computer. Uuli
      will skip them unless you select them in “Choose what it reads”.
    </p>
  {/if}
  {#if options && choice}
    {const current = $derived(choice)}
    <div class="text-small text-content-secondary flex w-full max-w-[28rem] flex-col text-start">
      {#if options.content}
        <label class="flex cursor-pointer items-center justify-between gap-4 py-2">
          Document text, browser history and searches, and the first prompt in each AI session
          <Toggle
            label="Include document text, browser history and searches, and first AI prompts"
            checked={!!current.deep?.documents}
            onchange={(on) => (resume = withContent(current, on))}
          />
        </label>
      {/if}
      {#if options.mail}
        <label class="flex cursor-pointer items-center justify-between gap-4 py-2">
          Apple Mail messages and attachment names
          <Toggle
            label="Include Apple Mail messages"
            checked={!!current.deep?.mail}
            onchange={(on) => (resume = withRead(current, 'mail', on))}
          />
        </label>
      {/if}
      {#if options.all.deep?.mail && disk.granted === false}
        <div class="flex items-center justify-between gap-2">
          <span>Apple Mail needs Full Disk Access.</span>
          <Button size="sm" variant="secondary" onclick={onsettings}>Open Settings</Button>
        </div>
      {/if}
    </div>
  {/if}
  <div class="flex flex-col items-center gap-2 pt-1">
    {#if missingChoice}
      <p class="text-small text-content-secondary" role="status">
        Review your sources and folders before scanning.
      </p>
    {/if}
    <Button
      size="lg"
      disabled={!choice || !!missingChoice}
      onclick={() => choice && onstart(choice)}
    >
      Read my {w.computer}
    </Button>
    {#if firstRun && canAdd && options}
      {const all = $derived(options.all)}
      <Button size="lg" variant="secondary" disabled={!!missingChoice} onclick={() => onstart(all)}>
        Turn on all scan options and read my {w.computer}
      </Button>
    {/if}
    <Button variant="quiet" disabled={!choice} onclick={() => choice && onchoose(choice)}>
      Choose what it reads
    </Button>
  </div>
  {#if firstRun && !platform.sample && mayNote(choice, true, platform.os)}<NoteDay
      bind:noteDay
    />{/if}
</div>
