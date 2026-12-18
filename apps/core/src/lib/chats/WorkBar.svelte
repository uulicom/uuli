<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import WorkStart from './WorkStart.svelte';
  import { clock } from '@uuli/contract';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { chats, readAgain } from './store.svelte.ts';
  import { installs } from './installs.svelte.ts';
  import { work, type WorkView } from './work.svelte.ts';

  /**
   * Above the chat box: the work session that is on (its folder, until when, commits, Stop and a
   * Commit button), or a repo the chat's AI asked to change, offered for a session on one click.
   * `answers` changes after each answer, so the session and offers read again; an answer's change
   * cards come with the answer, never from this read. A click's answer carries the work as it is
   * after it. A read that failed says so, with Try again.
   * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
   */
  let { chat, answers }: { chat: string; answers: number } = $props();

  let busy = $state(false);
  let message = $state('');
  let expanded = $state('');
  let starting = $state('');
  const view = $derived(work.chat === chat ? work.view : null);
  const session = $derived(view?.session ?? null);

  const read = () => work.load(chat);

  $effect(() => {
    void answers;
    void chats.progress[chat]?.workApproval;
    void read();
    // The Install cards under the answers read again with the work (2026-12-07).
    void installs.load(chat);
  });

  const until = (iso: string) => clock(new Date(iso));

  async function post(body: Record<string, unknown>) {
    busy = true;
    const target = chat;
    const r = await runSave(
      () =>
        send<{ ok: boolean; message?: string; view?: WorkView }>(
          `/api/chats/${chat}/work`,
          'POST',
          body
        ),
      toast
    );
    if (r && !r.value.ok && r.value.message) toast(r.value.message);
    if (r?.value.ok && target === chat) starting = '';
    if (r?.value.view && target === chat) work.take(target, r.value.view);
    else await read();
    if (r?.value.ok && !(await readAgain(target))) toast('Reopen the chat to see your choice.');
    busy = false;
    return r?.value.ok ?? false;
  }

  async function commit(e: SubmitEvent) {
    e.preventDefault();
    if (!session || session.blocked || !session.files.length || busy) return;
    if (
      await post({
        session: session.id,
        review: session.review,
        commit: message.trim() || 'Changes made with Uuli'
      })
    ) {
      message = '';
      expanded = '';
    }
  }
</script>

