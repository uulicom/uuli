<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import MediaPreview from './MediaPreview.svelte';
  import CreationCard from './CreationCard.svelte';
  import { restoredVersion } from './creations.ts';
  import { displayParts } from '#lib/ui/markdown.ts';
  import { choicesFor, type Target } from './passages.ts';

  let {
    line,
    chat,
    trail,
    text,
    open,
    edited = false
  }: {
    line: string;
    chat?: string;
    trail?: unknown;
    text: string;
    open: (target: Target) => void;
    edited?: boolean;
  } = $props();
  const parts = $derived(edited ? [] : displayParts(text));
  let preview = $state<{ line: string; index: number; source: string }>();
  let body: HTMLElement;
  let handle: HTMLButtonElement;
  let active = $state<HTMLElement>();
  let offset = $state(0);
  let hover = $state(false);
  let label = $state('Paragraph');
  let keyboard = false;
  const selector = 'p,li,blockquote,pre,h3,h4,.markdown-table';
  function blocks() {
    return edited
      ? [body]
      : Array.from(body.querySelectorAll<HTMLElement>(selector)).filter(
          (el) => !el.matches('li > p:first-child')
        );
  }
  function point(el: HTMLElement) {
    active = el;
    label = edited
      ? 'Edited copy'
      : el.matches('li')
        ? 'List item'
        : el.matches('h3,h4')
          ? 'Heading'
          : el.matches('pre')
            ? 'Code'
            : el.matches('blockquote')
              ? 'Quotation'
              : el.matches('.markdown-table')
                ? 'Table'
                : 'Paragraph';
    offset = el.getBoundingClientRect().top - body.getBoundingClientRect().top;
  }
  function move(event: PointerEvent) {
    if (event.buttons || !(event.target instanceof Element) || handle.contains(event.target))
      return;
    const el = edited ? body : event.target.closest<HTMLElement>(selector);
    if (el && body.contains(el)) {
      keyboard = false;
      if (active !== el) point(el);
      hover = true;
    }
  }
  function key(event: KeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const all = blocks();
    if (!all.length) return;
    event.preventDefault();
    const at = active ? all.indexOf(active) : 0;
    const i =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? all.length - 1
          : at + (event.key === 'ArrowDown' ? 1 : -1);
    keyboard = true;
    point(all[(i + all.length) % all.length]);
    active?.scrollIntoView({ block: 'nearest' });
  }
  function show() {
    const el = active && body.contains(active) ? active : blocks()[0];
    if (!el) return;
    const choices = edited ? [{ text, label: 'Edited copy' }] : choicesFor(el);
    if (choices[0].text.trim())
      open({ line, rect: handle.getBoundingClientRect(), choices, trigger: handle });
  }
  onMount(() => {
    const wrapper = body.parentElement!;
    function leave() {
      hover = false;
    }
    wrapper.addEventListener('pointermove', move);
    wrapper.addEventListener('pointerleave', leave);
    return () => {
      wrapper.removeEventListener('pointermove', move);
      wrapper.removeEventListener('pointerleave', leave);
    };
  });
</script>

<div class="relative min-w-0">
  <div
    bind:this={body}
    data-answer-line={line}
    data-find-text
    class={[
      'text-reading copyable break-words',
      { markdown: !edited, 'whitespace-pre-wrap': edited }
    ]}
  >
    {#if edited}{text}{:else}
      {#each parts as { part, index }, position}
        {const page = $derived(
          'page' in part ? part.page : 'html' in part ? part.fragment : undefined
        )}
        {#if chat && !('html' in part)}
          {#key line + '-' + index}
            <CreationCard
              {chat}
              {line}
              {index}
              restored={restoredVersion(trail, index)}
              source={'page' in part ? part.page : part.drawing}
              file={'page' in part ? 'index.html' : 'draft.svg'}
            />
          {/key}
        {:else if 'drawing' in part}
          <div class="my-3 min-w-0">
            <MediaPreview
              setId=""
              itemId=""
              name="SVG drawing"
              media={{ type: 'image', revision: line + '-' + index }}
              drawing={part.drawing}
            />
            <details class="text-small text-content-secondary mt-1">
              <summary class="cursor-pointer py-1 hover:text-accent-label">SVG source</summary>
              <pre class="max-h-80 overflow-auto"><code>{part.drawing}</code></pre>
            </details>
          </div>
        {:else if page}
          {const showing = $derived(
            preview?.line === line && preview.index === position && preview.source === page
          )}
          <div class="my-3 min-w-0">
            <div class="mb-2 flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                aria-expanded={showing}
                onclick={() =>
                  (preview = showing ? undefined : { line, index: position, source: page })}
              >
                {showing ? 'Show code' : 'Preview HTML'}
              </Button>
              <span class="text-caption text-content-secondary">Offline in Uuli</span>
            </div>
            {#if showing}
              <MediaPreview
                setId=""
                itemId=""
                name="HTML preview"
                media={{ type: 'html', revision: line + '-' + index }}
                documentSource={page}
              />
            {:else}
              {@html 'page' in part ? part.code : part.html}
            {/if}
          </div>
        {:else if 'html' in part}{@html part.html}{/if}
      {/each}
    {/if}
  </div>
  <button
    bind:this={handle}
    type="button"
    aria-label={label + ' actions'}
    title={label + ' actions · ↑ ↓ to change block'}
    class={[
      'handle text-content-muted hover:text-accent-label hover:bg-accent-surface rounded-6 absolute flex items-center justify-center',
      { visible: hover }
    ]}
    style:inset-block-start={offset + 'px'}
    onfocus={() => {
      if (!hover && !keyboard) {
        const first = blocks()[0];
        if (first) point(first);
      }
    }}
    onkeydown={key}
    onclick={show}
  >
    <Icon name="grip" size={18} stroke={3} />
  </button>
</div>

<style>
  .handle {
    inset-inline-start: -24px;
    inline-size: 24px;
    block-size: 24px;
    opacity: 0;
  }
  .handle.visible,
  .handle:focus-visible,
  .handle:hover {
    opacity: 1;
  }
  @media (hover: none) {
    .handle {
      opacity: 1;
    }
  }
</style>
