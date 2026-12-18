<script lang="ts">
  import type { Snippet } from 'svelte';
  import { clock } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import type { WorkSession } from './work.svelte.ts';

  let {
    session,
    post,
    busy,
    activity,
    answering,
    read
  }: {
    session: WorkSession;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    busy: boolean;
    activity?: Snippet;
    answering: boolean;
    read: () => Promise<void>;
  } = $props();

  const uid = $props.id();
  const until = $derived(clock(new Date(session.ends)));
  const pending = $derived(!!session.requestId && session.commands && !session.commandsFine);
  const folder = $derived(session.folder.split('/').at(-1));
  const count = $derived(session.files.length);
  const total = $derived(count + session.excluded);
  let panel = $state<'details' | 'changes' | null>(null);
  let message = $state('');
  let detailsButton: HTMLButtonElement;
  let changesButton = $state<HTMLButtonElement>();
  let confirming = $state(false);
  let checking = $state(false);

  async function checkBeforeEnding() {
    checking = true;
    try {
      await read();
      confirming = true;
    } finally {
      checking = false;
    }
  }

  function close() {
    const trigger = panel === 'changes' ? changesButton : detailsButton;
    panel = null;
    (trigger ?? detailsButton).focus();
  }

  async function commit(e: SubmitEvent) {
    e.preventDefault();
    if (busy || session.blocked || session.unavailable || !count) return;
    if (
      await post({
        session: session.id,
        review: session.review,
        commit: message.trim() || 'Changes made with Uuli'
      })
    ) {
      message = '';
      panel = null;
    }
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (
      panel &&
      e.key === 'Escape' &&
      !e.defaultPrevented &&
      !e.isComposing &&
      !document.querySelector('dialog[open], [aria-modal="true"]')
    )
      close();
  }}
/>

