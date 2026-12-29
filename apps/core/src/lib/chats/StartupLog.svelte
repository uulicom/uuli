<script lang="ts">
  import Icon from '../ui/Icon.svelte';
  import type { Snippet } from 'svelte';
  import type { PreviewActivity } from './resources.ts';
  import { readLog } from './server-output.ts';

  let {
    task,
    name,
    children,
    disabled,
    dismiss,
    inspect
  }: {
    task: PreviewActivity;
    name: string;
    children: Snippet;
    disabled: boolean;
    dismiss: () => void;
    inspect: () => void;
  } = $props();
  const id = $props.id();
  const exit = $derived(task.exit ?? '');
  const code = $derived(exit.match(/^Server exited(?: with code -?\d+)?\./)?.[0]);
  const advice = $derived(exit.slice(code?.length ?? 0).trim());
  const reason = $derived(
    advice === 'The server could not start.' ? '' : advice.split(/(?<=\.) /)[0]
  );
  let expanded = $state(false);
  const { chat, session, token } = $derived(task);
  const tail = $derived(expanded ? readLog({ chat, session, token }, 'tail') : undefined);
</script>

<div data-development-row class="px-2 py-2.5 text-caption text-content-secondary">
  <div class="flex items-center gap-2">
    <span
      class="grid size-6 shrink-0 place-items-center rounded-full text-status-danger-label bg-status-danger-surface"
    >
      <Icon name="alert" size={15} />
    </span>
    <div class="min-w-0 flex-1">
      <p class="font-semibold text-small text-content-primary wrap-anywhere">{name}</p>
      {@render children()}
    </div>
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={id}
      class="inline-flex h-8 items-center gap-1 rounded-6 px-1.5 font-semibold text-accent-label hover:bg-surface-card-hover"
      onclick={() => (expanded = !expanded)}
    >
      Logs <Icon name="chevron-down" size={16} class={expanded ? 'rotate-180' : ''} />
    </button>
    <button
      type="button"
      aria-label={'Dismiss startup error for ' + name}
      {disabled}
      onclick={dismiss}
      class="grid size-8 shrink-0 place-items-center rounded-6 hover:bg-surface-card-hover hover:text-content-primary disabled:opacity-60"
    >
      <Icon name="x" size={16} />
    </button>
  </div>
  <p role="status" class="ps-8 pt-1 wrap-anywhere text-status-danger-label">
    Couldn’t start{reason ? '. ' + reason : '.'}
  </p>
  <div {id} hidden={!expanded} class="pt-2 text-small">
    {#if expanded}
      <div
        class="copyable max-h-[min(24dvh,14rem)] overflow-auto rounded-6 bg-surface-inset px-3.5 py-2.5"
      >
        {#await tail}
          <p>Loading startup log…</p>
        {:then result}
          <pre class="font-mono whitespace-pre-wrap break-all">{result?.text ||
              'No startup output was captured.'}</pre>
        {:catch}
          <p>Couldn’t load this startup log. Reopen to try again.</p>
        {/await}
        {#if code}<p class="font-mono">{code}</p>{/if}
      </div>
      <div class="mt-2 flex items-center justify-between gap-3">
        <span>{advice.slice(reason.length).trim()}</span>
        <button type="button" class="shrink-0 text-accent-label hover:underline" onclick={inspect}>
          Open full log
        </button>
      </div>
    {/if}
  </div>
</div>
