<script lang="ts">
  import { dateWords, dayOf } from '@uuli/contract';
  import { ms } from '#lib/ui/motion.ts';
  import { slide } from 'svelte/transition';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runUndo } from '#lib/ui/undo.ts';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { files as filesWord, organize, place, size, skippedWords } from './client.ts';
  import type { ActionView, ApplyResult, GroupView, UndoResult } from './types.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /** `planId` is the plan this card was drawn from: the approval names it, never a later one. */
  let { planId, group, onchange }: { planId: string; group: GroupView; onchange: () => void } =
    $props();

  type Step =
    | { at: 'choose' }
    | { at: 'confirm'; action: ActionView }
    | { at: 'working'; action: ActionView }
    | { at: 'done'; action: ActionView; result: ApplyResult }
    | { at: 'undone'; result: UndoResult }
    | { at: 'skipped' };
  let step = $state<Step>({ at: 'choose' });
  let error = $state('');
  let undoing = $state(false);
  /** Files the person took out of this group. Everything else goes. */
  let left = $state<Record<string, boolean>>({});
  let shown = $state<Record<string, boolean>>({});
  /** Whether the whole file list is open. */
  let listOpen = $state(false);

  const picked = $derived(group.files.filter((f) => !left[f.id]));
  const pickedBytes = $derived(picked.reduce((s, f) => s + f.bytes, 0));

  function where(a: ActionView): string {
    return a.kind === 'trash' ? `the ${w.trash}` : a.dest ? place(a.dest) : 'a folder';
  }

  async function go(action: ActionView) {
    error = '';
    step = { at: 'working', action };
    const result = await organize.apply({
      planId,
      groupId: group.id,
      action: action.kind,
      fileIds: picked.map((f) => f.id)
    });
    if (!result.ok) {
      error = result.message ?? 'That did not work. Nothing was moved.';
      step = { at: 'choose' };
      return;
    }
    step = { at: 'done', action, result };
    onchange();
  }

  async function undo(batchId: string) {
    undoing = true;
    const undone = await runUndo(() => organize.undo(batchId), toast);
    undoing = false;
    if (!undone) return;
    step = { at: 'undone', result: undone.value };
    onchange();
  }

  async function finder(id: string) {
    if (await organize.finder(id)) shown[id] = true;
  }
</script>

