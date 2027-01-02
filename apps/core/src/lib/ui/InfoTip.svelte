<script lang="ts">
  import { Tooltip } from 'bits-ui';
  import Icon from './Icon.svelte';

  /**
   * Short background notes behind a small info icon. Resting the pointer on it, reaching it with
   * the keyboard or tapping it opens them. Escape, leaving or a press elsewhere closes them.
   * Plain text only, since nothing inside can take focus. Never for an error or a next step.
   */
  let { label, lines }: { label: string; lines: readonly string[] } = $props();
  let open = $state(false);
</script>

<Tooltip.Provider delayDuration={150}>
  <Tooltip.Root bind:open disableCloseOnTriggerClick>
    <!-- Touch never opens a tooltip by itself, so a tap opens it here. The ::before widens the
         area a finger can hit. -->
    <Tooltip.Trigger
      type="button"
      aria-label={label}
      onclick={() => (open = true)}
      class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover relative inline-grid size-6 shrink-0 place-items-center rounded-full before:absolute before:-inset-2 before:content-['']"
    >
      <Icon name="info" size={15} />
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content
        role="tooltip"
        side="bottom"
        sideOffset={6}
        collisionPadding={12}
        class="bg-surface-card text-content-secondary border-border-control text-small z-50 w-[20rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-12 border p-4 text-start font-normal shadow-xl"
        style="max-block-size: var(--bits-tooltip-content-available-height);"
      >
        <ul class="grid gap-2">
          {#each lines as line (line)}<li>{line}</li>{/each}
        </ul>
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>
</Tooltip.Provider>
