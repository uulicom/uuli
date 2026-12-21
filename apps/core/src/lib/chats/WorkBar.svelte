<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import WorkStart from './WorkStart.svelte';
  import WorkSession from './WorkSession.svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { chats, readAgain } from './store.svelte.ts';
  import { installs } from './installs.svelte.ts';
  import { work, type WorkOffer, type WorkView } from './work.svelte.ts';

  /**
   * The active session or an offer to start one sits above the chat box.
   * `answers` changes after each answer, so the session and offers read again; an answer's change
   * cards come with the answer, never from this read. A click's answer carries the work as it is
   * after it. A read that failed says so, with Try again.
   * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
   */
  let {
    chat,
    answers,
    activity,
    answering
  }: {
    chat: string;
    answers: number;
    activity?: Snippet;
    answering: boolean;
  } = $props();

  let busy = $state(false);
  let activeOffer = $state.raw<WorkOffer>();
  let starting = $state('');
  const view = $derived(work.chat === chat ? work.view : null);
  const session = $derived(view?.session ?? null);

  const read = (ending = false) => work.load(chat, ending);

  $effect(() => {
    void answers;
    void chats.progress[chat]?.workApproval;
    void read();
    // The Install cards under the answers read again with the work (2026-12-07).
    void installs.load(chat);
  });

  $effect(() => {
    const refresh = () => void read();
    window.addEventListener('uuli-download-access', refresh);
    return () => window.removeEventListener('uuli-download-access', refresh);
  });

  async function post(body: Record<string, unknown>, offer?: WorkOffer) {
    if (busy) return false;
    busy = true;
    activeOffer = offer;
    try {
      const target = chat;
      const r = await runSave(
        () =>
          send<{
            ok: boolean;
            continued?: boolean;
            message?: string;
            warning?: string;
            view?: WorkView;
          }>(`/api/chats/${chat}/work`, 'POST', body),
        toast
      );
      if (r && !r.value.ok && r.value.message) toast(r.value.message);
      if (r?.value.warning) toast(r.value.warning);
      if (r?.value.ok && body.continue === true && !r.value.continued)
        toast('Your choice was saved. The chat couldn’t continue automatically.');
      if (r?.value.ok && target === chat) starting = '';
      if (r?.value.view && target === chat) work.take(target, r.value.view);
      else await read();
      if (r?.value.ok && body.renew === true && target === chat)
        toast('Session renewed for 8 hours.');
      if (r?.value.ok && body.renew !== true && !(await readAgain(target)))
        toast('Reopen the chat to see your choice.');
      return r?.value.ok ?? false;
    } finally {
      activeOffer = undefined;
      busy = false;
    }
  }
</script>

{#if activity && (!session || work.failed === chat)}
  <div
    class="mx-auto mb-1 flex max-w-[44rem] flex-wrap items-center justify-end gap-2 [&>span]:me-auto"
  >
    {@render activity()}
  </div>
{/if}
{#if work.failed === chat}
  <p
    class="card text-small mx-auto mb-2 flex w-full max-w-[44rem] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5"
    role="status"
  >
    <span class="min-w-0 flex-1">Uuli could not read this chat's work session just now.</span>
    <Button variant="quiet" size="sm" onclick={() => void read()}>Try again</Button>
  </p>
{:else if session}
  {#key session.id}
    {#key session.id}<WorkSession
        {chat}
        {session}
        {post}
        {busy}
        {activity}
        {answering}
        {read}
      />{/key}
  {/key}
{:else if view?.offers.length}
  {#each view.offers as o (chat + o.path + o.mode + o.purpose)}
    <WorkStart
      offer={o}
      {busy}
      active={activeOffer === o}
      post={(body) => post(body, o)}
      cancel={() => void post({ notNow: true, session: o.path, requestId: o.requestId }, o)}
    />
  {/each}
{:else if view?.project}
  {#if starting === chat}
    {#key chat + view.project.path + view.project.mode + view.project.purpose}
      <WorkStart offer={view.project} {busy} {post} cancel={() => (starting = '')} />
    {/key}
  {:else}
    {@const offer = view.project}
    <div class="mx-auto mb-1 w-full max-w-[44rem]">
      {#if offer.resume && offer.isolated && offer.mode === 'auto' && !offer.purpose && !offer.requestId}
        <Button
          variant="quiet"
          size="sm"
          disabled={busy || answering}
          title="Resume Auto with edits and commands for eight hours"
          onclick={() =>
            void post({
              start: offer.path,
              checkout: 'resume',
              resumeBranch: offer.resume,
              mode: offer.mode,
              commands: true,
              downloads: !!offer.downloads,
              fileSaving: 'auto'
            })}
        >
          Resume Auto · {offer.resume}
        </Button>
      {/if}
      <Button
        variant="quiet"
        size="sm"
        title={view.project.shown}
        onclick={() => (starting = chat)}
      >
        <Icon name="folder" size={14} />
        {offer.resume &&
        offer.isolated &&
        offer.mode === 'auto' &&
        !offer.purpose &&
        !offer.requestId
          ? 'Options'
          : view.project.isolated && view.project.resume
            ? 'Resume worktree'
            : 'Start work session'} · {view.project.shown.split('/').at(-1)}
      </Button>
      {#if offer.mode === 'auto' && !offer.resume && offer.tips?.main && offer.tips.local && offer.tips.main !== offer.tips.local}
        <span class="text-caption text-content-secondary">
          Auto starts from {offer.base === 'local'
            ? 'local main ' + offer.tips.local
            : 'origin/main ' + offer.tips.main}.
        </span>
      {/if}
    </div>
  {/if}
{/if}
