<script lang="ts">
  let {
    label,
    minimum,
    limit,
    width,
    resize,
    grip = false,
    dragging = $bindable(false)
  }: {
    label: string;
    minimum: number;
    limit: number;
    width: number;
    resize: (width?: number) => void;
    grip?: boolean;
    dragging?: boolean;
  } = $props();

  function startDrag(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary) return;
    // WebKit can start dragging the chat that moves under the original press point.
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(e.pointerId);
    dragging = true;
    const x0 = e.clientX;
    const w0 = width;
    // The edge is at the inline end: to the right in left-to-right, to the left in right-to-left.
    const sign = getComputedStyle(handle).direction === 'rtl' ? -1 : 1;
    const move = (m: PointerEvent) => resize(w0 + (m.clientX - x0) * sign);
    const stop = () => {
      dragging = false;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      handle.removeEventListener('lostpointercapture', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    handle.addEventListener('lostpointercapture', stop);
  }
  function nudge(e: KeyboardEvent) {
    const step = e.shiftKey ? 48 : 16;
    const rtl = getComputedStyle(e.currentTarget as HTMLElement).direction === 'rtl';
    if (e.key === 'ArrowRight') resize(width + (rtl ? -step : step));
    else if (e.key === 'ArrowLeft') resize(width + (rtl ? step : -step));
    else if (e.key === 'Home') resize(minimum);
    else if (e.key === 'End') resize(limit);
    else return;
    e.preventDefault();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -- a focusable separator with a value is the ARIA window-splitter pattern, which the lint does not know -->
<div
  role="separator"
  aria-orientation="vertical"
  aria-label={label}
  title="Drag or use arrow keys to resize. Double-click to reset."
  aria-valuemin={minimum}
  aria-valuemax={limit}
  aria-valuenow={width}
  tabindex="0"
  class="group/edge absolute inset-y-0 {grip
    ? '-end-1.5'
    : 'end-0'} z-40 w-3 cursor-col-resize touch-none focus-visible:outline-none"
  onpointerdown={startDrag}
  ondblclick={() => resize()}
  onkeydown={nudge}
>
  <span
    class="ease-out-soft absolute inset-y-0 {grip
      ? 'end-1.5'
      : 'end-0'} w-px transition-colors duration-(--motion-fast) {dragging
      ? 'bg-accent'
      : 'group-hover/edge:bg-border-strong group-focus-visible/edge:bg-accent bg-transparent'}"
  ></span>
  {#if grip}
    <span
      class="absolute end-[5px] inset-y-0 my-auto w-[3px] h-8 rounded-8 group-hover/edge:bg-accent-label group-focus-visible/edge:bg-accent-label {dragging
        ? 'bg-accent-label'
        : 'bg-border-strong'}"
    ></span>
  {/if}
</div>
