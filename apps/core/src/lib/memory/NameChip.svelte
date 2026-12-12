<script lang="ts">
  /**
   * One name Uuli knows, as a chip the map answers to. Pointing at it or reaching it with the
   * keyboard lights it and its neighbours on the map; pressing it selects it there and opens how
   * Uuli knows it. The same name can sit in several lists: every chip for it wears the selection.
   */
  let {
    id,
    name,
    times = undefined,
    where = undefined,
    selected = false,
    lit = false,
    onpick,
    onpeek = undefined
  }: {
    id: string;
    name: string;
    /** Seen this many times under this name, said after it. */
    times?: number;
    /** A file's folder, said after its name: "Documents/Mum". */
    where?: string;
    selected?: boolean;
    /** The pointer is on it on the map. */
    lit?: boolean;
    onpick: () => void;
    onpeek?: (id: string | null) => void;
  } = $props();
</script>

<button
  type="button"
  data-node={id}
  aria-pressed={selected}
  title={selected ? `${name} is selected on the map` : `Select ${name} on the map`}
  onclick={onpick}
  onpointerenter={() => onpeek?.(id)}
  onpointerleave={() => onpeek?.(null)}
  onfocus={() => onpeek?.(id)}
  onblur={() => onpeek?.(null)}
  class="text-small pressable inline-flex h-7 max-w-full shrink-0 items-center rounded-full border px-3 font-medium {selected
    ? 'bg-accent-surface border-accent-line text-content-primary'
    : lit
      ? 'border-border-strong bg-surface-card-hover text-content-primary'
      : 'border-border-subtle text-content-secondary hover:text-content-primary hover:border-border-strong hover:bg-surface-card-hover'}"
>
  <span class="truncate">{name}</span>
  {#if where}<span class="text-content-muted ms-1.5 min-w-0 truncate font-normal">
      in {where}
    </span>{/if}
  {#if times}<span class="text-content-muted ms-1.5 shrink-0 font-normal">{times} times</span>{/if}
</button>
