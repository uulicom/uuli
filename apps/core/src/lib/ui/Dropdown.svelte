<script lang="ts" generics="T extends string | number">
  import type { Snippet } from 'svelte';
  import { Select } from 'bits-ui';
  import Icon from './Icon.svelte';

  let {
    label,
    options,
    leading,
    value = $bindable(),
    onchange,
    portal,
    disabled = false,
    size = 'md',
    class: className = ''
  }: {
    label: string;
    leading?: Snippet<[T]>;
    options: readonly { value: T; label: string; disabled?: boolean }[];
    value: T;
    portal?: HTMLElement;
    onchange?: (value: T) => void;
    disabled?: boolean;
    size?: 'sm' | 'md';
    class?: string;
  } = $props();

  // Bits uses strings. Keep numbers and empty values intact, and draft text out of DOM attributes.
  const items = $derived(
    options.map(({ label, disabled }, i) => ({ value: String(i), label, disabled }))
  );
  const index = $derived(options.findIndex((item) => item.value === value));
  const selected = $derived(items[index]?.label);
  let open = $state(false);

  function choose(id: string) {
    const item = options[Number(id)];
    if (disabled || id === '' || !item || item.disabled || item.value === value) return;
    // Callers saving asynchronously keep the last confirmed choice until the save succeeds.
    if (onchange) onchange(item.value);
    else value = item.value;
  }
</script>

<Select.Root
  type="single"
  {items}
  bind:open
  disabled={disabled || !items.length}
  bind:value={() => (index < 0 ? '' : String(index)), choose}
>
  <Select.Trigger
    aria-label={label}
    data-no-carry
    title={open ? undefined : selected}
    class="field text-small text-content-primary data-[state=open]:border-accent-line inline-flex min-w-0 max-w-full items-center justify-between gap-2 text-start disabled:opacity-45 {size ===
    'sm'
      ? 'h-7 px-2'
      : 'h-8 px-2.5'} {className}"
  >
    {#if leading && index >= 0}{@render leading(value)}{/if}
    <span class="truncate">{selected ?? label}</span>
    <Icon name="chevron-down" size={14} class="text-content-muted shrink-0" />
  </Select.Trigger>
  <Select.Portal to={portal}>
    <Select.Content
      aria-label={label}
      align="start"
      sideOffset={5}
      collisionPadding={10}
      class="bg-surface-card border-border-control text-content-primary rounded-12 z-[70] overflow-hidden border p-1 shadow-xl"
      style="min-inline-size: max(8rem, var(--bits-select-anchor-width)); max-inline-size: min(26rem, calc(100vw - 1.5rem)); max-block-size: min(19rem, var(--bits-select-content-available-height));"
    >
      <Select.Viewport class="min-h-0 overflow-y-auto overscroll-contain">
        {#each items as item (item.value)}
          <Select.Item
            {...item}
            aria-disabled={item.disabled || undefined}
            class="text-small rounded-8 data-highlighted:bg-surface-inset data-disabled:opacity-45 data-selected:text-accent-label flex cursor-default items-center gap-3 px-2.5 py-1.5"
          >
            {#snippet children({ selected: checked })}
              {@render leading?.(options[Number(item.value)].value)}
              <span class="min-w-0 flex-1 wrap-anywhere">{item.label}</span>
              {#if checked}<Icon name="check" size={15} class="shrink-0" />{/if}
            {/snippet}
          </Select.Item>
        {/each}
      </Select.Viewport>
    </Select.Content>
  </Select.Portal>
</Select.Root>
