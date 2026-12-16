<script lang="ts">
  import { onMount } from 'svelte';
  import { FULL_DISK_RETURN } from './setup-script.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    FOLDER_LINE,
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
    ondone,
    onsettings,
    allowing = $bindable()
  }: { ondone: () => void; onsettings: () => void; allowing: boolean } = $props();

  const w = $derived(platform.words);
  let rows = $state<FolderRow[]>([]);
  let fullDisk = $state(false);
  /** Back from System Settings without Full Disk Access. */
  let notYet = $state(false);
  let wentToSettings = false;
  let asking = $state(false);
  let active = true;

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
    rows = now.folders;
    fullDisk = now.fullDisk;
    if (fullDisk) ondone();
  }

  /** macOS shows one question at a time, so the folders are asked in turn. */
  async function allow() {
    if (asking || !rows.length) return;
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
  }

  async function skip() {
    await skipFolders();
    ondone();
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
  <h1 class="text-level-2 font-bold tracking-tight">Let Uuli see your files</h1>
  <p class="text-content-secondary text-body">
    Your Documents, Desktop and Downloads show Uuli what you work on. {w.system} asks before any app reads
    them. Uuli reads names and dates, keeps them on this {w.computer}, and reads document text only
    in the folders you pick.
  </p>

  {#if !allowing}
    <div class="flex flex-col items-center gap-2 pt-1">
      <Button size="lg" onclick={settings}>Turn on Full Disk Access</Button>
      <p class="text-content-muted text-small max-w-[30rem]">
        One switch in {w.settingsApp} covers these folders, Screen Time and Safari.
      </p>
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
      <Button variant="secondary" disabled={!rows.length} onclick={allow}>
        Allow just these folders
      </Button>
      <Button variant="quiet" onclick={skip}>Skip</Button>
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
      <Button size="lg" onclick={allow}>Continue with the remaining folders</Button>
      <Button variant="quiet" onclick={skip}>Skip the remaining folders</Button>
    {:else}
      <Button size="lg" disabled={!answered} onclick={ondone}>Continue</Button>
    {/if}
  {/if}
</div>
