<script lang="ts">
  let {
    label,
    vertical = false,
    resize,
    reset
  }: {
    label: string;
    vertical?: boolean;
    resize: (delta: number) => void;
    reset: () => void;
  } = $props();
  let previous = $state<number>();
  function position(e: PointerEvent) {
    return vertical ? e.clientX : e.clientY;
  }
  function move(node: HTMLElement, delta: number) {
    resize(vertical && getComputedStyle(node).direction === 'rtl' ? -delta : delta);
  }
</script>

<button
  type="button"
  class={{ vertical: vertical, active: previous !== undefined }}
  aria-label={label}
  title="Drag or use arrow keys to resize. Double-click to reset."
  onpointerdown={(e) => {
    if (e.button || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    previous = position(e);
  }}
  onpointermove={(e) => {
    if (previous === undefined) return;
    move(e.currentTarget, position(e) - previous);
    previous = position(e);
  }}
  onlostpointercapture={() => (previous = undefined)}
  ondblclick={reset}
  onkeydown={(e) => {
    const keys = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    move(e.currentTarget, e.key === keys[0] ? -16 : 16);
  }}
></button>

<style>
  button {
    z-index: 20;
    position: relative;
    flex: none;
    touch-action: none;
    block-size: 9px;
    margin-block: -4px;
    cursor: row-resize;
  }
  button.vertical {
    block-size: auto;
    inline-size: 9px;
    margin-block: 0;
    margin-inline: -4px;
    cursor: col-resize;
  }
  button::after {
    content: '';
    display: block;
    block-size: 1px;
    inline-size: 100%;
    background: var(--color-border-subtle);
  }
  button.vertical::after {
    block-size: 100%;
    inline-size: 1px;
    margin-inline: auto;
  }
  button:is(:hover, .active, :focus-visible)::after {
    background: var(--color-accent);
  }
</style>
