<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { tick, type Snippet } from 'svelte';
  import Button from '../ui/Button.svelte';

  let {
    url,
    name,
    video = false,
    playback,
    actions,
    onerror
  }: {
    url: string;
    name: string;
    video?: boolean;
    playback?: { time: number };
    actions?: Snippet;
    onerror: () => void;
  } = $props();

  let stage = $state<HTMLDivElement>();
  let width = $state(0),
    height = $state(0);
  let iw = $state(0),
    ih = $state(0),
    duration = $state(0);
  let zoom = $state(0);
  const fit = $derived(
    Math.max(0.001, Math.min(1, (width - 24) / Math.max(1, iw), (height - 24) / Math.max(1, ih)))
  );
  const factor = $derived(zoom ? zoom / 100 : fit);
  const canPan = $derived(iw * factor > width || ih * factor > height);
  let pan = $state.raw<{ id: number; x: number; y: number; l: number; t: number; scale: number }>();

  async function resize(size: number, center = false) {
    // Keep the point under the middle of the viewport in view while zooming.
    const node = stage;
    if (!node) return;
    const x = center ? 0.5 : (node.scrollLeft + width / 2) / Math.max(1, node.scrollWidth);
    const y = center ? 0.5 : (node.scrollTop + height / 2) / Math.max(1, node.scrollHeight);
    zoom = size;
    await tick();
    node.scrollLeft = x * node.scrollWidth - width / 2;
    node.scrollTop = y * node.scrollHeight - height / 2;
  }
  function step(up: boolean) {
    const z = factor * 100;
    void resize(
      Math.max(
        5,
        Math.min(
          300,
          up
            ? (Math.floor(z / 25) + 1) * 25
            : z <= 25
              ? Math.round(z / 2)
              : (Math.ceil(z / 25) - 1) * 25
        )
      )
    );
  }
  function startPan(e: PointerEvent) {
    if (!stage || !canPan || e.button !== 0 || !e.isPrimary) return;
    stage.setPointerCapture(e.pointerId);
    pan = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      l: stage.scrollLeft,
      t: stage.scrollTop,
      scale: stage.getBoundingClientRect().width / stage.clientWidth
    };
  }
  function move(e: PointerEvent) {
    if (!stage || !pan || pan.id !== e.pointerId) return;
    stage.scrollLeft = pan.l - (e.clientX - pan.x) / pan.scale;
    stage.scrollTop = pan.t - (e.clientY - pan.y) / pan.scale;
  }
  function resume(node: HTMLVideoElement) {
    const state = playback;
    function loaded() {
      if (state && state.time > 0 && state.time < node.duration) node.currentTime = state.time;
      iw = node.videoWidth;
      ih = node.videoHeight;
      duration = node.duration;
    }
    function save() {
      if (state && node.readyState) state.time = node.ended ? 0 : node.currentTime;
    }
    node.addEventListener('loadedmetadata', loaded);
    node.addEventListener('timeupdate', save);
    return {
      destroy() {
        save();
        node.pause();
        node.removeEventListener('loadedmetadata', loaded);
        node.removeEventListener('timeupdate', save);
      }
    };
  }
</script>

<div
  class="flex shrink-0 items-center gap-1 border-b border-border-subtle px-2 py-1 text-caption text-content-secondary"
>
  <span class="truncate me-auto ps-1 tabular-nums">
    {video ? 'Video' : 'Image'}{iw ? ' · ' + iw + ' × ' + ih : ''}
  </span>
  {#if video}
    {#if Number.isFinite(duration) && duration > 0}
      <span class="tabular-nums py-1.5">
        {Math.floor(duration / 60)}:{String(Math.floor(duration % 60)).padStart(2, '0')}
      </span>
    {/if}
  {:else}
    <Button
      variant="quiet"
      size="sm"
      disabled={zoom > 0 && zoom <= 5}
      onclick={() => step(false)}
      aria-label="Zoom out"
      title="Zoom out"
    >
      −
    </Button>
    <button
      type="button"
      class="pressable min-w-11 rounded-6 p-1 tabular-nums hover:bg-surface-card-hover"
      aria-label="Actual size"
      title="Actual size"
      onclick={() => resize(100, true)}
    >
      {Math.max(1, Math.round(factor * 100))}%
    </button>
    <Button
      variant="quiet"
      size="sm"
      disabled={zoom >= 300}
      onclick={() => step(true)}
      aria-label="Zoom in"
      title="Zoom in"
    >
      +
    </Button>
    <button
      type="button"
      class="pressable rounded-6 px-2 py-1.5 hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
      aria-pressed={!zoom}
      onclick={() => resize(0)}
    >
      Fit
    </button>
  {/if}
  {@render actions?.()}
</div>
{#if video}
  <!-- svelte-ignore a11y_media_has_caption (The local movie may have no caption track.) -->
  <video
    class="block w-full min-h-0 flex-1 object-contain bg-surface-inset"
    aria-label={'Play ' + name}
    {@attach fromAction(resume)}
    controls
    playsinline
    preload="metadata"
    src={url}
    {onerror}
  ></video>
{:else}
  <div
    bind:this={stage}
    bind:clientWidth={width}
    bind:clientHeight={height}
    role="group"
    aria-label="Image viewer"
    class={[
      'flex min-h-0 flex-1 overflow-auto overscroll-contain bg-image-horizon',
      { 'cursor-grab': canPan && !pan, 'cursor-grabbing': !!pan }
    ]}
    onpointerdown={startPan}
    onpointermove={move}
    onlostpointercapture={() => (pan = undefined)}
    ondblclick={() => resize(zoom ? 0 : 100, true)}
  >
    <img
      class="m-auto block max-w-none shrink-0 self-start bg-surface-inset shadow-3"
      draggable="false"
      alt={name}
      src={url}
      style:inline-size={iw ? iw * factor + 'px' : 'auto'}
      onload={({ currentTarget }) => {
        if (currentTarget instanceof HTMLImageElement) {
          iw = currentTarget.naturalWidth;
          ih = currentTarget.naturalHeight;
        }
      }}
      {onerror}
    />
  </div>
{/if}
