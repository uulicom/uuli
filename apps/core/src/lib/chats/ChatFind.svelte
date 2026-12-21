<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import { findRanges } from './find-text.ts';
  let { view, jumped }: { view: HTMLElement | undefined; jumped: () => void } = $props();
  let field = $state<HTMLInputElement>();
  let visible = $state(false);
  let previous: HTMLElement | undefined;
  export function open() {
    if (!visible)
      previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    visible = true;
    requestAnimationFrame(() => field?.select());
  }
  function close() {
    query = '';
    visible = false;
    if (previous?.isConnected) previous.focus();
  }
  let query = $state('');
  let matches = $state.raw<Range[]>([]);
  let index = $state(0);
  let current: Highlight | undefined;
  let selected: Range | undefined;

  function clearSelection() {
    const selection = window.getSelection();
    if (selected && selection?.rangeCount && selection.getRangeAt(0) === selected)
      selection.removeAllRanges();
    selected = undefined;
  }

  function show(move = true) {
    const hit = matches[index];
    if (current) {
      current.clear();
      if (hit) current.add(hit);
    } else if (!hit) clearSelection();
    else if (move) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(hit);
      selected = hit;
    }
    if (hit && view && move) {
      view.scrollTop +=
        hit.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientHeight / 3;
      jumped();
    }
  }
  function step(d: number) {
    if (!matches.length) return;
    index = (index + d + matches.length) % matches.length;
    show();
  }
  $effect(() => {
    const root = view;
    const term = query;
    if (!root || !term.trim()) {
      matches = [];
      index = 0;
      return;
    }
    const registry = typeof Highlight !== 'undefined' && CSS.highlights;
    const all = registry ? new Highlight() : undefined;
    if (registry && all) {
      current = new Highlight();
      registry.set('chat-found', all);
      registry.set('chat-hit', current);
      root.setAttribute('data-finding', '');
    }
    let frame = 0;
    function refresh(first = false) {
      if (!root) return;
      matches = findRanges(root, term);
      index = first ? 0 : Math.max(0, Math.min(index, matches.length - 1));
      if (all) {
        all.clear();
        for (const match of matches) all.add(match);
      }
      show(first);
    }
    untrack(() => refresh(true));
    const observer = new MutationObserver(() => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          refresh();
        });
    });
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      // Invalidate the painted text as well as removing our ranges from WebKit.
      root.removeAttribute('data-finding');
      if (registry) {
        current?.clear();
        all?.clear();
        if (registry.get('chat-hit') === current) registry.delete('chat-hit');
        if (registry.get('chat-found') === all) registry.delete('chat-found');
        current = undefined;
      }
      clearSelection();
    };
  });

  function keyboard(e: KeyboardEvent) {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      document.querySelector('dialog[open],[aria-modal=true]')
    )
      return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      open();
    } else if (
      e.key === 'Escape' &&
      e.target instanceof HTMLElement &&
      field?.parentElement?.contains(e.target)
    ) {
      e.preventDefault();
      close();
    } else if (e.target === field && e.key === 'Enter') {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  }
</script>

<svelte:window onkeydown={keyboard} />
{#if visible}
  <div
    role="search"
    class="field ms-auto mt-2 flex w-full max-w-sm h-8 min-w-0 items-center gap-1 rounded-8 px-2 text-small text-content-muted focus-within:border-accent-line"
  >
    <Icon name="search" size={15} />
    <input
      type="text"
      role="searchbox"
      inputmode="search"
      aria-label="Find in chat"
      placeholder="Find in chat"
      bind:this={field}
      bind:value={query}
      class="min-w-0 flex-1 bg-transparent outline-none text-content-primary"
    />
    {#if query}
      <span
        class="text-caption whitespace-nowrap tabular-nums {matches.length
          ? 'text-accent-label'
          : ''}"
        role="status"
      >
        {matches.length ? index + 1 + ' / ' + matches.length : 'No matches'}
      </span>
      {#each [-1, 1] as d}
        {@const label = d < 0 ? 'Previous match' : 'Next match'}
        <button
          aria-label={label}
          title={label}
          disabled={!matches.length}
          class="flex size-6 shrink-0 items-center justify-center rounded-6 hover:bg-surface-card-hover disabled:opacity-40"
          onclick={() => step(d)}
        >
          <Icon name="chevron-down" class={d < 0 ? 'rotate-180' : ''} size={15} />
        </button>
      {/each}
    {/if}
    <button
      aria-label="Close search"
      title="Close search (Esc)"
      class="flex size-6 shrink-0 items-center justify-center rounded-6 hover:bg-surface-card-hover"
      onclick={close}
    >
      <Icon name="x" size={14} />
    </button>
  </div>
{/if}

<style>
  :global([data-finding] ::highlight(chat-found)) {
    background-color: color-mix(in srgb, var(--color-accent) 16%, transparent);
  }
  :global([data-finding] ::highlight(chat-hit)) {
    color: var(--color-content-primary);
    background-color: color-mix(in srgb, var(--color-accent) 32%, var(--color-surface-page));
    text-decoration: underline var(--color-accent-label) 2px;
  }
</style>
