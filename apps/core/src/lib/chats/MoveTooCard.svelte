<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import PageOptions from './PageOptions.svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import { send } from '#lib/api.ts';
  import { readAgain, noteCard } from '#lib/chats/store.svelte.ts';

  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "Move this too?" under the user's line: after their Yes moved an event, an item in Tasks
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

  async function act(what: 'move' | 'no', pages?: 'chat' | 'always') {
    if (busy) return;
    busy = true;
    const r = await runSave(
      () =>
        send<{ ok: boolean; why?: string; text?: string }>(
          `/api/chats/${chat}`,
          'POST',
          what === 'move'
            ? { moveToo: { line, id: note.id, pages } }
            : { unnote: { line, id: note.id } }
        ),
      toast
    );
    if (pages) window.dispatchEvent(new Event('uuli-page-access'));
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
    if (r?.value.ok && what === 'no')
      await noteCard(chat, line, note.where === 'A web page' ? 'pageNo' : 'taskNo');
    else await readAgain(chat);
    busy = false;
  }
</script>

<ActionCard
  {busy}
  approval
  icon="list"
  label={note.where ?? 'Tasks'}
  title={note.text}
  class="ms-auto w-full max-w-[92%] {spaced ? 'mt-2' : ''}"
>
  {#if note.where === 'A web page'}
    <PageOptions
      {busy}
      choose={(answer) =>
        void act(
          answer === 'no' ? 'no' : 'move',
          answer === 'chat' || answer === 'always' ? answer : undefined
        )}
    />
  {:else}
    <div class="action-footer">
      <Button
        size="sm"
        variant="primary"
        type="button"
        disabled={busy}
        aria-label="{note.act ?? 'Move'}: {note.text}"
        onclick={() => void act('move')}
      >
        {note.act ?? 'Move'}
      </Button>
      <Button
        size="sm"
        variant="quiet"
        type="button"
        disabled={busy}
        onclick={() => void act('no')}
      >
        Not now
      </Button>
    </div>
  {/if}
</ActionCard>