{#if work.failed === chat}
  <p
    class="card text-small mx-auto mb-2 flex w-full max-w-[44rem] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5"
    role="status"
  >
    <span class="min-w-0 flex-1">Uuli could not read this chat's work session just now.</span>
    <Button variant="quiet" size="sm" onclick={() => void read()}>Try again</Button>
  </p>
{:else if session}
  {#if session.requestId && session.commands && !session.commandsFine}
    <div class="mx-auto mb-2 w-full max-w-[44rem] text-small">
      <p>Checks and commands can edit files in this checkout for the rest of the session.</p>
      <Button
        size="sm"
        disabled={busy}
        onclick={() =>
          void post({ session: session.id, requestId: session.requestId, commandsFine: true })}
      >
        Allow commands and continue
      </Button>
      <Button
        variant="quiet"
        size="sm"
        disabled={busy}
        onclick={() =>
          void post({ session: session.id, requestId: session.requestId, skipCommands: true })}
      >
        Not now
      </Button>
    </div>
  {/if}
  {@const open = expanded === session.id}
  <section aria-label="Work session" class="text-small mx-auto mb-1 w-full max-w-[44rem]">
    <div class="text-content-muted flex items-center gap-2">
      <button
        type="button"
        class="pressable hover:text-content flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-start"
        aria-expanded={open}
        title={[session.folder, session.branch].filter(Boolean).join(' · ')}
        onclick={() => {
          expanded = open ? '' : session.id;
          message = '';
        }}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
        <Icon name="folder" size={15} />
        <span class="truncate font-medium">
          {session.isolated ? 'Worktree · ' : ''}{session.folder.split('/').at(-1)}
        </span>
        <span class="text-caption shrink-0">until {until(session.ends)}</span>
        {#if session.commands}
          <span class="text-caption truncate">
            {session.commandsFine ? 'Commands on' : 'Commands off'}
          </span>
        {/if}
        {#if session.files.length || session.excluded || session.unavailable}
          <span class="text-accent-label text-caption ms-auto truncate">
            {session.blocked || session.unavailable
              ? 'Check files'
              : session.files.length
                ? 'Review changes'
                : 'Command details'}
          </span>
        {/if}
      </button>
      <Button
        variant="quiet"
        size="sm"
        disabled={busy}
        title="Stop this work session"
        onclick={() => void post({ stop: true })}
      >
        Stop
      </Button>
    </div>
    {#if open}
      <div class="card flex max-h-[35vh] flex-col gap-2 overflow-y-auto px-4 py-3">
        <p class="font-medium break-all">{session.folder}</p>
        {#if session.branch}<p class="text-caption text-content-muted">
            Git · <span class="font-mono break-all">{session.branch}</span>
          </p>{/if}
        <p class="text-content-muted">
          {#if session.isolated}Stop keeps this worktree and branch for later.{/if}
          Moves and deletions wait for Apply.
          {#if session.commandsFine}Commands can change files here.{/if}
          {#if session.commandsFine && session.fetchesFine}Package downloads can reach the internet.{/if}
          {session.commitsFine ? 'You allowed local commits.' : 'Commits need your approval.'}
        </p>
        <div class="action-footer flex flex-wrap gap-2">
          {#if session.commands && !session.requestId}
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              title="Checks and shell commands can read and change files in this repo until the session ends. Downloads need separate approval."
              onclick={() =>
                void post({ session: session.id, commandsFine: !session.commandsFine })}
            >
              {session.commandsFine ? 'Stop allowing commands' : 'Allow checks and commands'}
            </Button>
          {/if}
          <!-- Package downloads (npm install, uv sync and the like) for this session only (2026-12-07). -->
          {#if session.commands && session.commandsFine && session.fetches}
            <Button
              variant="quiet"
              size="sm"
              disabled={busy}
              title={session.fetchesFine
                ? 'Commands stay on this Mac again'
                : 'Lets npm install, pip install -r, uv sync, cargo, go mod download and git fetch reach the internet in this session'}
              onclick={() => void post({ fetchesFine: !session.fetchesFine })}
            >
              {session.fetchesFine ? 'Stop downloads' : 'Allow downloads'}
            </Button>
          {/if}
          {#if session.commitsFine}
            <Button
              variant="quiet"
              size="sm"
              disabled={busy}
              onclick={() => void post({ commitsFine: false })}
            >
              Ask before commits
            </Button>
          {/if}
        </div>
        {#if session.unavailable}
          <p role="status">
            Uuli couldn’t check Git. <Button variant="quiet" size="sm" onclick={() => void read()}>
              Try again
            </Button>
          </p>
        {:else}
          {#if session.excluded}
            <p class="text-content-muted text-caption">
              {session.excluded.toLocaleString()}
              {session.excluded === 1 ? 'path is' : 'paths are'} outside this commit. Failed commands,
              bulk changes and nested repositories stay separate. Check the activity in chat for Undo.
            </p>
          {/if}
          {#if session.files.length}
            <p class="font-medium">
              Changes in this session · {session.files.length.toLocaleString()}
              {session.files.length === 1 ? 'file' : 'files'}
            </p>
            <ul class="text-caption space-y-1 font-mono">
              {#each session.files as path (path)}
                <li class="break-all">{path}</li>
              {/each}
            </ul>
            {#if session.blocked}
              <p>
                Some files have other edits. Review and commit them in Git to keep your changes
                separate.
              </p>
            {:else}
              <form class="flex flex-wrap items-center gap-2" onsubmit={commit}>
                <input
                  class="field text-small h-8 min-w-0 flex-1 px-2"
                  placeholder="What the commit does"
                  aria-label="Commit message"
                  bind:value={message}
                />
                <Button size="sm" type="submit" disabled={busy}>Commit locally</Button>
              </form>
            {/if}
          {:else}
            <p class="text-content-muted text-caption">
              No files ready to commit from this session.
            </p>
          {/if}
        {/if}
      </div>
    {/if}
  </section>
{:else if view?.offers.length}
  {#each view.offers as o (chat + o.path)}
    <WorkStart
      offer={o}
      {busy}
      {post}
      cancel={() => void post({ notNow: true, session: o.path, requestId: o.requestId })}
    />
  {/each}
{:else if view?.project}
  {#if starting === chat}
    {#key chat + view.project.path}
      <WorkStart offer={view.project} {busy} {post} cancel={() => (starting = '')} />
    {/key}
  {:else}
    <div class="mx-auto mb-1 w-full max-w-[44rem]">
      <Button
        variant="quiet"
        size="sm"
        title={view.project.shown}
        onclick={() => (starting = chat)}
      >
        <Icon name="folder" size={14} />
        {view.project.isolated && view.project.resume ? 'Resume worktree' : 'Start work session'} · {view.project.shown
          .split('/')
          .at(-1)}
      </Button>
    </div>
  {/if}
{/if}
