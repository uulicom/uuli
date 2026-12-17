<script lang="ts">
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import { clock } from '@uuli/contract';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { readAgain } from './store.svelte.ts';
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
  let committing = $state(false);
  const view = $derived(work.chat === chat ? work.view : null);
  const session = $derived(view?.session ?? null);

  const read = () => work.load(chat);

  $effect(() => {
    void answers;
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
    if (r?.value.view && target === chat) work.take(target, r.value.view);
    else await read();
    if (r?.value.ok && !(await readAgain(target))) toast('Reopen the chat to see your choice.');
    busy = false;
    return r?.value.ok ?? false;
  }

  async function commit(e: SubmitEvent) {
    e.preventDefault();
    if (await post({ commit: message.trim() || 'Changes made with Uuli' })) {
      message = '';
      committing = false;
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
  <div
    class="card text-small mx-auto mb-2 flex w-full max-w-[44rem] flex-col gap-2 px-4 py-2.5"
    role="region"
    aria-label="Work session"
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span class="min-w-0 flex-1">
        Uuli is working in <span class="font-medium">{session.folder}</span> until {until(
          session.ends
        )}. Moves and deletions wait for Apply.
        {#if session.commands}
          {session.commandsFine
            ? 'Checks and commands can change files here.'
            : 'Checks and commands are off.'}
          {#if session.commandsFine && session.fetchesFine}
            Package downloads can reach the internet.{/if}
        {/if}
        {session.commitsFine ? 'You said commits are fine.' : 'Commits wait for your word.'}
      </span>
      <div class="action-footer flex flex-wrap gap-2">
        {#if session.commands}
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            title="Checks and shell commands can read and change files in this repo until the session ends. Downloads need separate approval."
            onclick={() => void post({ session: session.id, commandsFine: !session.commandsFine })}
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
        {#if session.toCommit && !committing}
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || session.theirs}
            onclick={() => (committing = true)}
          >
            Commit {session.toCommit}
            {session.toCommit === 1 ? 'file' : 'files'}
          </Button>
        {/if}
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void post({ stop: true })}>
          Stop
        </Button>
      </div>
    </div>
    {#if session.theirs}
      <p class="text-content-muted text-caption">
        A file Uuli changed had your own changes before, so a commit would carry them too. Commit it
        yourself when you are ready.
      </p>
    {/if}
    {#if committing}
      <form class="flex items-center gap-2" onsubmit={commit}>
        <input
          class="field text-small h-8 min-w-0 flex-1 px-2"
          placeholder="What the commit does"
          aria-label="Commit message"
          bind:value={message}
        />
        <Button size="sm" type="submit" disabled={busy}>Commit, no push</Button>
        <Button variant="quiet" size="sm" onclick={() => (committing = false)}>Cancel</Button>
      </form>
    {/if}
  </div>
{:else if view?.offers.length}
  {#each view.offers as o (o.path)}
    <ActionCard
      icon="briefcase"
      label="Work session"
      title={o.shown}
      class="text-small mx-auto mb-2 w-full max-w-[44rem]"
    >
      <p class="min-w-0 flex-1">
        Let Uuli work in <span class="font-medium">{o.shown}</span> for this chat? Your file review choices
        apply for up to 8 hours. Checks and commands need a separate click and can change files in this
        repo. Commits wait for your word.
      </p>
      <div class="action-footer flex flex-wrap gap-2">
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          onclick={() => void post({ notNow: true })}
        >
          Not now
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={busy}
          onclick={() => void post({ start: o.path })}
        >
          Start work session
        </Button>
      </div>
    </ActionCard>
  {/each}
{/if}
