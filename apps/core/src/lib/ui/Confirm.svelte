<script lang="ts">
  import type { Snippet } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import Button from './Button.svelte';
  import { ms } from './motion.ts';

  /**
   * The question before something that cannot be undone. The title says exactly what will
   * happen and to how many; one click on the danger button does it. The keyboard stays inside
   * while it is open, starts on Cancel, and Escape cancels. Where the keyboard was comes back
   * when it closes.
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
  let dialog = $state<HTMLElement | undefined>();
  let cancel = $state<HTMLElement | undefined>();

  $effect(() => {
    const before = document.activeElement as HTMLElement | null;
    (cancel?.querySelector('button') ?? dialog)?.focus();
    return () => before?.focus?.();
  });

  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      oncancel();
      return;
    }
    if (e.key !== 'Tab' || !dialog) return;
    // The keyboard goes round inside the dialog, never out to the page behind it.
    const stops = [
      ...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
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

<div class="fixed inset-0 z-[60] flex items-center justify-center p-4">
  <button
    type="button"
    class="bg-surface-window/70 absolute inset-0 cursor-default"
    aria-label="Cancel"
    tabindex="-1"
    onclick={oncancel}
    transition:fade={{ duration: ms(120) }}
  ></button>
  <div
    bind:this={dialog}
    role="alertdialog"
    aria-modal="true"
    aria-labelledby="{uid}-title"
    aria-describedby={children ? `${uid}-body` : undefined}
    tabindex="-1"
    class="bg-surface-card border-border-control shadow-3 relative flex w-full {contained
      ? 'max-h-full'
      : ''} {wide
      ? 'max-w-[32rem]'
      : 'max-w-[26rem]'} flex-col gap-3 rounded-16 border p-5 outline-none"
    in:fly={{ y: 10, duration: ms(180) }}
    out:fade={{ duration: ms(100) }}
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
  </div>
</div>
