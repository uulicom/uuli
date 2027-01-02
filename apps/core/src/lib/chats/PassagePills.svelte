<script lang="ts">
  import { fromAction } from 'svelte/attachments';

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
  let anchor = $state<HTMLButtonElement>();

  function close() {
    active = -1;
    done();
  }

  function position(panel: HTMLElement) {
    const button = anchor;
    if (!button) return;
    panel.showPopover();
    function align() {
      if (!button?.isConnected) return;
      const rect = button.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const rtl = getComputedStyle(button).direction === 'rtl';
      const start = rtl ? window.innerWidth - rect.right : rect.left;
      const x = Math.max(8, Math.min(start, window.innerWidth - width - 8));
      const above = rect.top >= height + 20;
      panel.style.insetInlineStart = x + 'px';
      panel.style.insetBlockStart =
        Math.max(
          8,
          Math.min(
            above ? rect.top - height - 12 : rect.bottom + 12,
            window.innerHeight - height - 8
          )
        ) + 'px';
      panel.style.setProperty(
        '--pointer',
        Math.max(14, Math.min(width - 24, start - x + Math.min(42, rect.width / 2))) + 'px'
      );
      panel.classList.toggle('below', !above);
    }
    align();
    panel.querySelector('input')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(align);
    observer.observe(panel);
    observer.observe(button);
    window.addEventListener('resize', align);
    document.addEventListener('scroll', align, true);
    return {
      destroy() {
        observer.disconnect();
        window.removeEventListener('resize', align);
        document.removeEventListener('scroll', align, true);
      }
    };
  }

  $effect(() => {
    if (active >= items.length) active = -1;
  });
</script>

{#if items.length}
  <div class="flex min-w-0 flex-wrap gap-1.5 text-small max-h-48 overflow-y-auto p-1">
    {#each items as item, i}
      <div
        class={[
          'flex min-w-0 max-w-full items-center rounded-12 border bg-surface-inset',
          { 'border-border-control': active !== i, 'border-accent-label': active === i }
        ]}
      >
        <button
          type="button"
          class="flex min-w-0 items-center gap-1.5 ps-2 py-1 pe-1"
          {disabled}
          aria-expanded={active === i}
          title={item.text}
          onclick={(e) => {
            anchor = e.currentTarget;
            active = active === i ? -1 : i;
          }}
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
  </div>
  {#if items[active]}
    {#key active}
      <div
        popover="auto"
        {@attach fromAction(position)}
        ontoggle={(event) => {
          if (!event.currentTarget.matches(':popover-open') && event.currentTarget.isConnected)
            active = -1;
        }}
        class="passage-panel fixed m-0 overflow-visible rounded-12 border border-border-control bg-surface-card p-2 text-small text-content-primary shadow-xl"
      >
        <p
          class="copyable max-h-32 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-content-secondary ps-2 border-s-2 border-accent-line mb-3"
        >
          {items[active].text}
        </p>
        <div
          class="flex items-center gap-1 rounded-16 focus-within:ring-1 focus-within:ring-accent-surface bg-surface-inset ps-3 pe-1 py-1"
        >
          <input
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
            Done
          </button>
        </div>
      </div>
    {/key}
  {/if}
{/if}

<style>
  .passage-panel {
    inset: auto;
    inline-size: min(23rem, 100vw - 1rem);
  }
  .passage-panel::after {
    content: '';
    position: absolute;
    inset-inline-start: var(--pointer);
    inset-block-end: -7px;
    inline-size: 12px;
    block-size: 12px;
    background: inherit;
    border-inline-end: inherit;
    border-block-end: inherit;
    transform: rotate(45deg);
  }
  .passage-panel:global(.below)::after {
    inset-block-start: -7px;
    transform: rotate(225deg);
  }
</style>