<article class="card flex flex-col gap-4 p-5 {step.at === 'skipped' ? 'opacity-60' : ''}">
  <div class="flex items-start gap-4">
    <div class="min-w-0 flex-1">
      <h2 class="text-heading font-semibold">{group.title}</h2>
      <p class="text-content-secondary text-body mt-1">{group.reason}</p>
    </div>
    <div class="shrink-0 text-end">
      <div class="text-heading font-semibold tabular-nums">{size(group.bytes)}</div>
      <div class="text-content-muted text-caption tabular-nums">{filesWord(group.count)}</div>
    </div>
  </div>

  <div class="flex flex-col gap-2">
    {#if !listOpen && (group.examples.length || group.privateCount)}
      <ul class="text-content-secondary text-small flex flex-col gap-1">
        {#each group.examples as name, i (i)}
          <li class="flex min-w-0 items-center gap-2">
            <Icon name="file" size={14} class="text-content-muted" />
            <span class="copyable truncate">{name}</span>
          </li>
        {/each}
        {#if group.privateCount}
          <li class="text-content-muted flex items-center gap-2">
            <Icon name="lock" size={14} />
            {group.privateCount === 1
              ? 'and 1 file your guardrails keep private'
              : `and ${group.privateCount} files your guardrails keep private`}
          </li>
        {/if}
      </ul>
    {/if}

    <button
      type="button"
      class="text-content-link hover:text-content-primary pressable text-small -ms-1.5 flex h-7 w-fit items-center gap-1 rounded-8 px-1.5 font-medium"
      aria-expanded={listOpen}
      onclick={() => (listOpen = !listOpen)}
    >
      <Icon
        name="chevron-right"
        size={14}
        class=" ease-out-soft transition-[rotate] duration-(--motion-fast) {listOpen
          ? 'rotate-90'
          : 'rtl:rotate-180'}"
      />
      {listOpen
        ? 'Hide the list'
        : group.count === 1
          ? 'Show file details'
          : `See all ${filesWord(group.count)}`}
    </button>
    {#if listOpen}<Unavailable feature="show-in-folder" named />{/if}

    {#if listOpen}
      <ul
        transition:slide={{ duration: ms(220) }}
        class="bg-surface-sunken border-border-subtle flex max-h-80 flex-col overflow-y-auto rounded-12 border p-1"
        aria-label="Files in this group"
      >
        {#each group.files as f (f.id)}
          <li class="row group/file flex items-center gap-3 px-2.5 py-1.5">
            <input
              type="checkbox"
              class="size-4 shrink-0 accent-(--color-accent)"
              checked={!left[f.id]}
              disabled={step.at !== 'choose'}
              onchange={(e) => (left[f.id] = !e.currentTarget.checked)}
              aria-label={f.name ? `Include ${f.name}` : 'Include this private file'}
            />
            <div class="min-w-0 flex-1">
              {#if f.name}
                <div class="copyable text-body truncate">{f.name}</div>
              {:else}
                <div class="text-content-muted text-body truncate italic">
                  A private file{f.ext ? ` (.${f.ext})` : ''}
                </div>
              {/if}
              <div class="text-content-muted text-caption truncate">
                <span title={f.folder}>{place(f.folder)}</span> · {dateWords(
                  dayOf(new Date(f.modified))
                )}
              </div>
            </div>
            <span
              class="shrink-0 {shown[f.id]
                ? ''
                : 'hide-until-hover group-focus-within/file:opacity-100 group-hover/file:opacity-100'}"
            >
              <Button
                size="sm"
                variant="quiet"
                disabled={!platform.can('show-in-folder')}
                title={platform.why('show-in-folder')}
                onclick={() => finder(f.id)}
              >
                {shown[f.id] ? 'Shown' : `Show in ${w.fileManager}`}
              </Button>
            </span>
            <span class="text-content-secondary text-caption shrink-0 tabular-nums">
              {size(f.bytes)}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  <div class="border-border-subtle border-t pt-4" aria-live="polite">
    {#if step.at === 'choose'}
      <div class="settle-in flex flex-wrap items-center gap-2">
        {#each group.actions as a, i (a.kind)}
          {const off = $derived(a.kind === 'trash' ? platform.why('organize-trash') : undefined)}
          <Button
            variant={i === 0 ? 'primary' : 'secondary'}
            disabled={picked.length === 0 || !!off}
            title={off}
            onclick={() => (step = { at: 'confirm', action: a })}
          >
            {a.label}
          </Button>
          {#if off}<Unavailable feature="organize-trash" />{/if}
        {/each}
        <Button variant="quiet" onclick={() => (step = { at: 'skipped' })}>Skip</Button>
        {#if picked.length < group.files.length}
          <span class="text-content-muted text-caption ms-1 tabular-nums">
            {filesWord(picked.length)} of {group.count} picked
          </span>
        {/if}
      </div>
      {#if error}
        <p class="text-status-danger-label text-small mt-2">{error}</p>
      {/if}
    {:else if step.at === 'confirm' || step.at === 'working'}
      {const action = $derived(step.action)}
      <p class="settle-in text-body font-semibold">
        Move {filesWord(picked.length)} ({size(pickedBytes)}) to
        <span title={action.dest}>{where(action)}</span>?
      </p>
      <p class="text-content-secondary text-small mt-0.5">
        {#if action.kind === 'trash' && platform.os === 'darwin'}
          You can undo this here, and {w.fileManager}'s Put Back still works.
        {:else if action.kind === 'trash'}
          You can undo this here while the files are in the {w.trash}.
        {:else}
          You can undo this here.
        {/if}
      </p>
      <div class="mt-3 flex flex-wrap gap-2">
        <Button busy={step.at === 'working'} onclick={() => go(action)}>
          {action.kind === 'trash'
            ? `Move to ${w.trash}`
            : picked.length === 1
              ? 'Move file'
              : 'Move files'}
        </Button>
        <Button
          variant="quiet"
          disabled={step.at === 'working'}
          onclick={() => (step = { at: 'choose' })}
        >
          Not now
        </Button>
      </div>
    {:else if step.at === 'done'}
      {const batchId = $derived(step.result.batchId)}
      <div class="settle-in flex flex-wrap items-center gap-3">
        <div class="flex min-w-0 flex-1 basis-64 items-start gap-2.5">
          {#if step.result.done > 0}
            <span
              class="bg-status-success-surface text-status-success-label grid size-6 shrink-0 place-items-center rounded-full"
            >
              <Icon name="check" size={14} stroke={2.2} />
            </span>
          {/if}
          <div class="min-w-0">
            <p class="text-body mt-0.5 font-semibold">
              {step.result.done === 0
                ? 'Nothing was moved.'
                : `Moved ${filesWord(step.result.done)} (${size(step.result.bytes)}) to ${where(step.action)}.`}
            </p>
            {#if step.result.skipped.length}
              <p class="text-content-muted text-small mt-0.5">
                {skippedWords(step.result.skipped)}
              </p>
            {/if}
          </div>
        </div>
        {#if batchId}
          <Button variant="secondary" busy={undoing} onclick={() => undo(batchId)}>
            {#if !undoing}<Icon name="undo" size={15} />{/if}
            Undo
          </Button>
        {/if}
      </div>
    {:else if step.at === 'undone'}
      <p class="text-body font-semibold">
        {step.result.restored === 0
          ? 'Nothing came back.'
          : `Put back. ${filesWord(step.result.restored)} ${step.result.restored === 1 ? 'is' : 'are'} where ${step.result.restored === 1 ? 'it was' : 'they were'}.`}
      </p>
      {#if step.result.refused.length}
        <p class="text-content-muted text-small mt-0.5">
          {filesWord(step.result.refused.length)} stayed, because something else now has the name or the
          file is gone. Try Undo again from History once the spot is free.
        </p>
      {/if}
    {:else}
      <div class="flex items-center justify-between gap-3">
        <p class="text-content-muted text-body">Skipped. Nothing here changes.</p>
        <Button variant="quiet" size="sm" onclick={() => (step = { at: 'choose' })}>
          Show again
        </Button>
      </div>
    {/if}
  </div>
</article>
