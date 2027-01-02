<script lang="ts">
  import { onMount } from 'svelte';
  import { slide } from 'svelte/transition';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import {
    FOLDER_LINE,
    askFolder,
    folderAccess,
    type FolderAccess,
    type FolderRow
  } from './folder-access.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * The Mac settings that give Uuli the fullest picture, in Settings, each skippable. The first run
   * asks for Full Disk Access with the yes to messages and the calendar, and for the folders on
   * their own step (`AskFolders.svelte`); here each can be given later.
   *
   * One list on one surface: the step you are on is open and holds the only filled button; a step
   * that is settled folds to one line. When macOS says a permission arrived, its number becomes a
   * tick that draws itself, the step folds, and the next one opens without a click. Any line opens
   * again if you change your mind.
   */

  interface Status {
    fullDisk: boolean;
    accessibility: boolean;
    calendars: string[];
    messages: boolean;
    app: boolean;
  }
  let status = $state<Status | null>(null);
  /** Desktop, Documents and Downloads, each as Uuli may read it now. */
  let folders = $state<FolderRow[]>([]);
  let allowing = $state(false);
  let checking = $state(false);
  /** Steps the person chose to skip or marked done by hand. */
  let settled = $state<Record<string, 'skipped' | 'done'>>({});
  /** Steps that turned on while this screen was open: their tick draws itself, once. */
  let fresh = $state<Record<string, boolean>>({});
  /** A step the person opened by hand; otherwise the first one still to do is open. */
  let { target = '' }: { target?: string } = $props();
  let picked = $state<string | null>(null);
  $effect(() => {
    if (target.startsWith('permission-')) picked = target.slice('permission-'.length);
  });
  /** Said aloud when a step settles. */
  let said = $state('');

  async function check() {
    checking = true;
    const was = status;
    const r = await fetch('/api/setup');
    if (r.ok) status = await r.json();
    folders = await folderAccess()
      .then((a) => a.folders)
      .catch(() => folders);
    checking = false;
    if (!was || !status) return;
    // A permission that arrived while you were away: mark it, say it.
    for (const [id, key, name] of [
      ['fulldisk', 'fullDisk', 'Full Disk Access'],
      ['accessibility', 'accessibility', 'Accessibility']
    ] as const)
      if (status[key] && !was[key]) arrived(id, `${name} is on.`);
  }

  function arrived(id: string, words: string) {
    fresh[id] = true;
    said = words;
    if (picked === id) picked = null;
  }

  /** macOS shows one question at a time, so the folders are asked in turn. */
  async function allowFolders() {
    allowing = true;
    for (const row of folders) {
      if (row.access === 'allowed' || row.access === 'denied') continue;
      row.access = 'asking';
      let a: FolderAccess = await askFolder(row.id);
      while (a === 'asking') {
        await new Promise((r) => setTimeout(r, 1000));
        a = await askFolder(row.id);
      }
      row.access = a;
    }
    allowing = false;
    if (folders.every((f) => f.access === 'allowed')) arrived('folders', 'Your files: allowed.');
  }

  function settleStep(id: string, how: 'skipped' | 'done', title: string) {
    settled[id] = how;
    picked = null;
    if (how === 'done') arrived(id, `${title}: done.`);
    else said = `${title}: skipped.`;
  }

  function reopen(id: string) {
    delete settled[id];
    delete fresh[id];
    picked = id;
  }

  async function open(pane: string) {
    await fetch('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ open: pane })
    });
  }

  onMount(() => {
    void check();
    // Coming back from System Settings: look again.
    const again = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  });

  const steps = $derived([
    {
      id: 'fulldisk',
      title: 'Full Disk Access',
      why: `Lets Uuli read Messages, WhatsApp, your calendar, Photos, Safari and Screen Time, on this ${w.computer}. Without it Uuli sees apps, files and code, but not your conversations or your week.`,
      how: 'In System Settings, Privacy & Security, Full Disk Access: switch on Uuli.',
      done: !!status?.fullDisk,
      pane: 'fulldisk'
    },
    {
      id: 'folders',
      title: 'Your files',
      why: `Your Documents, Desktop and Downloads show Uuli what you work on. ${w.system} asks before any app reads them. Full Disk Access covers them too.`,
      how: folders.some((f) => f.access === 'denied')
        ? `In ${w.settingsApp}, Privacy & Security, Files and Folders: under Uuli, switch on each folder.`
        : 'Uuli asks for each folder in turn. Choose Allow.',
      done:
        !!status?.fullDisk || (folders.length > 0 && folders.every((f) => f.access === 'allowed')),
      pane: 'files'
    },
    {
      id: 'accessibility',
      title: 'Accessibility',
      why: 'Lets you call Uuli from any app: it reads what you selected and writes a draft into the box you were typing in. It never presses send.',
      how: 'In System Settings, Privacy & Security, Accessibility: switch on Uuli.',
      done: !!status?.accessibility,
      pane: 'accessibility'
    },
    {
      id: 'accounts',
      title: 'Your calendars',
      why: status?.calendars.length
        ? `Uuli can see ${status.calendars.length} calendar${status.calendars.length === 1 ? '' : 's'}: ${status.calendars.slice(0, 4).join(', ')}${status.calendars.length > 4 ? ' and more' : ''}. If your work calendar is missing, add its account.`
        : `Uuli reads the calendars in the ${w.computer}’s Calendar app. If your work or Google calendar is not there yet, add the account so Uuli can see your week.`,
      how: 'In System Settings, Internet Accounts: add Google or Microsoft and turn on Calendars.',
      done: false,
      pane: 'accounts'
    },
    {
      id: 'notifications',
      title: 'Message previews for chat apps',
      why: 'Slack, Teams and Discord keep their messages in places Uuli cannot read, but their alerts carry the text. With previews on, Uuli can catch an ask in Slack.',
      how: 'In System Settings, Notifications: for each chat app, set Show previews to Always.',
      done: false,
      pane: 'notifications'
    }
  ]);
  /** Every step is a macOS permission. Elsewhere each stays in view, greyed, with the reason. */
  const works = $derived(platform.can('setup-permissions'));
  const isDone = (s: { id: string; done: boolean }) => s.done || settled[s.id] === 'done';
  const isSettled = (s: { id: string; done: boolean }) => s.done || !!settled[s.id] || !works;
  const left = $derived(steps.filter((s) => !isSettled(s)).length);
  /** The open step: the one picked by hand, else the first still to do. */
  const openId = $derived(
    picked && steps.some((s) => s.id === picked)
      ? picked
      : (steps.find((s) => !isSettled(s))?.id ?? null)
  );
