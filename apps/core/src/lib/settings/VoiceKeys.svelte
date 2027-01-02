<script lang="ts">
  let { label, size = 'md' }: { label: string; size?: 'sm' | 'md' | 'lg' } = $props();
  const sizes = {
    sm: 'h-5 min-w-5 rounded-6 px-1 text-small',
    md: 'h-6 min-w-6 rounded-6 px-1.5 text-small',
    lg: 'h-9 min-w-9 rounded-8 px-1.5 text-level-3'
  };
</script>

<kbd
  class="inline-flex flex-wrap items-center justify-center align-middle font-sans {size === 'lg'
    ? 'gap-1.5'
    : 'gap-1'}"
  aria-label={label}
  title={label}
>
  {#each label.split(' + ') as key}
    <span
      class={[
        `border-border-control bg-surface-inset text-content-primary inline-grid place-items-center border font-medium ${
          sizes[size]
        }`,
        { raised: size === 'lg', space: size === 'lg' && key === 'Space' }
      ]}
      aria-hidden="true"
    >
      {key === 'Command'
        ? '⌘'
        : key === 'Option'
          ? '⌥'
          : key === 'Shift'
            ? '⇧'
            : key === 'Control'
              ? '⌃'
              : key}
    </span>
  {/each}
</kbd>

<style>
  .raised {
    background:
      linear-gradient(var(--color-border-subtle), transparent), var(--color-surface-inset);
    border-block-end-width: 2px;
    box-shadow:
      inset 0 1px var(--color-border-subtle),
      var(--shadow-1);
  }
  .space {
    font-size: var(--text-heading);
    padding-inline: 0.625rem;
  }
</style>
