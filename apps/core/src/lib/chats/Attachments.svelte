<script lang="ts">
  import { tick } from 'svelte';
  import { Tooltip } from 'bits-ui';
  import type { unfinished } from '#lib/unfinished.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { insertFiles, withoutMarkers, type Attachment } from './attachments.ts';

  let {
    composer,
    box,
    onremove,
    disabled = false
  }: {
    composer: ReturnType<typeof unfinished>;
    box: HTMLTextAreaElement | undefined;
    onremove?: () => void;
    disabled?: boolean;
  } = $props();
  let row = $state<HTMLUListElement>();
  let picker: HTMLInputElement;
  $effect(() => {
    if (composer.files.some((item) => item.problem))
      row?.querySelector('[data-problem]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  let problem = $state('');
  function add(files: File[]) {
    if (!box || !files.length || disabled) return;
    try {
      const next = insertFiles(
        composer.text,
        composer.files,
        files,
        box.selectionStart,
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
  <span class="max-w-36 text-start">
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

{#if composer.files.length || problem}
  <div class="min-w-0 basis-full pt-2">
    {#if composer.files.length}
      <Tooltip.Provider delayDuration={150}>
        <ul bind:this={row} aria-label="Attachments" class="flex gap-2 overflow-x-auto py-1">
          {#each composer.files as item (item)}
            <li
              data-problem={item.problem ? '' : undefined}
              class="flex shrink-0 items-center gap-2 rounded-10 border p-1 pe-1.5 {item.problem
                ? 'border-status-danger bg-status-danger-surface inset-ring-status-danger inset-ring'
                : 'bg-surface-card border-border-control'}"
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
              {:else}
                {#if item.image}
                  <img use:preview={item.file} alt="" class="size-10 rounded-6 object-cover" />
                {:else}
                  <span
                    class="bg-accent-surface text-accent-label grid size-10 place-items-center rounded-6"
                  >
                    <Icon name="file" size={20} />
                  </span>
                {/if}
                {@render label(item)}
              {/if}
              <button
                type="button"
                {disabled}
                class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover grid size-7 place-items-center rounded-6"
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
  </div>
{/if}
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
<button
  type="button"
  {disabled}
  aria-label="Attach files"
  title="Attach files or paste into the message"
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
