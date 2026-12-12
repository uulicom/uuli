<script lang="ts">
  import type { DeepChoice } from '@uuli/contract';
  import { deepNeeds, switchText } from '#lib/switches.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  let {
    field,
    checked = $bindable(false),
    disabled = false,
    onchange
  }: {
    field: keyof DeepChoice;
    checked?: boolean;
    disabled?: boolean;
    onchange?: (on: boolean) => void;
  } = $props();
  const text = $derived(switchText(field, platform.words));
  const needs = $derived(deepNeeds(field));
  const works = $derived(!needs || platform.can(needs));
</script>

<label
  class="border-border-subtle flex min-h-10 items-center justify-between gap-2 border-b"
  title={works || !needs ? text.reads : platform.why(needs)}
>
  <span class="flex min-w-0 flex-col">
    <span class="text-small font-medium">{text.label}</span>
    {#if needs}<Unavailable feature={needs} />{/if}
  </span>
  <Toggle bind:checked label={text.label} disabled={disabled || !works} {onchange} />
</label>
