<script lang="ts">
  import { get, send } from '#lib/api.ts';
  import { chats, readAgain } from '#lib/chats/store.svelte.ts';
  import { refresh } from '#lib/chats/thread.ts';
  import { reviewsIn, type HudChat } from '#lib/chats/hud.ts';
  import type { WorkView } from '#lib/chats/work.svelte.ts';
  import ChangeCard from '#lib/chats/ChangeCard.svelte';
  import ReadAskCard from '#lib/chats/ReadAskCard.svelte';
  import CalendarCard from '#lib/chats/CalendarCard.svelte';
  import MoveTooCard from '#lib/chats/MoveTooCard.svelte';
  import WorkStart from '#lib/chats/WorkStart.svelte';
  import MissionControl from '#lib/chats/MissionControl.svelte';
  import CommandApproval from '#lib/chats/CommandApproval.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  let { row, openChat }: { row: HudChat; openChat: (id: string, target: string) => void } =
    $props();
  const chat = $derived(row.id);
  const path = $derived('/api/chats/' + encodeURIComponent(chat) + '/work');
  const reviews = $derived(reviewsIn(chats.lines[chat] ?? [], chats.liveSets?.[chat]));
  let view = $state<WorkView>();
  let busy = $state(false);
  let error = $state(false);
  let loaded = $state(false);
  let attempt = $state(0);

  // Read details only for chats needing review, while the drawer is visible.
  $effect(() => {
    void attempt;
    void row.reviews;
    void row.revision;
    const id = chat;
    const work = row.work || row.reviews;
    let stopped = false;
    error = false;
    void Promise.all([refresh(chats, id), work ? get<WorkView>(path) : undefined])
      .then(([ok, next]) => {
        if (stopped) return;
        error = !ok;
        loaded = true;
        view = next;
      })
      .catch(() => {
        if (!stopped) error = true;
      });
    return () => {
      stopped = true;
    };
  });

  async function post(body: Record<string, unknown>) {
    if (busy) return false;
    busy = true;
    try {
      const r = await send<{ ok: boolean; message?: string; warning?: string; view?: WorkView }>(
        path,
        'POST',
        body
      );
      view = r.view;
      if (!r.ok || r.warning) toast(r.warning ?? r.message ?? 'Check the request in chat.');
      await readAgain(chat);
      return r.ok;
    } catch {
      toast('Couldn’t confirm your choice. Check the chat.');
      return false;
    } finally {
      busy = false;
    }
  }
</script>

{#if row.workflow}<MissionControl parent={chat} {openChat} />{/if}
{#if error}
  <p role="alert">
    Couldn’t load this review. <button class="text-accent-label" onclick={() => attempt++}>
      Try again
    </button>
  </p>
{:else if !loaded}
  <p role="status">Loading review…</p>
{:else}
  {#if view?.session?.requestId && view.session.commands && !view.session.commandsFine}
    {@const session = view.session}
    <p class="text-content-secondary px-3 pt-2 wrap-anywhere">{session.folder}</p>
    <CommandApproval {session} {post} {busy} />
  {:else if view}
    {#each view.offers.filter((o) => o.requestId) as offer (offer.requestId + '-' + offer.purpose)}
      <WorkStart
        compact
        {offer}
        {busy}
        {post}
        cancel={() => void post({ notNow: true, session: offer.path, requestId: offer.requestId })}
      />
    {/each}
  {/if}
  {#each reviews.files as set (set.id + ':' + set.items[0].id)}
    <ChangeCard {set} {chat} wholeSet={false} session={view?.session} />
  {/each}
  {#each reviews.folders as { line, ask } (line + ':' + ask.path)}
    <ReadAskCard asks={[ask]} {chat} answer={line} />
  {/each}
  {#each reviews.notes as { line, note } (note.id)}
    {#if note.calendar}
      <CalendarCard {chat} {line} note={{ ...note, calendar: note.calendar }} />
    {:else}
      <MoveTooCard {chat} {line} {note} />
    {/if}
  {/each}
  {#if !row.workflow && !reviews.count && !view?.session?.requestId && !view?.offers.some((o) => o.requestId)}
    <p class="text-content-secondary">No review pending.</p>
  {/if}
{/if}
