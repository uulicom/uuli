<script lang="ts">
  import type { Annotation } from '#lib/screen/annotations.ts';
  import type { Strokes } from '#lib/screen/geometry.ts';
  import Icon from '#lib/ui/Icon.svelte';
  let {
    picture,
    marks = $bindable(),
    annotations,
    remove,
    readonly
  }: {
    picture: { width: number; height: number; rgba: string };
    marks: Strokes;
    annotations: Annotation[];
    remove: () => void;
    readonly: boolean;
  } = $props();
  import { paint } from './ink.ts';
  let canvas: HTMLCanvasElement;
  let pointer: number | undefined;
  let drawing = false;
  function point(e: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(box.width / picture.width, box.height / picture.height);
    const x = (e.clientX - box.x - box.width / 2) / scale + picture.width / 2;
    const y = (e.clientY - box.y - box.height / 2) / scale + picture.height / 2;
    if (x < 0 || y < 0 || x > picture.width || y > picture.height) return;
    return [x, y] as [number, number];
  }
  function draw(e: PointerEvent) {
    if (e.pointerId !== pointer || readonly) return;
    const p = point(e);
    if (!p) {
      drawing = false;
      return;
    }
    if (!drawing) {
      if (marks.length >= 32) return;
      marks.push([]);
      drawing = true;
    }
    const line = marks[marks.length - 1];
    if (line.length < 1024) line.push(p);
  }
  const raw = $derived.by(() => {
    const bytes = Uint8ClampedArray.from(atob(picture.rgba), (c) => c.charCodeAt(0));
    return new ImageData(bytes, picture.width, picture.height);
  });
  $effect(() => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(raw, 0, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const path of marks) {
      if (!path.length) continue;
      ctx.beginPath();
      ctx.moveTo(...path[0]);
      for (const p of path) ctx.lineTo(...p);
      ctx.lineTo(path.at(-1)![0] + 0.1, path.at(-1)![1]);
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.strokeStyle = 'rgb(255 23 92)';
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }
    paint(ctx, picture, annotations);
  });
</script>

<div class="flex items-center gap-2 text-small">
  <Icon name="image" size={16} />{readonly
    ? 'Window snapshot'
    : 'Draw on the picture to point something out.'}
  {#if !readonly}
    <button class="ms-auto" disabled={!marks.length} onclick={() => marks.pop()}>
      <Icon name="undo" size={15} />Undo
    </button>
    <button disabled={!marks.length} onclick={() => (marks = [])}>Clear</button>
  {/if}
  <button class={{ 'ms-auto': readonly }} onclick={remove}>
    {readonly ? 'Hide picture' : 'Remove picture'}
  </button>
</div>
<canvas
  bind:this={canvas}
  width={picture.width}
  height={picture.height}
  aria-label="Selected window snapshot"
  class={[
    'min-h-0 w-full flex-1 rounded-xl bg-surface-inset object-contain',
    { editable: !readonly }
  ]}
  onpointerdown={(e) => {
    if (readonly || e.button !== 0 || pointer !== undefined) return;
    canvas.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    drawing = false;
    draw(e);
  }}
  onpointermove={draw}
  onlostpointercapture={() => {
    pointer = undefined;
    drawing = false;
  }}
></canvas>

<style>
  .editable {
    touch-action: none;
    cursor: crosshair;
  }
  button {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 10px;
    border-radius: 10px;
  }
  button:hover {
    background: var(--color-accent-surface);
  }
</style>