</script>

<div class="flex flex-col gap-2">
  {#if status && works}
    <p class="text-content-secondary text-small">
      {left
        ? `${left === 1 ? 'One thing' : `${left} things`} would give Uuli a fuller picture. Skip any of them.`
        : 'Uuli has what it needs.'}
    </p>
  {/if}
  <p class="sr-only" role="status">{said}</p>

  <ol class="card flex flex-col p-1.5" aria-label="Things to set up">
    {#each steps as s, i (s.id)}
      {const done = $derived(isDone(s))}
      {const skipped = $derived(settled[s.id] === 'skipped')}
      {const isOpen = $derived(openId === s.id)}
      <li
        id="permission-{s.id}"
        tabindex="-1"
        class="rounded-10 {isOpen ? 'bg-surface-card-hover' : ''}"
      >
        <button
          type="button"
          class="row flex w-full items-center gap-3 px-3 py-2.5 text-start"
          aria-expanded={isOpen}
          aria-controls="setup-{s.id}"
          onclick={() => (picked = isOpen ? null : s.id)}
        >
          <span
            class="text-caption relative flex size-6 shrink-0 items-center justify-center rounded-full font-semibold tabular-nums transition-colors duration-(--motion-base) {done
              ? 'bg-status-success text-content-inverted'
              : isOpen
                ? 'bg-accent-surface text-accent-label'
                : 'bg-surface-inset text-content-secondary'}"
            aria-hidden="true"
          >
            {#if done}
              {#if fresh[s.id]}
                <span
                  class="ring-out border-status-success pointer-events-none absolute inset-0 rounded-full border-2"
                ></span>
              {/if}
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="3.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="m5 12.5 4.5 4.5L19 7.5" class={fresh[s.id] ? 'draw-in' : ''} />
              </svg>
            {:else}
              {i + 1}
            {/if}
          </span>
          <span
            class="text-body min-w-0 flex-1 font-semibold {skipped || !works
              ? 'text-content-secondary'
              : ''}"
          >
            {s.title}
          </span>
          {#if !works}
            <Unavailable feature="setup-permissions" />
          {:else if done}
            <span class="text-status-success-label text-small {fresh[s.id] ? 'pop-in' : ''}">
              {s.done ? 'On' : 'Done'}
            </span>
          {:else if skipped}
            <span class="text-content-muted text-small">Skipped</span>
          {/if}
          <Icon
            name="chevron-down"
            size={15}
            class="text-content-muted ease-out-soft transition-transform duration-(--motion-base) {isOpen
              ? 'rotate-180'
              : ''}"
          />
        </button>
        {#if isOpen}
          <div id="setup-{s.id}" class="ps-12 pe-3 pb-3.5" transition:slide={{ duration: ms(220) }}>
            <p class="text-content-secondary text-body">{s.why}</p>
            {#if !done}
              <p class="text-content-muted text-small mt-1.5">{s.how}</p>
              {#if s.id === 'folders'}
                <ul class="mt-2 flex flex-col" aria-label="Your folders">
                  {#each folders as f (f.id)}
                    <li class="text-small flex items-center justify-between gap-3 py-1">
                      <span>{f.name}</span>
                      <span
                        class="flex items-center gap-1 {f.access === 'allowed'
                          ? 'text-status-success-label'
                          : 'text-content-secondary'}"
                        role="status"
                      >
                        {#if f.access === 'allowed'}
                          <Icon name="check" size={14} stroke={2.6} />
                        {/if}
                        {FOLDER_LINE[f.access]}
                      </span>
                    </li>
                  {/each}
                </ul>
              {/if}
              <div class="mt-3 flex flex-wrap items-center gap-2">
                {#if s.id === 'folders' && !folders.some((f) => f.access === 'denied')}
                  <Button size="sm" busy={allowing} disabled={!works} onclick={allowFolders}>
                    Allow these folders
                  </Button>
                {:else}
                  <Button size="sm" disabled={!works} onclick={() => open(s.pane)}>
                    Open {w.settingsApp}
                  </Button>
                {/if}
                {#if s.id === 'folders'}
                  <!-- Allow, or Files and Folders in System Settings, settles it. -->
                {:else if s.id === 'fulldisk' || s.id === 'accessibility'}
                  <Button
                    size="sm"
                    variant="secondary"
                    busy={checking}
                    disabled={!works}
                    onclick={check}
                  >
                    I switched it on
                  </Button>
                {:else}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!works}
                    onclick={() => settleStep(s.id, 'done', s.title)}
                  >
                    Done
                  </Button>
                {/if}
                {#if skipped}
                  <Button size="sm" variant="quiet" onclick={() => (picked = null)}>
                    Leave it skipped
                  </Button>
                {:else if works}
                  <Button
                    size="sm"
                    variant="quiet"
                    onclick={() => settleStep(s.id, 'skipped', s.title)}
                  >
                    Skip
                  </Button>
                {/if}
              </div>
              {#if works && !status?.app && (s.id === 'fulldisk' || s.id === 'folders' || s.id === 'accessibility')}
                <p class="text-content-muted text-caption mt-2">
                  In development, macOS asks about the terminal that runs Uuli, not Uuli itself.
                </p>
              {/if}
            {:else if settled[s.id] === 'done'}
              <div class="mt-2.5">
                <Button size="sm" variant="quiet" class="-ms-2.5" onclick={() => reopen(s.id)}>
                  Not done yet
                </Button>
              </div>
            {/if}
          </div>
        {/if}
      </li>
    {/each}
  </ol>
</div>
