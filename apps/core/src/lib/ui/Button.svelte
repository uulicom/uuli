<script lang="ts" module>
  /** Each variant's look, for a control that must keep its own size or shape. */
  export const LOOK = {
    primary:
      'bg-action-primary text-action-primary-label hover:bg-action-primary-hover font-semibold',
    secondary:
      'border border-border-control text-action-secondary-label hover:bg-surface-card-hover hover:border-border-strong font-medium',
    quiet:
      'text-action-quiet-label hover:text-content-primary hover:bg-surface-card-hover font-medium',
    danger:
      'text-action-quiet-label hover:text-status-danger-label hover:bg-status-danger-surface font-medium'
  };
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * The button. Primary is the one thing a screen most wants you to do, and there is at most one
   * in view. Secondary is every other real action. Quiet is for stepping back: cancel, skip,
   * remove. Danger is quiet until hovered, then says what it is. Every one gives a little when
   * pressed (`pressable`), so a click is felt before its result is seen.
   */
  let {
    variant = 'primary',
    size = 'md',
    type = 'button',
    disabled = false,
    busy = false,
    onclick,
    title,
    class: className = '',
    children,
    ...rest
  }: {
    variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
    size?: 'sm' | 'md' | 'lg';
    type?: 'button' | 'submit';
    disabled?: boolean;
    busy?: boolean;
    onclick?: (e: MouseEvent) => void;
    title?: string;
    class?: string;
    children: Snippet;
    [key: `aria-${string}`]: unknown;
  } = $props();

  const sizes = {
    sm: 'h-7 px-2.5 text-small rounded-8 gap-1.5',
    md: 'h-8.5 px-3.5 text-body rounded-10 gap-2',
    lg: 'h-11 px-6 text-reading rounded-12 gap-2'
  };
</script>

<button
  {type}
  {title}
  disabled={disabled || busy}
  aria-busy={busy}
  {onclick}
  {...rest}
  class="pressable inline-flex shrink-0 items-center justify-center whitespace-nowrap disabled:opacity-45 {sizes[
    size
  ]} {LOOK[variant]} {className}"
>
  {#if busy}
    <span
      class="size-3.5 animate-spin rounded-full border-2 border-current border-e-transparent"
      aria-hidden="true"
    ></span>
  {/if}
  {@render children()}
</button>
