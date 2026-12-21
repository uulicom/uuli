<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Popover } from 'bits-ui';

  let {
    label,
    trigger,
    children,
    open = $bindable(false),
    align = 'end',
    class: style = '',
    width = 'w-60',
    onopen,
    disabled = false
  }: {
    label: string;
    trigger: Snippet;
    children: Snippet;
    open?: boolean;
    align?: 'start' | 'end';
    class?: string;
    width?: string;
    onopen?: () => void;
    disabled?: boolean;
  } = $props();
</script>

<Popover.Root
  bind:open
  onOpenChange={(value) => {
    if (value) onopen?.();
  }}
>
  <Popover.Trigger
    type="button"
    {disabled}
    aria-label={label}
    title={label}
    class="flex items-center justify-center hover:bg-accent-surface hover:text-accent-label data-[state=open]:bg-accent-surface data-[state=open]:text-accent-label disabled:opacity-50 {style}"
  >
    {@render trigger()}
  </Popover.Trigger>
  <Popover.Portal>
    <Popover.Content
      aria-label={label}
      {align}
      sideOffset={5}
      collisionPadding={10}
      class="z-50 {width} max-w-[calc(100vw-1.25rem)] overflow-y-auto rounded-12 border border-border-subtle bg-surface-card p-1.5 text-small text-content-primary shadow-xl"
      style="max-block-size:var(--bits-popover-content-available-height)"
    >
      {@render children()}
    </Popover.Content>
  </Popover.Portal>
</Popover.Root>
