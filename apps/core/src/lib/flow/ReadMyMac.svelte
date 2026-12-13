<script lang="ts">
  import type { AccessChoice } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { api, type SourcesAnswer } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import SetupInfo from './SetupInfo.svelte';
  import { quickChoice, readsLine, type PrivacyMode, type ReadsAnswer } from './read-my-mac.ts';

  /**
   * The scan introduction and a summary of the current choices. The defaults stand in for the 41 controls
   * of the access screen, which "Choose what it reads" opens as it was, starting from this choice.
   */
  let {
    answer,
    mode,
    agentKey,
    onstart,
    onchoose
  }: {
    /** The answer about messages and the calendar; null on a run again, which keeps what was saved. */
    answer: ReadsAnswer;
    mode?: PrivacyMode;
    agentKey?: string;
    onstart: (choice: AccessChoice) => void;
    onchoose: (choice: AccessChoice) => void;
  } = $props();

  const w = $derived(platform.words);
  let data = $state<SourcesAnswer | null>(null);
  let fullDisk = $state(false);
  let error = $state('');

  onMount(async () => {
    try {
      const [sources, disk] = await Promise.all([
        api.sources(),
        fetch('/api/fulldisk')
          .then((r) => r.json() as Promise<{ granted?: boolean }>)
          .catch(() => ({ granted: false }))
      ]);
      fullDisk = !!disk.granted;
      data = sources;
    } catch (e) {
      error = String(e);
    }
  });

  const choice = $derived(
    data
      ? quickChoice({ data, mode, can: (id) => platform.can(id), answer, fullDisk, agentKey })
      : null
  );
  const line = $derived(choice && data ? readsLine(choice, data.agents, w) : '');
</script>

<div class="mx-auto flex w-full max-w-[36rem] flex-col items-center gap-5 text-center">
  <h1 class="text-level-2 font-bold tracking-tight">Uuli is ready to get to know you</h1>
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
            <p>
              Document contents, browser searches, Mail and AI prompts are optional. Review them
              under “Choose what it reads”.
            </p>
          </SetupInfo>
        </span>
      {/if}
    </div>
  {/if}
  <div class="flex flex-col items-center gap-2 pt-1">
    <Button size="lg" disabled={!choice} onclick={() => choice && onstart(choice)}>
      Read my {w.computer}
    </Button>
    <Button variant="quiet" disabled={!choice} onclick={() => choice && onchoose(choice)}>
      Choose what it reads
    </Button>
  </div>
  {#if answer?.yes}
    <p class="text-small text-content-muted max-w-[28rem] text-balance">
      Note my day will start after the scan. You can pause it in Settings. AI sharing is separate.
    </p>
  {/if}
</div>
