<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { readDue, dueWords, type Due } from '@uuli/contract';
  import { untrack } from 'svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { checkIn, deadline } from './list-board.ts';
  import { addFromBox, saveItem } from './nudge.ts';
  import type { SameAs } from './remember.ts';
  import { DUE, type KeeperView } from './types.ts';
  import DuePicker from './DuePicker.svelte';
  let {
    mode,
    item,
    close,
    refresh,
    added
  }: {
    mode: 'add' | 'edit' | 'handoff';
    item?: KeeperView;
    close: () => void;
    refresh: () => Promise<void>;
    added: (same?: SameAs, id?: string) => void;
  } = $props();
  const handoff = untrack(() => mode === 'handoff');
  const original = untrack(() => item);
  const initial = original ? (handoff ? checkIn(original) : deadline(original)) : null;
  const initialText = original
    ? handoff
      ? (original.waiting_on ?? original.who ?? '')
      : original.title
    : '';
  const title = unfinished('add-task');
  const notes = unfinished('add-task-notes');
  let edited = $state(initialText);
  const text = $derived(original ? edited : title.text);
  let due = $state<Due | null>(initial);
  let picking = $state(false);
  let saving = $state(false);
  let failure = $state(false);
  const dateLabel = handoff ? 'Check-in date' : DUE + ' date';
  const changed = $derived(JSON.stringify(initial) !== JSON.stringify(due));
  const disabled = $derived(
    saving || !text.trim() || (original && text.trim() === initialText && !changed)
  );
  function choose(value: string | null) {
    const d = value ? readDue(value) : null;
    due = d === 'none' ? null : d;
    picking = false;
  }
  async function save() {
    if (disabled) return;
    saving = true;
    failure = false;
    const date = due ? ('at' in due ? due.at : due.day) : null;
    const view = { toast, reload: refresh };
    try {
      if (!original) {
        let same: SameAs | undefined;
        let id: string | undefined;
        const left = await addFromBox(
          text.trim(),
          view,
          (s) => (same = s),
          { due: date ?? undefined, context: notes.text.trim() || undefined },
          (value) => (id = value)
        );
        if (!left) {
          title.clear();
          notes.clear();
          added(same, id);
        }
        return;
      }
      const result = await saveItem(
        {
          line: handoff ? 'Waiting on ' + text.trim() + '.' : 'Task updated.',
          save: () =>
            send<{ undo: string }>('/api/keepers', 'POST', {
              id: original.id,
              action: handoff ? 'handoff' : 'edit-task',
              text: text.trim(),
              due: changed || handoff ? date : undefined
            })
        },
        view
      );
      if (result) close();
      else failure = true;
    } finally {
      saving = false;
    }
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && !picking && !saving && !e.defaultPrevented) close();
  }}
/>
<form
  class="flex flex-col gap-4"
  onsubmit={(e) => {
    e.preventDefault();
    void save();
  }}
>
  <div class="flex items-center justify-between">
    <h2 class="text-heading font-semibold">
      {handoff ? 'Who has the next move?' : original ? 'Edit task' : 'Add task'}
    </h2>
    <button
      type="button"
      class="text-content-secondary hover:text-content-primary p-1"
      aria-label="Cancel"
      disabled={saving}
      onclick={close}
    >
      <Icon name="x" size={17} />
    </button>
  </div>
  <label class="text-small flex flex-col gap-2 font-medium">
    {handoff ? 'Waiting on' : 'What needs doing?'}
    <!-- svelte-ignore a11y_autofocus -->
    <input
      class="field text-body h-10 w-full px-3"
      autofocus
      disabled={saving}
      required
      maxlength={handoff ? 60 : 200}
      placeholder={handoff ? 'Name' : 'Return the library books'}
      value={text}
      oninput={(e) => {
        if (original) edited = e.currentTarget.value;
        else title.text = e.currentTarget.value;
      }}
    />
  </label>
  <div class="text-small flex flex-col gap-2 font-medium">
    {dateLabel}
    <DuePicker
      item={original ?? { id: '', title: text || 'New task' }}
      bind:open={picking}
      busy={saving}
      label={dateLabel}
      onpick={choose}
      newDate={{ due }}
      required={original?.kind === 'plan' && !handoff}
      triggerClass="field text-body flex w-full h-10 px-3 items-center gap-2"
    >
      <Icon name="calendar" size={15} />{due ? dueWords(due, new Date()) : 'Choose a date'}<Icon
        name="chevron-down"
        size={15}
        class="ms-auto"
      />
    </DuePicker>
  </div>
  {#if !original}<label class="text-small flex flex-col gap-2 font-medium">
      Notes<textarea
        class="field text-body w-full resize-y px-3 py-2"
        rows={3}
        maxlength="2000"
        placeholder="Anything you’ll need later"
        disabled={saving}
        bind:value={notes.text}></textarea>
    </label>{/if}
  {#if handoff}<p class="text-small text-content-secondary">
      Your deadline stays the same. This won’t send a message.
    </p>{/if}
  {#if failure}<p class="text-small text-status-caution-label" role="alert">
      Uuli couldn’t save this change. Check the details and try again.
    </p>{/if}
  <div class="flex justify-end gap-2">
    <Button variant="quiet" type="button" disabled={saving} onclick={close}>Cancel</Button>
    <Button type="submit" disabled={!!disabled} busy={saving}>
      {handoff ? 'Save check-in' : original ? 'Save changes' : 'Add task'}
    </Button>
  </div>
</form>
