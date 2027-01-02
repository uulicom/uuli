<script lang="ts">
  import { tick } from 'svelte';
  import { page } from '$app/state';
  import { replaceState } from '$app/navigation';
  import Icon from '#lib/ui/Icon.svelte';
  import WorkStart from './WorkStart.svelte';
  import WorkSession from './WorkSession.svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { chats, readAgain } from './store.svelte.ts';
  import { installs } from './installs.svelte.ts';
  import { workFor, type WorkOffer, type WorkView } from './work.svelte.ts';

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
    continueAnswer,
    answering,
    headerStart = false
  }: {
    chat: string;
    answers: number;
    continueAnswer?: string;
    answering: boolean;
    headerStart?: boolean;
  } = $props();
  const work = $derived(workFor(chat));

  let busy = $state(false);
  let activeOffer = $state.raw<WorkOffer>();
  let starting = $state('');
  let continuing = $state('');
  let consumedFor = '';
  let startFresh = $state('');
  // Consume the Home shortcut only after the target chat has loaded. This
  // opens a review, never the checkout itself or a provider request.
  $effect(() => {
    if (page.params.id !== chat || page.url.searchParams.get('continueWork') !== '1') {
      consumedFor = '';
      return;
    }
    if (!view || consumedFor === chat) return;
    consumedFor = chat;
    const url = new URL(page.url.href);
    url.searchParams.delete('continueWork');
    replaceState(url, page.state);
    if (!session) {
      startFresh = '';
      continuing = chat;
      starting = chat;
    }
  });
  const view = $derived(work.chat === chat ? work.view : null);
  const session = $derived(view?.session ?? null);

  const read = (ending = false) => work.load(chat, ending);

  let review = $state<HTMLDivElement>();
  // Keep resume options and requests with the session. A new session starts with a review.
  let current = $state<WorkSession>();
  export function showDetails() {
    current?.showDetails();
  }
  export function requestNewWorktree() {
    current?.requestNewWorktree();
  }
  export function endSession() {
    return current?.endSession();
  }
  export function expiresSoon() {
    return current?.expiresSoon();
  }
  export function starter() {
    if (!headerStart || work.failed === chat || session || view?.offers.length || starting === chat)
      return;
    return view?.project;
  }
  export function canResume() {
    const o = starter();
    return o &&
      o.resume &&
      !o.resumeSettled &&
      o.isolated &&
      o.mode === 'auto' &&
      !o.purpose &&
      !o.requestId &&
      !busy &&
      !answering
      ? o
      : undefined;
  }
  export function resumeAuto() {
    const offer = canResume();
    if (offer)
      void post({
        start: offer.path,
        checkout: 'resume',
        resumeBranch: offer.resume,
        mode: offer.mode,
        commands: true,
        downloads: !!offer.downloads,
        fileSaving: 'auto'
      });
  }
  export async function reviewStart() {
    if (!starter() || busy) return;
    starting = chat;
    await tick();
    review?.focus();
  }

  export async function reviewFresh(project: string) {
    const target = chat;
    await read();
    if (target !== chat || work.failed === chat) return;
    if (
      busy ||
      session ||
      !view?.project?.resumeUnavailable ||
      view.project.shown !== project ||
      view.project.purpose === 'checkout-pr' ||
      (view.offers.length && !view.offers.some((o) => o.path === view?.project?.path))
    ) {
      toast('The project or session changed. Check the chat before starting a new copy.');
      return;
    }
    starting = continuing = startFresh = chat;
  }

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

  export function commitProps() {
    return session && work.failed !== chat
      ? {
          session,
          busy,
          read: async () => {
            await read();
          },
          post
        }
      : undefined;
  }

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
      if (r?.value.ok && target === chat) starting = continuing = '';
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
    <WorkSession
      bind:this={current}
      canContinue={!!continueAnswer && session.grant?.answerId === continueAnswer}
      {chat}
      {session}
      {post}
      {busy}
      {answering}
      {read}
    />
  {/key}
{:else if view?.offers.length}
  {#each view.offers as o (JSON.stringify( [chat, o.path, o.mode, o.purpose, o.resume, o.resumeSettled, continuing === chat] ))}
    <WorkStart
      canContinue={!!continueAnswer && o.answerId === continueAnswer}
      offer={o}
      continuing={continuing === chat && o.path === view.project?.path}
      {busy}
      active={activeOffer === o}
      post={(body) => post(body, o)}
      cancel={() => void post({ notNow: true, session: o.path, requestId: o.requestId }, o)}
    />
  {/each}
{:else if view?.project}
  {#if starting === chat && continuing === chat && view.project.resumeUnavailable && startFresh !== chat}
    <div
      class="card text-small mx-auto mb-2 flex w-full max-w-[44rem] flex-col gap-2 px-4 py-3"
      role="status"
    >
      <strong>Uuli can’t reopen this working copy.</strong>
      <p class="text-content-secondary wrap-anywhere">
        Restore <bdi>{view.project.resumeUnavailable}</bdi> and its original branch, then try again. A
        new copy won’t include changes from the missing one.
      </p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" size="sm" onclick={() => (starting = continuing = '')}>
          Not now
        </Button>
        <Button variant="quiet" size="sm" onclick={() => (startFresh = chat)}>
          Review a new copy
        </Button>
        <Button variant="primary" size="sm" onclick={() => void read()}>Try again</Button>
      </div>
    </div>
  {:else if starting === chat}
    {#key JSON.stringify( [chat, view.project.path, view.project.mode, view.project.purpose, view.project.resume, view.project.resumeSettled, continuing === chat] )}
      <div bind:this={review} tabindex="-1" role="group" aria-label="Review work session">
        <WorkStart
          offer={view.project}
          continuing={continuing === chat}
          {busy}
          {post}
          cancel={() => (starting = continuing = '')}
        />
      </div>
    {/key}
  {:else if !headerStart}
    {const offer = $derived(view.project)}
    <div class="mx-auto mb-1 w-full max-w-[44rem] [&:not(:has(>*))]:hidden">
      {#if offer.resume && !offer.resumeSettled && offer.isolated && offer.mode === 'auto' && !offer.purpose && !offer.requestId}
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
      {#if !starter()}
        <Button
          variant="quiet"
          size="sm"
          title={view.project.shown}
          onclick={() => (starting = chat)}
        >
          <Icon name="folder" size={14} />
          {offer.resume &&
          !offer.resumeSettled &&
          offer.isolated &&
          offer.mode === 'auto' &&
          !offer.purpose &&
          !offer.requestId
            ? 'Options'
            : view.project.isolated && view.project.resume && !offer.resumeSettled
              ? 'Resume working copy'
              : 'Start work session'} · {view.project.shown.split('/').at(-1)}
        </Button>
      {/if}
      {#if offer.mode === 'auto' && !offer.resume && offer.tips?.main && offer.tips.local && offer.tips.main !== offer.tips.local}
        <span class="text-caption text-content-secondary">
          Auto starts from {offer.base === 'local'
            ? 'local main ' + offer.tips.local
            : 'origin/main ' + offer.tips.main}.
        </span>
      {/if}
    </div>
  {/if}
{:else if view && continuing === chat}
  <div
    class="card text-small mx-auto mb-2 flex w-full max-w-[44rem] items-center gap-2 px-4 py-2"
    role="status"
  >
    <span class="flex-1">
      Uuli couldn’t verify this project. Check file access and reconnect the drive or restore the
      Git folder to its original location.
    </span>
    <Button variant="quiet" size="sm" onclick={() => void read()}>Try again</Button>
    <Button variant="quiet" size="sm" onclick={() => (starting = continuing = '')}>Dismiss</Button>
  </div>
{/if}
