<script lang="ts">
  import { onMount, tick, type Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  let {
    title,
    eyebrow,
    size = 'regular',
    locked = false,
    element = $bindable(),
    navigation,
    children,
    footer,
    onclose
  }: {
    title: string;
    eyebrow?: string;
    size?: 'md' | 'regular' | 'lg';
    locked?: boolean;
    element?: HTMLDialogElement;
    navigation?: Snippet;
    children: Snippet;
    footer?: Snippet;
    onclose: () => void;
  } = $props();

  const titleId = $props.id();
  let heading: HTMLHeadingElement;
  let body: HTMLDivElement;
  let leaving = $state(false);
  let outside = false;

  onMount(() => {
    const node = element!;
    const before = document.activeElement;
    node.showModal();
    heading.focus({ preventScroll: true });
    return () => {
      node.close();
      if (
        before instanceof HTMLElement &&
        before.isConnected &&
        document.activeElement === document.body
      )
        before.focus({ preventScroll: true });
    };
  });

  export function resetScroll() {
    body.scrollTop = 0;
  }

  // Successful actions can dismiss the sheet while their busy state is clearing.
  export async function close() {
    const node = element;
    if (!node?.open || leaving) return;
    leaving = true;
    await tick();
    await Promise.allSettled(node.getAnimations().map((animation) => animation.finished));
    if (node.open) node.close();
  }

  function dismiss() {
    if (!locked) void close();
  }

  function backdrop(e: PointerEvent) {
    if (!element || e.target !== element) return false;
    const rect = element.getBoundingClientRect();
    return e.clientX < rect.left || e.clientX > rect.right;
  }
</script>

<dialog
  bind:this={element}
  aria-labelledby={titleId}
  aria-busy={locked}
  data-size={size}
  class={[
    'border-s border-border-subtle shadow-3 bg-surface-page text-content-primary wrap-anywhere',
    { leaving: leaving }
  ]}
  {onclose}
  oncancel={(e) => {
    e.preventDefault();
    dismiss();
  }}
  onpointerdown={(e) => {
    outside = e.button === 0 && backdrop(e);
  }}
  onpointerup={(e) => {
    if (outside && backdrop(e)) dismiss();
    outside = false;
  }}
>
  <header class="flex-none border-b border-border-subtle px-4 sm:px-6">
    <div class="flex items-start justify-between gap-3 pt-5 pb-4">
      <div class="min-w-0">
        {#if eyebrow}<p class="mb-1 truncate text-small font-medium text-content-secondary">
            {eyebrow}
          </p>{/if}
        <h2
          bind:this={heading}
          id={titleId}
          tabindex="-1"
          class="line-clamp-2 font-display text-heading font-semibold outline-none"
          {title}
        >
          {title}
        </h2>
      </div>
      <button
        type="button"
        aria-label="Close"
        title="Close"
        disabled={locked}
        class="pressable -me-1 grid size-8 shrink-0 place-items-center rounded-8 text-content-secondary hover:bg-surface-card-hover hover:text-content-primary"
        onclick={dismiss}
      >
        <Icon name="x" size={19} />
      </button>
    </div>
    {@render navigation?.()}
  </header>
  <div bind:this={body} class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
    {@render children()}
  </div>
  {#if footer}<footer
      class="flex-none border-t border-border-subtle bg-surface-page px-4 py-3.5 sm:px-6"
    >
      {@render footer()}
    </footer>{/if}
</dialog>

<style>
  dialog {
    --edge: 100%;
    --width: 38rem;
    position: fixed;
    inset-block: 0;
    inset-inline: auto 0;
    block-size: 100dvh;
    max-block-size: 100dvh;
    inline-size: min(var(--width), 100vw);
    max-inline-size: 100vw;
    margin: 0;
    padding: 0;
    overflow: hidden;
  }
  @media (max-width: 44rem) {
    header {
      padding-block-start: 1rem;
    }
  }
  dialog:dir(rtl) {
    --edge: -100%;
  }
  dialog[data-size='md'] {
    --width: 34rem;
  }
  dialog[data-size='lg'] {
    --width: 42rem;
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
    animation: enter var(--motion-base) var(--ease-out-soft);
  }
  dialog::backdrop {
    background: color-mix(in srgb, var(--color-surface-window) 55%, transparent);
    backdrop-filter: blur(2px);
    animation: shade var(--motion-base) var(--ease-out-soft);
  }
  dialog.leaving {
    animation: exit var(--motion-base) var(--ease-out-soft) forwards;
  }
  dialog.leaving::backdrop {
    animation: fade var(--motion-base) var(--ease-out-soft) forwards;
  }
  footer:empty {
    display: none;
  }
  @keyframes enter {
    from {
      transform: translateX(var(--edge));
    }
  }
  @keyframes exit {
    to {
      transform: translateX(var(--edge));
    }
  }
  @keyframes shade {
    from {
      opacity: 0;
    }
  }
  @keyframes fade {
    to {
      opacity: 0;
    }
  }
</style>
