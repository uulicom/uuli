<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { platform } from '#lib/platform.svelte.ts';
  import { tick, type Snippet } from 'svelte';
  import { Portal, Tooltip } from 'bits-ui';
  import type { unfinished } from '#lib/unfinished.svelte.ts';
  import ComposerActions from './ComposerActions.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import {
    droppedFiles,
    insertFiles,
    isFileDrag,
    withoutMarkers,
    type Attachment
  } from './attachments.ts';

  let {
    composer,
    box,
    onremove,
    children,
    actions,
    controls,
    invite,
    workflow,
    project,
    linked = false,
    toolbar = false,
    disabled = false
  }: {
    composer: ReturnType<typeof unfinished>;
    box: HTMLTextAreaElement | undefined;
    onremove?: () => void;
    children: Snippet;
    actions: Snippet;
    controls?: Snippet;
    invite?: () => void;
    workflow?: () => void;
    project?: () => void;
    linked?: boolean;
    toolbar?: boolean;
    disabled?: boolean;
  } = $props();
  let row = $state<HTMLUListElement>();
  let picker: HTMLInputElement;
  $effect(() => {
    if (composer.files.some((item) => item.problem))
      row?.querySelector('[data-problem]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  let problem = $state('');
  let target = $state<DOMRect>();
  function add(files: File[], drop = false) {
    if (!box || !files.length || disabled) return;
    try {
      const next = insertFiles(
        composer.text,
        composer.files,
        files,
        // Dropping anywhere on the page should preserve selected draft text.
        drop ? box.selectionEnd : box.selectionStart,
        box.selectionEnd
      );
      composer.attach(next.text, next.files);
      problem = '';
      focus(next.caret);
    } catch (e) {
      problem = (e as Error).message;
    }
  }
  async function focus(at: number) {
    await tick();
    box?.focus();
    box?.setSelectionRange(at, at);
  }
  function remove(item: Attachment) {
    const text = withoutMarkers(composer.text, [item]);
    const at = composer.text.indexOf(item.marker);
    composer.attach(
      text.trim() ? text : '',
      composer.files.filter((a) => a.marker !== item.marker)
    );
    problem = '';
    onremove?.();
    void focus(at < 0 ? text.length : at);
  }
  $effect(() => {
    const area = box;
    if (!area) return;
    function paste(event: ClipboardEvent) {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!files.length) return;
      event.preventDefault();
      add(files);
    }
    area.addEventListener('paste', paste);
    return () => area.removeEventListener('paste', paste);
  });
  $effect(() => {
    const main = box?.closest<HTMLElement>('[data-chat-thread], main');
    if (!main || disabled) return;
    const area = main;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    function clear() {
      target = undefined;
    }
    const inPreview = (event: DragEvent) =>
      event.target instanceof Element && event.target.closest('[data-preview-panel]');
    function over(event: DragEvent) {
      if (inPreview(event)) return clear();
      if (!isFileDrag(event.dataTransfer) || !event.dataTransfer) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      target ??= area.getBoundingClientRect();
    }
    function leave(event: DragEvent) {
      if (event.relatedTarget instanceof Node && area.contains(event.relatedTarget)) return;
      clear();
    }
    function drop(event: DragEvent) {
      clear();
      if (inPreview(event)) return;
      const data = event.dataTransfer;
      if (!data || !isFileDrag(data)) return;
      event.preventDefault();
      try {
        add(droppedFiles(data), true);
      } catch (e) {
        problem = (e as Error).message;
        box?.focus();
      }
    }
    area.addEventListener('dragenter', over, options);
    area.addEventListener('dragover', over, options);
    area.addEventListener('dragleave', leave, options);
    area.addEventListener('drop', drop, options);
    window.addEventListener('dragend', clear, options);
    window.addEventListener('blur', clear, options);
    return () => {
      controller.abort();
      clear();
    };
  });
  function preview(img: HTMLImageElement, file: File) {
    const url = URL.createObjectURL(file);
    img.src = url;
    return {
      destroy() {
        URL.revokeObjectURL(url);
      }
    };
  }
</script>

{#snippet label(item: Attachment)}
  <span class="block max-w-36 text-start">
    <span
      class="text-small block truncate font-medium"
      title={item.problem ? undefined : item.file.name}
    >
      {item.file.name}
    </span>
    <span
      class="block text-caption {item.problem ? 'text-status-danger-label' : 'text-content-muted'}"
    >
      {item.marker.slice(2, -1)} · {item.problem
        ? 'Can’t read'
        : Math.ceil(item.file.size / 1024) + ' KB'}
    </span>
  </span>
{/snippet}

{#if target}
  <Portal>
    <div
      class="pointer-events-none fixed z-40 p-3"
      style:inset-block-start={target.y + 'px'}
      style:inset-inline-start={target.x + 'px'}
      style:inline-size={target.width + 'px'}
      style:block-size={target.height + 'px'}
    >
      <div
        class="border-accent-line bg-surface-card/80 grid h-full place-items-center rounded-14 border-2 border-dashed backdrop-blur-sm"
      >
        <div
          role="status"
          class="text-accent-label bg-surface-card flex items-center gap-3 rounded-14 px-5 py-4 font-semibold shadow-2"
        >
          <Icon name="file" size={22} />
          Drop files to attach
        </div>
      </div>
    </div>
  </Portal>
{/if}

<div class="flex min-w-0 flex-1 flex-col">
  {#if composer.files.length}
    <Tooltip.Provider delayDuration={150}>
      <ul
        bind:this={row}
        aria-label="Attachments"
        class="composer-scroll flex items-center gap-2 overflow-x-auto py-1.5 ps-0.5 pe-1.5"
      >
        {#each composer.files as item (item)}
          {const tile = $derived(item.image && !item.problem)}
          <li
            data-problem={item.problem ? '' : undefined}
            class="relative flex shrink-0 items-center gap-2 rounded-10 {tile
              ? 'size-20'
              : 'border p-1 pe-1.5 ' +
                (item.problem
                  ? 'border-status-danger bg-status-danger-surface inset-ring-status-danger inset-ring'
                  : 'bg-surface-card border-border-control')}"
          >
            {#if item.problem}
              <Tooltip.Root>
                <Tooltip.Trigger class="flex cursor-help items-center gap-2 rounded-6">
                  <span class="text-status-danger-label grid size-10 place-items-center">
                    <Icon name="alert" size={20} />
                  </span>
                  {@render label(item)}
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    role="tooltip"
                    sideOffset={10}
                    collisionPadding={12}
                    class="bg-surface-card border-border-control text-content-primary text-small z-50 w-72 max-w-[calc(100vw-1.5rem)] rounded-10 border px-3 py-2 shadow-2"
                  >
                    <strong class="block wrap-anywhere">{item.file.name}</strong>
                    {item.problem}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            {:else if tile}
              <Tooltip.Root>
                <Tooltip.Trigger
                  type="button"
                  aria-label={item.marker.slice(2, -1) + ', ' + item.file.name}
                  class="bg-surface-card relative size-full cursor-zoom-in overflow-hidden rounded-10"
                >
                  <img
                    {@attach fromAction(preview, () => item.file)}
                    alt=""
                    class="size-full object-cover"
                  />
                  <span class="border-border-control absolute inset-0 rounded-10 border"></span>
                  <span
                    class="bg-surface-inverted/90 text-content-inverted text-caption absolute start-1 [inset-block-end:0.25rem] rounded-6 px-1.5 font-medium tabular-nums"
                  >
                    #{item.marker.slice('[#Image '.length, -1)}
                  </span>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    side="top"
                    sideOffset={10}
                    collisionPadding={12}
                    class="bg-surface-card border-border-control text-content-primary z-50 w-64 max-w-[calc(100vw-1.5rem)] rounded-14 border p-2 shadow-2"
                  >
                    <img
                      {@attach fromAction(preview, () => item.file)}
                      alt=""
                      class="bg-surface-sunken mb-2 max-h-[40vh] w-full rounded-8 object-contain"
                    />
                    {@render label(item)}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            {:else}
              <span
                class="bg-accent-surface text-accent-label grid size-10 place-items-center rounded-6"
              >
                <Icon name="file" size={20} />
              </span>
              {@render label(item)}
            {/if}
            <button
              type="button"
              {disabled}
              class="pressable hover:bg-surface-card-hover grid place-items-center {tile
                ? 'bg-surface-card border-border-control text-content-primary absolute -end-1 [inset-block-start:-0.25rem] size-6 rounded-full border shadow-1'
                : 'text-content-muted hover:text-content-primary size-7 rounded-6'}"
              aria-label={'Remove ' + item.marker.slice(2, -1)}
              title="Remove attachment"
              onclick={() => remove(item)}
            >
              <Icon name="x" size={14} />
            </button>
          </li>
        {/each}
      </ul>
    </Tooltip.Provider>
  {/if}
  {#if problem}<p role="status" class="text-small text-status-danger-label">{problem}</p>{/if}
  {@render children()}
</div>
<div
  class="flex items-center {controls
    ? 'min-w-0 -mx-1 gap-1 @max-[470px]:gap-0.5'
    : toolbar
      ? 'shrink-0 flex-wrap gap-2'
      : 'compose-actions shrink-0 flex-col justify-end gap-0.5'}"
>
  {#if controls}
    <ComposerActions
      attach={() => picker.click()}
      {invite}
      {workflow}
      {project}
      {linked}
      {disabled}
    />
    <div class="flex min-w-0 flex-1 items-center gap-1.5 @max-[470px]:gap-1">
      {@render controls()}
    </div>
  {/if}
  <div class={controls ? 'ms-auto flex shrink-0 items-center gap-0.5' : 'contents'}>
    <input
      hidden
      multiple
      type="file"
      bind:this={picker}
      onchange={() => {
        add(Array.from(picker.files ?? []));
        picker.value = '';
      }}
    />
    {#if !controls}
      <button
        type="button"
        {disabled}
        aria-label="Attach files"
        title="Choose files, paste, or drag them into the chat"
        class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover grid size-9 shrink-0 place-items-center rounded-10"
        onclick={() => picker.click()}
      >
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="m20 11-8.4 8.4a5.65 5.65 0 0 1-8-8L13 2a3.9 3.9 0 0 1 5.5 5.5l-9.2 9.2a2.1 2.1 0 0 1-3-3l8.3-8.3"
          />
        </svg>
      </button>
    {/if}
    {@render actions()}
  </div>
</div>

<style>
  @media (min-width: 760px) and (max-height: 720px) {
    .compose-actions {
      flex-direction: row;
      align-items: flex-end;
    }
  }
</style>
