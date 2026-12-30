<script lang="ts">
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import { send } from '#lib/api.ts';
  import { readAgain, noteCard } from '#lib/chats/store.svelte.ts';

  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * A calendar change under the user's line, naming the calendar: what changed, with Undo, or what
   * waits for their one-tap Yes (a change their own words did not ask for, or a Fix for a calendar
   * time that is out of date).
   * docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
   */
  let {
    chat,
    line,
    note,
    spaced = false
  }: {
    chat: string;
    line: string;
    note: {
      id: string;
      text: string;
      calendar: string;
      eventTitle?: string;
      eventWhen?: string;
      tool?: string;
      waiting?: boolean;
      /** The calendar the event is on, or goes on. */
      on?: string;
    };
    spaced?: boolean;
  } = $props();

  let busy = $state(false);

  const where = $derived(note.on ? `the ${note.on} calendar` : 'that calendar');

  async function post(body: object, done: string) {
    busy = true;
    const r = await runSave(
      () => send<{ ok: boolean; why?: string; text?: string }>('/api/calendar', 'POST', body),
      toast
    );
    if (r && !r.value.ok) toast(r.value.why ?? 'That did not save. Try again.');
    else if (r) toast(done);
    if (r?.value.ok && ('no' in body || 'undo' in body))
      await noteCard(chat, line, 'no' in body ? 'calendarNo' : 'calendarUndo');
    else await readAgain(chat);
    busy = false;
  }

  const act = (what: 'yes' | 'no' | 'undo') =>
    post(
      { [what]: note.calendar },
      what === 'yes' ? `Changed on ${where}.` : what === 'undo' ? 'Undone.' : 'Left as it is.'
    );
  const actions: Record<string, string> = {
    add_event: 'Add to calendar',
    add_to_calendar: 'Add to calendar',
    move_event: 'Move event',
    rename_event: 'Rename event',
    remove_event: 'Remove event',
    fix: 'Update calendar'
  };
  const action = $derived(actions[note.tool ?? ''] ?? 'Update calendar');
</script>

<ActionCard
  {busy}
  approval={note.waiting}
  icon={note.waiting ? 'calendar' : 'check'}
  label={note.waiting ? 'Calendar · Your review' : 'Calendar · Done'}
  title={note.text}
  meta={note.eventTitle ? undefined : note.on}
  tone={note.waiting ? (note.tool === 'remove_event' ? 'danger' : 'review') : 'done'}
  class="ms-auto w-full max-w-[92%] {spaced ? 'mt-2' : ''}"
>
  {#if note.eventTitle}
    <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-small">
      <dt class="text-content-secondary">Event</dt>
      <dd>{note.eventTitle}</dd>
      {#if note.eventWhen}<dt class="text-content-secondary">When</dt>
        <dd>{note.eventWhen}</dd>{/if}
      {#if note.on}<dt class="text-content-secondary">Calendar</dt>
        <dd>{note.on}</dd>{/if}
    </dl>
  {/if}
  <div class="action-footer">
    {#if note.waiting}
      <button
        type="button"
        class="action-primary pressable"
        disabled={busy}
        aria-label="{action}: {note.text}"
        onclick={() => void act('yes')}
      >
        {action}
      </button>
      <button
        type="button"
        class="text-content-muted pressable rounded-4 hover:underline"
        disabled={busy}
        onclick={() => void act('no')}
      >
        Not now
      </button>
    {:else}
      <button
        type="button"
        class="text-accent-label pressable rounded-4 hover:underline"
        disabled={busy}
        aria-label="Undo: {note.text}"
        onclick={() => void act('undo')}
      >
        Undo
      </button>
    {/if}
  </div>
</ActionCard>
