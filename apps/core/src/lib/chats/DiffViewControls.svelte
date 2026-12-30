<script lang="ts">
  import Icon from '../ui/Icon.svelte';
  import Segmented from '../ui/Segmented.svelte';
  import ToolbarMenu from './ToolbarMenu.svelte';
  let { mode = $bindable(), comment }: { mode: 'unified' | 'split'; comment: boolean } = $props();
</script>

{#if comment}
  <ToolbarMenu label="How to comment" class="size-7 rounded-8 text-content-secondary">
    {#snippet trigger()}<Icon name="chat" size={15} />{/snippet}
    <p class="p-2">
      Click or drag line numbers to comment. With the keyboard, tab to a line number and press
      Enter. Use Add to chat to put the comment in your draft.
    </p>
  </ToolbarMenu>
{/if}
<Segmented
  bind:value={mode}
  label="View"
  options={[
    { id: 'unified', label: 'Unified' },
    { id: 'split', label: 'Split' }
  ]}
/>
