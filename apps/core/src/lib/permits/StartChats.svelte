<script lang="ts">
  import { untrack } from 'svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { answer } from './permits.svelte.ts';
  import { HANDOFF_REQUEST, type ChatBatch, type PermitAsk } from './types.ts';

  let { ask, batch }: { ask: PermitAsk; batch: ChatBatch } = $props();
  let selected = $state(untrack(() => batch.tasks.map((_, i) => i)));
  let developer = $state(untrack(() => !!batch.developer));
  let worktrees = $state(false);
  let commands = $state(false);
  let autoSave = $state(false);
  let busy = $state(false);
  const count = $derived(selected.length + ' chat' + (selected.length === 1 ? '' : 's'));
  async function reply(allow: boolean) {
    if (busy) return;
    busy = true;
    try {
      await answer(
        ask,
        allow,
        false,
        undefined,
        undefined,
        allow
          ? {
              selected,
              developer,
              worktrees,
              commands: worktrees && commands,
              autoSave: worktrees && autoSave
            }
          : undefined
      );
    } catch {
      toast('This request is no longer waiting. Check the sidebar for any chats that started.');
    } finally {
      busy = false;
    }
  }
</script>

<ActionCard
  {busy}
  icon="layers"
  label="Parallel chats"
  title="Choose what to start"
  meta={'Each chat starts in the background with ' + batch.provider + ' and its own brief.'}
>
  <fieldset disabled={busy} class="flex flex-col gap-3 text-small min-w-0">
    {#if batch.tasks.length > 1}
      <div class="flex items-center justify-between">
        <span class="text-content-secondary">{count} selected</span>
        <Button
          size="sm"
          variant="quiet"
          onclick={() =>
            (selected = selected.length === batch.tasks.length ? [] : batch.tasks.map((_, i) => i))}
        >
          {selected.length === batch.tasks.length ? 'Clear all' : 'Select all'}
        </Button>
      </div>
    {/if}
    <div
      class="grid max-h-72 overflow-y-auto rounded-8 border border-border-control bg-surface-card divide-y divide-border-control"
    >
      {#each batch.tasks as task, i (task.title)}
        <div class="flex items-start gap-3 px-3 py-2">
          <input
            type="checkbox"
            class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
            aria-label={'Start ' + task.title}
            value={i}
            bind:group={selected}
          />
          <details class="min-w-0 flex-1">
            <summary class="cursor-pointer font-semibold wrap-anywhere">{task.title}</summary>
            <p class="mt-1 whitespace-pre-wrap wrap-anywhere copyable">{task.brief}</p>
          </details>
        </div>
      {/each}
    </div>
    <details class="text-content-secondary">
      <summary class="cursor-pointer">First message for each chat</summary>
      <p class="mt-1">{HANDOFF_REQUEST}</p>
    </details>
    {#if batch.project}
      <p class="text-content-secondary wrap-anywhere">Project · {batch.project}</p>
    {/if}
    {#if batch.developer}
      <label class="flex items-start gap-2">
        <input
          class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
          type="checkbox"
          bind:checked={developer}
          onchange={() => {
            worktrees = commands = autoSave = false;
          }}
        />
        <span>
          Approve the selected briefs with this folder’s Developer Mode.
          {batch.developer === 'isolated'
            ? 'Each chat can run commands and edit its own worktree.'
            : 'All chats can run commands and edit the same folder. Their changes may overlap.'}
        </span>
      </label>
    {/if}
    {#if batch.base && !developer}
      <label class="flex items-start gap-2">
        <input
          class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
          type="checkbox"
          bind:checked={worktrees}
          onchange={() => {
            commands = false;
            autoSave = false;
          }}
        />
        Start each chat in its own worktree from {batch.base}
      </label>
      {#if worktrees}
        <div class="grid gap-2 ps-6">
          <label class="flex items-start gap-2">
            <input
              class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
              type="checkbox"
              bind:checked={commands}
            /> Allow commands and checks to edit files in each worktree
          </label>
          <label class="flex items-start gap-2">
            <input
              class="mt-0.5 accent-(--color-accent) size-4 shrink-0"
              type="checkbox"
              bind:checked={autoSave}
            /> Save ordinary edits automatically, even after reading other sources
          </label>
          <p class="text-content-secondary">
            Sessions last up to 8 hours. Downloads and commits need separate approval.
          </p>
        </div>
      {/if}
    {/if}
    <div class="action-footer">
      <Button size="sm" disabled={busy || !selected.length} onclick={() => void reply(true)}>
        Start {count}
      </Button>
      <Button size="sm" variant="secondary" disabled={busy} onclick={() => void reply(false)}>
        Not now
      </Button>
    </div>
  </fieldset>
</ActionCard>