{#snippet paths(files: string[])}
  <ul
    class="text-caption border-border-subtle bg-surface-page rounded-10 divide-border-subtle max-h-[15vh] overflow-y-auto divide-y border"
  >
    {#each files as path (path)}
      <li class="flex items-start gap-2 px-3 py-2">
        <Icon name="file" size={15} class="text-content-muted shrink-0" />
        <span class="copyable min-w-0 font-mono break-all">{path}</span>
      </li>
    {/each}
  </ul>
{/snippet}

{#if confirming}
  <Confirm
    title="End this work session?"
    confirm="End session"
    danger={false}
    {busy}
    oncancel={() => (confirming = false)}
    onconfirm={async () => {
      if (!busy && (await post({ stop: true, session: session.id }))) confirming = false;
    }}
  >
    {#if session.unavailable}
      <p>Uuli couldn’t check Git for uncommitted changes.</p>
    {:else if total}
      <p class="font-medium text-content-primary">
        {total.toLocaleString()}
        {total === 1 ? 'file from this session has' : 'files from this session have'} uncommitted changes.
      </p>
    {/if}
    {#if session.excluded}
      <p>Some files need separate review in Git.</p>
    {/if}
    <p>
      Session permissions end. {session.isolated
        ? 'Your worktree, branch and edits stay on this Mac.'
        : 'Your files stay in this folder.'} Nothing gets committed or deleted.
    </p>
    {#if answering}
      <p>To interrupt the current answer, use Stop answering.</p>
    {/if}
    {#if count || session.excluded || session.unavailable}
      <button
        type="button"
        disabled={busy}
        class="text-accent-label self-start font-medium hover:underline"
        onclick={() => {
          confirming = false;
          panel = 'changes';
        }}
      >
        Review changes first
      </button>
    {/if}
  </Confirm>
{/if}

{#snippet endSession()}
  <Button
    variant="quiet"
    size="sm"
    disabled={busy}
    title={session.isolated ? 'Keep the worktree and branch for later' : undefined}
    busy={checking}
    onclick={checkBeforeEnding}
  >
    End session
  </Button>
{/snippet}

<section
  aria-label="Work session"
  class="text-small mx-auto mb-2 w-full max-w-[44rem] {pending || panel ? 'card' : ''}"
>
  {#if pending}
    <div
      class="border-border-subtle flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b px-3.5 py-3"
    >
      <div class="flex min-w-0 flex-[1_1_21rem] items-center gap-3">
        <span
          class="bg-accent-surface text-accent-label rounded-10 grid size-9 shrink-0 place-items-center"
        >
          <Icon name="key" size={19} />
        </span>
        <div role="status" class="min-w-0">
          <h3 class="text-body font-semibold">Allow commands for this session?</h3>
          <p class="text-content-secondary mt-0.5">
            They can edit files in this {session.isolated ? 'worktree' : 'folder'} until
            <span class="whitespace-nowrap">{until}.</span>
          </p>
        </div>
      </div>
      <div class="ms-auto flex flex-wrap items-center justify-end gap-1.5">
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          onclick={() =>
            void post({ session: session.id, requestId: session.requestId, skipCommands: true })}
        >
          Not now
        </Button>
        <Button
          size="sm"
          class="bg-accent-label hover:bg-accent-label h-8 px-3 hover:brightness-110"
          disabled={busy}
          onclick={() =>
            void post({ session: session.id, requestId: session.requestId, commandsFine: true })}
        >
          Allow and continue
        </Button>
      </div>
    </div>
  {/if}

  <div
    class="text-content-muted flex flex-wrap items-center gap-x-2 gap-y-1 {pending || panel
      ? 'p-1.5'
      : ''}"
  >
    <div class="flex min-w-0 flex-[1_1_19rem] items-center gap-1">
      <button
        type="button"
        bind:this={detailsButton}
        class="pressable row flex min-w-0 items-center gap-1.5 px-2 py-1.5 text-start font-medium hover:text-content-primary {panel ===
        'details'
          ? 'bg-surface-inset text-content-primary'
          : ''}"
        aria-expanded={panel === 'details'}
        aria-label={'Session details for ' + session.folder}
        title={[session.folder, session.branch].filter(Boolean).join(' · ')}
        onclick={() => (panel = panel === 'details' ? null : 'details')}
      >
        <Icon name={session.isolated ? 'layers' : 'folder'} size={15} class="shrink-0" />
        <span class="truncate">{folder}</span>
        <Icon
          name={panel === 'details' ? 'chevron-down' : 'chevron-right'}
          size={14}
          class="shrink-0"
        />
      </button>
      {#if count || session.excluded || session.unavailable || panel === 'changes'}
        <button
          type="button"
          bind:this={changesButton}
          class="pressable row text-accent-label text-caption shrink-0 px-2 py-1.5 font-medium {panel ===
          'changes'
            ? 'bg-accent-surface'
            : ''}"
          aria-expanded={panel === 'changes'}
          onclick={() => (panel = panel === 'changes' ? null : 'changes')}
        >
          {panel === 'changes'
            ? 'Hide changes'
            : session.blocked || session.unavailable
              ? 'Check files'
              : 'Review changes'}
        </button>
      {/if}
    </div>
    {#if activity}{@render activity()}{/if}
    {#if !answering}
      {#if !pending}
        <span class="text-caption ms-auto">
          {#if session.commands}{session.commandsFine ? 'Commands on' : 'Commands off'} ·
          {/if}Until {until}
        </span>
      {/if}
      {@render endSession()}
    {/if}
  </div>
  {#if panel}
    <div class="border-border-subtle max-h-[35vh] overflow-y-auto border-t px-3.5 pb-3.5">
      <div class="bg-surface-card sticky top-0 flex items-center gap-2 py-2">
        <h3 class="text-body font-semibold">
          {#if panel === 'details'}Session details
          {:else if session.unavailable || !total}Session changes
          {:else}{total.toLocaleString()} {total === 1 ? 'changed file' : 'changed files'}{/if}
        </h3>
        {#if panel === 'changes' && session.branch}
          <span
            class="text-caption text-content-muted min-w-0 flex-1 truncate font-mono"
            title={session.branch}
          >
            {session.branch}
          </span>
        {/if}
        <Button
          variant="quiet"
          size="sm"
          class="ms-auto w-7 px-0"
          aria-label={panel === 'details' ? 'Close session details' : 'Close changes'}
          title="Close (Esc)"
          onclick={close}
        >
          <Icon name="x" size={16} />
        </Button>
      </div>
      {#if panel === 'changes'}
        {#if session.unavailable}
          <p role="status">
            Uuli couldn’t check Git. <Button variant="quiet" size="sm" onclick={() => void read()}>
              Try again
            </Button>
          </p>
        {:else}
          {#if count}
            <p class="text-small mb-1.5 font-medium">
              {session.blocked ? 'Needs review' : 'Included in this commit'} · {count.toLocaleString()}
            </p>
            {@render paths(session.files)}
          {/if}
          {#if session.excluded}
            <details class="text-small mt-2">
              <summary class="text-content-secondary cursor-pointer font-medium py-1">
                Excluded from this commit · {session.excluded.toLocaleString()}
              </summary>
              {#each session.exclusions as group}
                <p class="text-caption text-content-secondary my-1.5">{group.reason}</p>
                {@render paths(group.paths)}
              {/each}
              <p class="text-caption text-content-muted mt-1.5">
                Review these files separately in Git.
              </p>
            </details>
          {:else if !count}
            <p class="text-content-muted">No files ready to commit from this session.</p>
          {/if}
          {#if count && session.blocked}
            <p class="mt-2">
              Some files have other edits. Review and commit them in Git to keep your changes
              separate.
            </p>
          {:else if count}
            <form class="mt-3 flex flex-wrap items-center justify-end gap-2" onsubmit={commit}>
              <input
                class="field text-small h-8 min-w-0 flex-[1_1_12rem] px-2.5"
                placeholder="Commit message"
                aria-label="Commit message"
                bind:value={message}
              />
              <Button
                size="sm"
                class="h-8"
                type="submit"
                variant={pending ? 'secondary' : 'primary'}
                disabled={busy}
              >
                Commit {count.toLocaleString()}
                {count === 1 ? 'file' : 'files'} locally
              </Button>
            </form>
          {/if}
        {/if}
      {:else}
        <dl class="text-caption mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
          <dt class="text-content-muted">{session.isolated ? 'Worktree' : 'Folder'}</dt>
          <dd class="copyable break-all">{session.folder}</dd>
          {#if session.branch}
            <dt class="text-content-muted">Branch</dt>
            <dd class="copyable font-mono break-all">{session.branch}</dd>
          {/if}
          {#if answering}<dt class="text-content-muted">Ends</dt>
            <dd>{until}</dd>{/if}
        </dl>
        <div class="border-border-subtle divide-border-subtle divide-y border-y">
          {#if session.commands && !session.requestId}
            <div class="flex items-center justify-between gap-3 py-2">
              <div>
                <p class="font-medium">Checks and commands</p>
                <p class="text-caption text-content-muted" id="{uid}-commands">
                  Can read and edit files here for this session.
                </p>
              </div>
              {#key busy}
                <Toggle
                  label="Checks and commands"
                  describedBy="{uid}-commands"
                  disabled={busy}
                  checked={session.commandsFine}
                  onchange={(commandsFine) => void post({ session: session.id, commandsFine })}
                />
              {/key}
            </div>
          {/if}
          {#if session.commands && session.commandsFine && session.fetches}
            <div class="flex items-center justify-between gap-3 py-2">
              <div>
                <p class="font-medium">Package downloads</p>
                <p class="text-caption text-content-muted" id="{uid}-fetches">
                  Package managers and Git can use the internet.
                </p>
              </div>
              {#key busy}
                <Toggle
                  label="Package downloads"
                  describedBy="{uid}-fetches"
                  disabled={busy}
                  checked={!!session.fetchesFine}
                  onchange={(fetchesFine) => void post({ fetchesFine })}
                />
              {/key}
            </div>
          {/if}
          <div class="flex flex-wrap items-center justify-between gap-1 py-2">
            <p class="text-caption text-content-secondary">
              {session.commitsFine ? 'Local commits are allowed.' : 'Commits need your approval.'} Moves
              and deletions wait for Apply.
            </p>
            {#if session.commitsFine}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onclick={() => void post({ commitsFine: false })}
              >
                Ask before commits
              </Button>
            {/if}
          </div>
        </div>
        {#if session.isolated || answering}
          <div class="mt-2 flex flex-wrap items-center justify-end gap-1">
            {#if session.isolated}<p class="text-content-muted text-caption me-auto">
                Ending this session keeps the worktree and branch.
              </p>{/if}
            {#if answering}{@render endSession()}{/if}
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</section>
