<script lang="ts">
  import { send } from '#lib/api.ts';
  import { readAgain } from '#lib/chats/store.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "Move this too?" under the user's line: after their Yes moved an event, an item on Your list
   * that may be about it waits here with Move and Not now. Move moves it with the event, with its
   * own card and Undo; Not now leaves it as it is. A change the consent gate offered rather than
   * made waits here too, its button the offer's own word (`act`: "Move", "Join", "Do it"). So does
   * a page a tainted turn asked to read (`where` "A web page", `act` "Read it"), its whole address
   * shown. docs/decisions/2026-12-08_the-list-and-the-calendar-read-one-time.md,
   * docs/decisions/2026-12-10_after-someone-elses-words-every-change-waits.md
   */
  let {
    chat,
    line,
    note,
    spaced = false
  }: {
    chat: string;
    line: string;
    note: { id: string; text: string; act?: string; where?: string };
    spaced?: boolean;
  } = $props();

  let busy = $state(false);

  async function act(what: 'move' | 'no') {
    busy = true;
    const r = await runSave(
      () =>
        send<{ ok: boolean; why?: string; text?: string }>(
          `/api/chats/${chat}`,
          'POST',
          what === 'move' ? { moveToo: { line, id: note.id } } : { unnote: { line, id: note.id } }
        ),
      toast
    );
    if (r && !r.value.ok) toast(r.value.why ?? 'That did not save. Try again.');
    else if (r)
      toast(
        what !== 'move'
          ? 'Left as it is.'
          : note.where
            ? (r.value.text ?? 'Done.')
            : (note.act ?? 'Move') === 'Move'
              ? 'Moved on your list.'
              : 'Done on your list.'
      );
    await readAgain(chat);
    busy = false;
  }
</script>

<p
  class="text-caption bg-surface-card border-border-subtle ms-auto flex w-fit max-w-[92%] flex-wrap items-center gap-1.5 rounded-10 border px-2.5 py-1 {spaced
    ? 'mt-2'
    : ''}"
>
  <span class="text-accent-label flex"><Icon name="calendar" size={12} stroke={2.2} /></span>
  <span class="text-content-muted">{note.where ?? 'Your list'}</span>
  <span aria-hidden="true" class="text-content-muted">·</span>
  <span class="text-content-primary break-words">{note.text}</span>
  <span aria-hidden="true" class="text-content-muted">·</span>
  <button
    type="button"
    class="text-accent-label pressable rounded-4 font-medium hover:underline"
    disabled={busy}
    aria-label="{note.act ?? 'Move'}: {note.text}"
    onclick={() => void act('move')}
  >
    {note.act ?? 'Move'}
  </button>
  <button
    type="button"
    class="text-content-muted pressable rounded-4 hover:underline"
    disabled={busy}
    onclick={() => void act('no')}
  >
    Not now
  </button>
</p>
