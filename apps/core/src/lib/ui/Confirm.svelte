<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import Button from './Button.svelte';

  /**
   * The question before something that cannot be undone. The title says exactly what will
   * happen and to how many; one click on the danger button does it. Rendered in the top layer
   * via a native modal dialog so the sidebar or an open drawer never blocks it or steals focus.
   * Focus starts on Cancel, Escape cancels, and focus returns when it closes.
   */
  let {
    title,
    confirm,
    wide = false,
    contained = false,
    busy = false,
    disabled = false,
    danger = true,
    onconfirm,
    oncancel,
    children
  }: {
    /** The whole question: "Delete 7 chats? This cannot be undone." */
    title: string;
    /** The danger button's words: "Delete 7 chats". */
    confirm: string;
    wide?: boolean;
    /** Keep the header and actions fixed when a child owns the scroll area. */
    contained?: boolean;
    busy?: boolean;
    disabled?: boolean;
    danger?: boolean;
    onconfirm: () => void | Promise<void>;
    oncancel: () => void;
    /** What else the person should know before saying yes. */
    children?: Snippet;
  } = $props();

  const uid = $props.id();
  let dialog = $state<HTMLDialogElement | undefined>();
  let cancel = $state<HTMLElement | undefined>();
  let outside = false;

  onMount(() => {
    const node = dialog;
    if (!node) return;
    const before = document.activeElement as HTMLElement | null;
    if (!node.open) node.showModal();
    (cancel?.querySelector('button') ?? node)?.focus({ preventScroll: true });
    return () => {
      if (node.open) node.close();
      if (
        before instanceof HTMLElement &&
        before.isConnected &&
        (document.activeElement === document.body || document.activeElement === node)
      )
        before.focus({ preventScroll: true });
    };
  });

  function backdrop(e: PointerEvent) {
    if (!dialog || e.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    );
  }

  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) oncancel();
      return;
    }
    if (e.key !== 'Tab' || !dialog) return;
    // Keep keyboard focus inside the dialog, never out to the page behind it.
    const stops = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]):not([disabled])'
      )
    ];
    if (!stops.length) return;
    const first = stops[0];
    const last = stops[stops.length - 1];
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === dialog)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  }
</script>

<dialog
  bind:this={dialog}
  role="alertdialog"
  aria-modal="true"
  aria-labelledby="{uid}-title"
  aria-describedby={children ? `${uid}-body` : undefined}
  tabindex="-1"
  data-wide={wide || undefined}
  data-contained={contained || undefined}
  class="confirm-dialog bg-surface-card border-border-control text-content-primary shadow-3 rounded-16 border p-5 outline-none"
  oncancel={(e) => {
    e.preventDefault();
    if (!busy) oncancel();
  }}
  onpointerdown={(e) => {
    outside = e.button === 0 && backdrop(e);
  }}
  onpointerup={(e) => {
    if (outside && backdrop(e) && !busy) oncancel();
    outside = false;
  }}
  onkeydown={key}
>
  <h2 id="{uid}-title" class="text-heading font-semibold text-balance wrap-anywhere">{title}</h2>
  {#if children}
    <div
      id="{uid}-body"
      class="text-content-secondary text-body flex flex-col gap-2 {contained ? 'min-h-0' : ''}"
    >
      {@render children()}
    </div>
  {/if}
  <div class="mt-2 flex shrink-0 flex-wrap justify-end gap-2">
    <span bind:this={cancel} class="contents">
      <Button variant="secondary" onclick={oncancel}>Cancel</Button>
    </span>
    <Button
      variant={danger ? 'danger' : 'primary'}
      class={danger ? 'text-status-danger-label! bg-status-danger-surface!' : ''}
      {busy}
      {disabled}
      onclick={() => void onconfirm()}
    >
      {confirm}
    </Button>
  </div>
</dialog>

<style>
  .confirm-dialog {
    --confirm-width: 26rem;
    margin: auto;
    inline-size: min(var(--confirm-width), calc(100vw - 2rem));
    max-inline-size: calc(100vw - 2rem);
    max-block-size: calc(100dvh - 2rem);
    overflow-y: auto;
  }
  .confirm-dialog[data-wide] {
    --confirm-width: 32rem;
  }
  .confirm-dialog[data-contained] {
    overflow: hidden;
  }
  .confirm-dialog[open] {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    animation: confirm-enter var(--motion-fast) var(--ease-out-soft);
  }
  .confirm-dialog::backdrop {
    background: color-mix(in srgb, var(--color-surface-window) 70%, transparent);
    animation: confirm-shade var(--motion-fast) var(--ease-out-soft);
  }
  @keyframes confirm-enter {
    from {
      opacity: 0;
      transform: translateY(10px);
    }
  }
  @keyframes confirm-shade {
    from {
      opacity: 0;
    }
  }
</style>
