<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Popover } from 'bits-ui';
  import Icon from '#lib/ui/Icon.svelte';

  let { title, children }: { title: string; children: Snippet } = $props();
</script>

<Popover.Root>
  <Popover.Trigger
    type="button"
    aria-label={'About ' + title}
    class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover inline-grid size-6 shrink-0 place-items-center rounded-full"
  >
    <Icon name="info" size={15} />
  </Popover.Trigger>
  <Popover.Portal>
    <Popover.Content
      aria-label={title}
      side="bottom"
      sideOffset={6}
      collisionPadding={12}
      class="bg-surface-card text-content-secondary border-border-control text-small z-50 grid w-[20rem] max-w-[calc(100vw-1.5rem)] gap-2 overflow-y-auto rounded-16 border p-4 text-start font-normal shadow-xl"
      style="max-block-size: var(--bits-popover-content-available-height);"
    >
      <div class="text-content-primary flex items-center justify-between gap-2">
        <strong class="text-body">{title}</strong>
        <Popover.Close
          type="button"
          aria-label="Close"
          class="pressable hover:bg-surface-card-hover grid size-6 place-items-center rounded-full"
        >
          <Icon name="x" size={14} />
        </Popover.Close>
      </div>
      {@render children()}
    </Popover.Content>
  </Popover.Portal>
</Popover.Root>
