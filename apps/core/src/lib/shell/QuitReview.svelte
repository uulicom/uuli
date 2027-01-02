<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Button from '#lib/ui/Button.svelte';

  type Review = { id: string; summary: string };
  type Action = 'shown' | 'keep' | 'cancel' | 'quit';
  type Bridge = {
    invoke: (name: string, args: { id: string; action: Action }) => Promise<boolean>;
  };
  let dialog: HTMLDialogElement;
  let pending = $state<Review>();
  let answering = $state<string>();
  const busy = $derived(!!pending && answering === pending.id);
  const uid = $props.id();

  async function answer(review: Review, action: Action) {
    const bridge = (window as Window & { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
    if (!bridge || pending?.id !== review.id || busy) return;
    answering = review.id;
    try {
      const accepted = await bridge.invoke('quit_review', { id: review.id, action });
      if (action === 'shown' && accepted) return;
    } catch {
      // A failed acknowledgement leaves the shell in charge of the fallback.
    } finally {
      if (answering === review.id) answering = undefined;
    }
    if (pending?.id === review.id) {
      dialog.close();
      pending = undefined;
    }
  }

  onMount(() => {
    async function show(event: Event) {
      const review = (event as CustomEvent<Review>).detail;
      if (!review || !/^[a-f0-9]{64}$/.test(review.id) || typeof review.summary !== 'string')
        return;
      pending = review;
      await tick();
      if (!dialog.open) dialog.showModal();
      await answer(review, 'shown');
    }
    window.addEventListener('uuli-quit', show);
    return () => window.removeEventListener('uuli-quit', show);
  });
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="{uid}-title"
  aria-describedby="{uid}-work"
  class="bg-surface-card text-content-primary border-border-subtle rounded-16 shadow-xl m-auto w-[min(30rem,94vw)] border p-5 backdrop:bg-surface-window/75"
  oncancel={(event) => {
    event.preventDefault();
    if (pending) void answer(pending, 'cancel');
  }}
>
  {#if pending}
    {const review = $derived(pending)}
    <h2 id="{uid}-title" class="font-display text-heading font-semibold">
      Quit Uuli and stop work?
    </h2>
    <p id="{uid}-work" class="text-body text-content-secondary mt-2">{review.summary}</p>
    <div class="mt-5 flex flex-wrap justify-end items-center gap-2">
      <Button variant="quiet" disabled={busy} onclick={() => answer(review, 'cancel')}>
        Cancel
      </Button>
      <Button variant="secondary" disabled={busy} onclick={() => answer(review, 'keep')}>
        Keep running in background
      </Button>
      <Button variant="danger" disabled={busy} onclick={() => answer(review, 'quit')}>
        Stop and quit
      </Button>
    </div>
  {/if}
</dialog>
