<script lang="ts">
  import { onMount } from 'svelte';
  import { FULL_DISK_RETURN } from './setup-script.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    FOLDER_LINE,
    selectedFolders,
    folderAccess,
    askFolder,
    skipFolders,
    type FolderRow
  } from './folder-access.ts';

  /**
   * Before Uuli reads anything: Desktop, Documents and Downloads. macOS asks before any app reads
   * them, so Uuli asks here, where the person expects it, never from a read in the background.
   * Full Disk Access covers all three in one switch; Allow these folders brings up macOS's own
   * question for each, one at a time; Skip leaves them out until they allow them in Settings.
   */
  let {
    choice,
    ondone,
    onsettings,
    allowing = $bindable()
  }: {
    choice: import('@uuli/contract').AccessChoice;
    ondone: (granted: boolean) => void;
    onsettings: () => void;
    allowing: boolean;
  } = $props();

  const w = $derived(platform.words);
  let rows = $state<FolderRow[]>([]);
  let fullDisk = $state(false);
  /** Back from System Settings without Full Disk Access. */
  let notYet = $state(false);
  let wentToSettings = false;
  let asking = $state(false);
  let active = true;
  let skipping = $state(false);
  let skipFailed = $state(false);

  const answered = $derived(
    rows.length > 0 && rows.every((r) => r.access === 'allowed' || r.access === 'denied')
  );

  async function look() {
    const now = await folderAccess().catch(() => null);
    if (!now) {
      if (active) allowing = false;
      return;
    }
    if (!active) return;
    rows = selectedFolders(choice, now.folders);
    fullDisk = now.fullDisk;
    if (fullDisk && wentToSettings && !allowing) ondone(true);
  }

  /** macOS shows one question at a time, so the folders are asked in turn. */
  async function allow() {
    if (asking || !rows.length) return;
    wentToSettings = false;
    allowing = true;
    asking = true;
    for (const row of rows) {
      if (!active) return;
      if (row.access === 'allowed' || row.access === 'denied') continue;
      row.access = 'asking';
      let a = await askFolder(row.id);
      // The question is up: look again every second until the person answers.
      while (a === 'asking') {
        await new Promise((r) => setTimeout(r, 1000));
        if (!active) return;
        a = await askFolder(row.id);
      }
      row.access = a;
    }
    asking = false;
    if (active && answered) ondone(false);
  }

  async function skip() {
    if (skipping) return;
    skipping = true;
    wentToSettings = false;
    skipFailed = !(await skipFolders());
    skipping = false;
    if (active && !skipFailed) ondone(false);
  }

  function settings() {
    wentToSettings = true;
    onsettings();
  }

  onMount(() => {
    void look();
    // Back from System Settings: look again, and go on once Full Disk Access is on.
    const again = async () => {
      if (document.visibilityState !== 'visible' || !wentToSettings || allowing) return;
      await look();
      notYet = !fullDisk;
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  });
</script>

<div class="mx-auto flex w-full max-w-[36rem] flex-col items-center gap-5 text-center">
  <h1 class="text-level-2 font-bold tracking-tight">Allow access on your Mac</h1>
  <p class="text-content-secondary text-body text-balance">
    Full Disk Access lets Uuli read protected sources like Messages, Calendar, Apple Mail and
    Safari. Uuli will only scan what you selected.
  </p>
  {#if skipFailed}<p class="text-status-danger-label text-small" role="alert">
      Couldn’t save your folder choice. Try skipping again.
    </p>{/if}
  {#if !allowing}
    <div class="card flex flex-col items-center gap-3 p-6">
      <p class="text-body font-medium">
        In Privacy &amp; Security, turn on Full Disk Access for Uuli.
      </p>
      <Button size="lg" disabled={skipping} onclick={settings}>Open {w.settingsApp}</Button>
      {#if notYet}
        <p class="text-content-secondary text-small max-w-[30rem]" role="status">
          Full Disk Access is still off for Uuli. Check the switch in {w.settingsApp}, or allow just
          these folders.
        </p>
      {:else}
        <p class="text-content-secondary text-small max-w-[30rem] text-balance">
          {FULL_DISK_RETURN}
        </p>
      {/if}
      {#if rows.some((row) => row.access === 'unknown' || row.access === 'skipped')}
        <Button variant="secondary" disabled={skipping} onclick={allow}>
          Allow just {rows.map((row) => row.name).join(', ')}
        </Button>
      {/if}
      <Button variant="quiet" busy={skipping} onclick={skip}>Skip for now and go</Button>
      <p class="text-small text-content-secondary">
        Skipping uses only what your Mac already allows.
      </p>
    </div>
  {:else}
    <ul class="card flex w-full flex-col p-1.5 text-start" aria-label="Your folders">
      {#each rows as row (row.id)}
        <li class="flex min-h-11 items-center justify-between gap-3 px-3">
          <span class="text-body font-medium">{row.name}</span>
          <span
            class="text-small flex items-center gap-1 {row.access === 'allowed'
              ? 'text-status-success-label'
              : 'text-content-secondary'}"
            role="status"
          >
            {#if row.access === 'allowed'}
              <Icon name="check" size={14} stroke={2.6} class="pop-in" />
            {/if}
            {FOLDER_LINE[row.access]}
          </span>
        </li>
      {/each}
    </ul>
    {#if rows.some((r) => r.access === 'denied')}
      <p class="text-content-muted text-small max-w-[30rem]">
        To allow one later: {w.settingsApp}, Privacy & Security, Files and Folders, Uuli.
      </p>
    {/if}
    {#if !answered && !asking && rows.length}
      <Button size="lg" disabled={skipping} onclick={allow}>
        Continue with the remaining folders
      </Button>
      <Button variant="quiet" busy={skipping} onclick={skip}>Skip the remaining folders</Button>
    {:else}
      <Button size="lg" disabled={!answered} onclick={() => ondone(false)}>Continue</Button>
    {/if}
  {/if}
</div>
