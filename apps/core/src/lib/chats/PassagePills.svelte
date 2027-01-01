<script lang="ts">
  import { tick } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import type { ChatPassage } from './passages.ts';

  let {
    items,
    change,
    done,
    disabled = false
  }: {
    items: ChatPassage[];
    change: (next: ChatPassage[]) => void;
    done: () => void;
    disabled?: boolean;
  } = $props();
  let active = $state(-1);
  let preview = $state(false);
  let field = $state<HTMLInputElement>();

  export async function open(index: number, show = false) {
    active = index;
    preview = show;
    await tick();
    field?.focus();
  }
  function close() {
    active = -1;
    done();
  }
  $effect(() => {
    if (active >= items.length) active = -1;
  });
</script>

{#if items.length}
  <div class="flex min-w-0 flex-wrap gap-1.5 text-small max-h-48 overflow-y-auto p-1">
    {#each items as item, i}
      <div
        class="flex min-w-0 max-w-full items-center rounded-12 border border-border-control bg-surface-inset"
        class:border-accent-line={active === i}
      >
        <button
          type="button"
          class="flex min-w-0 items-center gap-1.5 ps-2 py-1 pe-1"
          {disabled}
          aria-expanded={active === i}
          title={item.text}
          onclick={() => (active === i && preview ? close() : open(i, true))}
        >
          <Icon name="quote" size={15} class="shrink-0 text-content-muted" />
          <span class="truncate max-w-56">{item.text}</span>
          {#if item.comment.trim()}<span class="truncate max-w-32 text-accent-label">
              {item.comment}
            </span>{/if}
        </button>
        <button
          type="button"
          class="pressable shrink-0 rounded-12 p-1.5 text-content-secondary"
          aria-label="Remove passage {i + 1}"
          {disabled}
          onclick={() => {
            change(items.filter((_, n) => n !== i));
            close();
          }}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
    {/each}
    {#if items[active]}
      <div class="w-full min-w-0">
        {#if preview}<p
            class="copyable max-h-16 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-content-secondary ps-2 border-s-2 border-accent-line mb-1"
          >
            {items[active].text}
          </p>{/if}
        <div
          class="flex items-center gap-1 rounded-16 focus-within:ring-1 focus-within:ring-accent-surface bg-surface-inset ps-3 pe-1 py-1"
        >
          <input
            bind:this={field}
            class="min-w-0 flex-1 bg-transparent outline-none"
            {disabled}
            placeholder="Add an optional comment…"
            aria-label="Optional comment on passage {active + 1}"
            value={items[active].comment}
            oninput={(e) => {
              const comment = e.currentTarget.value;
              change(items.map((item, i) => (i === active ? { ...item, comment } : item)));
            }}
            onkeydown={(e) => {
              if (!e.isComposing && (e.key === 'Enter' || e.key === 'Escape')) {
                e.preventDefault();
                e.stopPropagation();
                close();
              }
            }}
          />
          <button
            type="button"
            class="pressable rounded-16 bg-surface-card p-1.5"
            aria-label="Done commenting"
            {disabled}
            onmousedown={(e) => e.preventDefault()}
            onclick={close}
          >
            <Icon name="check" size={16} />
          </button>
        </div>
      </div>
    {/if}
  </div>
{/if}
