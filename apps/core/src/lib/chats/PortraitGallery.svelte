<script lang="ts">
  import AgentFace from './AgentFace.svelte';
  import { gallery, portraitName } from './portraits.ts';
  let { current, choose }: { current: string; choose: (icon: string) => void } = $props();
</script>

<div class="rounded-12 border border-border-subtle bg-surface-inset p-3 grid gap-2">
  <p class="text-small font-medium">Choose a portrait</p>
  <div class="grid grid-cols-[repeat(auto-fit,minmax(42px,1fr))] gap-2">
    {#each gallery as icon, index}
      <button
        type="button"
        class="pressable aspect-square min-w-0 grid place-items-center rounded-full border-2 hover:border-accent-line focus-visible:outline-2 focus-visible:outline-accent-line {icon ===
        current
          ? 'border-accent-line bg-accent-surface'
          : 'border-transparent'}"
        aria-label={portraitName(index)}
        title={portraitName(index)}
        aria-pressed={icon === current}
        onclick={() => choose(icon)}
      >
        <span class="w-full grid place-items-center overflow-hidden rounded-full">
          <AgentFace agent={{ id: icon, icon, name: portraitName(index) }} size={38} />
        </span>
      </button>
    {/each}
  </div>
</div>
