<script lang="ts">
  import { Dialog } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  let {
    title,
    close,
    locked = false,
    children,
    footer
  }: {
    title: string;
    close: () => void;
    locked?: boolean;
    children: Snippet;
    footer?: Snippet;
  } = $props();
</script>

<Dialog.Root
  open={true}
  onOpenChange={(open) => {
    if (!open && !locked) close();
  }}
>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-surface-window/75 backdrop-blur-sm" />
    <Dialog.Content
      escapeKeydownBehavior={locked ? 'ignore' : 'close'}
      interactOutsideBehavior={locked ? 'ignore' : 'close'}
      class="fixed inset-0 z-[60] m-auto flex h-fit flex-col max-h-[90dvh] w-[calc(100%-2rem)] max-w-[37rem] overflow-hidden rounded-16 border border-border-subtle bg-surface-card text-body text-content-primary shadow-xl"
    >
      <div
        class="flex shrink-0 items-center justify-between border-b border-border-subtle bg-surface-card px-6 py-4"
      >
        <Dialog.Title class="font-display text-heading font-semibold">{title}</Dialog.Title>
        <Dialog.Close
          disabled={locked}
          aria-label="Close"
          class="rounded-8 p-1 text-content-secondary hover:bg-surface-inset"
        >
          <Icon name="x" />
        </Dialog.Close>
      </div>
      <div class="min-h-0 overflow-y-auto overscroll-contain">
        {@render children()}
      </div>
      {@render footer?.()}
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
