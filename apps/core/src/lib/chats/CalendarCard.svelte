<script lang="ts">
  import { send } from '#lib/api.ts';
  import { readAgain } from '#lib/chats/store.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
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
    note,
    spaced = false
  }: {
    chat: string;
    note: {
      id: string;
      text: string;
      calendar: string;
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
    await readAgain(chat);
    busy = false;
  }

  const act = (what: 'yes' | 'no' | 'undo') =>
    post(
      { [what]: note.calendar },
      what === 'yes' ? `Changed on ${where}.` : what === 'undo' ? 'Undone.' : 'Left as it is.'
    );
</script>

<div
  class="text-caption bg-surface-card border-border-subtle ms-auto flex w-fit max-w-[92%] flex-col gap-1 rounded-10 border px-2.5 py-1 {spaced
    ? 'mt-2'
    : ''}"
>
  <p class="flex flex-wrap items-center gap-1.5">
    <span class="text-accent-label flex">
      <Icon name={note.waiting ? 'calendar' : 'check'} size={12} stroke={2.2} />
    </span>
    <span class="text-content-primary">{note.text}</span>
    <span aria-hidden="true" class="text-content-muted">·</span>
    {#if note.waiting}
      <button
        type="button"
        class="text-accent-label pressable rounded-4 font-medium hover:underline"
        disabled={busy}
        aria-label="Yes: {note.text}"
        onclick={() => void act('yes')}
      >
        {note.tool === 'fix' ? 'Fix' : 'Yes'}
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
  </p>
</div>
