<script lang="ts">
  /**
   * A switch. On wears the accent, the way a Mac's own switches wear theirs. The thumb stretches
   * a little while it is held and lands with a small spring, so flipping it feels like a thing.
   */
  let {
    checked = $bindable(false),
    label,
    describedBy,
    disabled = false,
    onchange
  }: {
    checked?: boolean;
    label: string;
    describedBy?: string;
    disabled?: boolean;
    onchange?: (checked: boolean) => void;
  } = $props();
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label={label}
  aria-describedby={describedBy}
  {disabled}
  onclick={() => {
    checked = !checked;
    onchange?.(checked);
  }}
  class="group/switch ease-out-soft relative inline-flex h-5.5 w-9.5 shrink-0 items-center rounded-full border transition-colors duration-(--motion-base) disabled:opacity-40 {checked
    ? 'bg-accent border-transparent'
    : 'bg-surface-inset border-border-control hover:border-border-strong'}"
>
  <span
    class="shadow-1 ease-spring absolute h-4.5 w-4.5 rounded-full transition-[inset-inline-start,inline-size,background-color] duration-(--motion-base) group-active/switch:w-5.5 motion-reduce:group-active/switch:w-4.5 {checked
      ? 'bg-content-inverted start-[calc(100%-1.25rem)] group-active/switch:start-[calc(100%-1.5rem)] motion-reduce:group-active/switch:start-[calc(100%-1.25rem)]'
      : 'bg-content-secondary start-px'}"
  ></span>
</button>
