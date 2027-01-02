<script lang="ts">
  import type { Snippet } from 'svelte';
  import { innerWidth } from 'svelte/reactivity/window';
  import { Popover } from 'bits-ui';
  import type { Due } from '@uuli/contract';
  import Chip from '#lib/ui/Chip.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { choiceStands, PAST_TIME } from './custom-due.ts';
  import { DUE, dueChoices, type KeeperView } from './types.ts';
  import DueCalendar from './DueCalendar.svelte';

  let {
    item,
    onpick,
    label = DUE + ' date',
    asked = null,
    worked = null,
    newDate,
    required = false,
    busy = false,
    open = $bindable(false),
    children,
    triggerClass
  }: {
    item: Pick<KeeperView, 'id' | 'title'>;
    onpick: (iso: string | null) => void;
    label?: string;
    asked?: Due | null;
    worked?: Due | null;
    newDate?: { due: Due | null };
    required?: boolean;
    busy?: boolean;
    open?: boolean;
    children?: Snippet;
    triggerClass?: string;
  } = $props();

  // Keep the exact time requested or agreed in chat available when accepting a request.
  let now = $state(new Date());
  let refused = $state(false);
  let trigger = $state<HTMLButtonElement | null>(null);
  // In the single-column task editor the trigger can span nearly the entire
  // content area. Flipping a side popover cannot help if neither side fits.
  const centered = $derived.by(() => {
    const width = innerWidth.current ?? 0;
    if (width < 800) return true;
    if (!open || !trigger) return false;
    const rect = trigger.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return Math.max(rect.left, width - rect.right) < 21 * rem + 10 + 12;
  });
  const choices = $derived(dueChoices(now, { asked, worked, newDate }));
  function choose(iso: string | null) {
    now = new Date();
    refused = !choiceStands(iso, now);
    if (!refused && !busy) onpick(iso);
  }
</script>

{#snippet calendar()}
  <DueCalendar
    {item}
    {label}
    {busy}
    {onpick}
    current={newDate?.due ?? null}
    clearable={!required && (!newDate || !!newDate.due)}
  />
{/snippet}

{#snippet button()}
  <Popover.Root bind:open>
    <Popover.Trigger
      bind:ref={trigger}
      type="button"
      disabled={busy}
      class={triggerClass ??
        'pressable text-small border-border-control hover:bg-surface-card-hover inline-flex h-7 items-center gap-1.5 rounded-full border px-3 font-medium'}
    >
      {#if children}{@render children()}{:else}<Icon name="calendar" size={14} />Pick a date{/if}
    </Popover.Trigger>
    <Popover.Portal>
      {const title = $derived(label + ' for ' + item.title)}
      {const panel = $derived(
        'bg-surface-card text-content-primary border-border-control z-50 w-[21rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-16 border shadow-xl'
      )}
      {#if centered}
        <Popover.ContentStatic
          aria-label={title}
          class="{panel} fixed inset-0 m-auto h-fit max-h-[calc(100dvh-1.5rem)]"
        >
          {@render calendar()}
        </Popover.ContentStatic>
      {:else}
        <Popover.Content
          aria-label={title}
          side="left"
          sideOffset={10}
          collisionPadding={12}
          class={panel}
          style="max-block-size: min(calc(100dvh - 1.5rem), var(--bits-popover-content-available-height));"
        >
          {@render calendar()}
        </Popover.Content>
      {/if}
    </Popover.Portal>
  </Popover.Root>
{/snippet}

{#if children}
  {@render button()}
{:else}
  <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
    {#each choices as c (c.label)}
      <Chip onclick={() => choose(c.iso)}>{c.label}</Chip>
    {/each}
    {@render button()}
    {#if refused}<p class="text-content-muted text-caption basis-full" role="status">
        {PAST_TIME}
      </p>{/if}
  </div>
{/if}
