<script lang="ts">
  import Icon from '../ui/Icon.svelte';
  import { promptIndex } from './find-text.ts';
  let {
    view,
    content,
    box,
    jumped
  }: {
    view: HTMLElement | undefined;
    content: HTMLElement | undefined;
    box: HTMLTextAreaElement | undefined;
    jumped: () => void;
  } = $props();
  let scrolling = $state(false);
  $effect(() => {
    const area = view;
    if (!area || !content) return;
    const observer = new ResizeObserver(() => {
      scrolling = area.scrollHeight > area.clientHeight + 1;
    });
    observer.observe(area);
    observer.observe(content);
    return () => observer.disconnect();
  });
  let active: HTMLElement | undefined;
  let last = -1;
  function move(direction: number) {
    if (!view) return;
    const prompts = Array.from(view.querySelectorAll<HTMLElement>('[data-prompt]'));
    if (!prompts.length) return;
    const anchor = view.getBoundingClientRect().top + 24;
    const offsets = prompts.map((p) => p.getBoundingClientRect().top - anchor);
    const current = active && Math.abs(view.scrollTop - last) < 2 ? prompts.indexOf(active) : -1;
    const index = promptIndex(offsets, direction, current);
    active = prompts[index];
    view.scrollTop = active ? view.scrollTop + offsets[index] : view.scrollHeight;
    last = view.scrollTop;
    jumped();
  }
  function keyboard(e: KeyboardEvent) {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.shiftKey ||
      !['ArrowUp', 'ArrowDown'].includes(e.key) ||
      !view ||
      !scrolling ||
      view.closest('[inert]') ||
      document.querySelector('dialog[open],[aria-modal=true]')
    )
      return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target === box) {
      if (box.value) return;
    } else if (
      target !== document.body &&
      !target.closest('[data-prompt-controls]') &&
      (!view.contains(target) ||
        target.closest('input,textarea,select,button,a,[contenteditable],[role=menu]'))
    )
      return;
    e.preventDefault();
    move(e.key === 'ArrowUp' ? -1 : 1);
  }
</script>

<svelte:window onkeydown={keyboard} />
{#if scrolling}
  <div class="sticky top-1/2 h-0 z-10">
    <nav
      data-prompt-controls
      aria-label="Your prompts"
      class="absolute -end-9 -translate-y-1/2 flex flex-col rounded-full shadow-sm border border-border-subtle bg-surface-page text-content-secondary"
    >
      {#each [-1, 1] as direction}
        {const label = $derived(
          direction < 0 ? 'Previous prompt' : 'Next prompt or latest message'
        )}
        <button
          class="flex size-7 items-center justify-center rounded-full hover:bg-surface-card-hover hover:text-accent-label"
          aria-label={label}
          aria-keyshortcuts={direction < 0 ? 'ArrowUp' : 'ArrowDown'}
          title={label + (direction < 0 ? ' ↑' : ' ↓')}
          onclick={() => move(direction)}
        >
          <Icon name="chevron-down" size={17} class={direction < 0 ? 'rotate-180' : ''} />
        </button>
      {/each}
    </nav>
  </div>
{/if}
