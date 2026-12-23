<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { previewPrefix, projectMark, validProjectIcon } from './project-icon.ts';

  let { name, icon = '', size = 36 }: { name: string; icon?: string; size?: number } = $props();
  const mark = $derived(projectMark(name, icon));
  const source = $derived(
    icon.startsWith(previewPrefix)
      ? icon
      : icon && validProjectIcon(icon)
        ? '/api/agents/identity?projectAvatar=' + icon.slice(7)
        : ''
  );
  let broken = $state('');
</script>

<span
  aria-hidden="true"
  class="inline-grid shrink-0 place-items-center overflow-hidden select-none rounded-[25%] {mark.theme}"
  style:inline-size={size + 'px'}
  style:block-size={size + 'px'}
  style:font-size={Math.round(size * 0.61) + 'px'}
>
  {#if source && broken !== source}
    {#key source}<img
        class="size-full object-cover"
        src={source}
        alt=""
        onerror={() => (broken = source)}
      />{/key}
  {:else if mark.emoji}
    {mark.emoji}
  {:else}
    <Icon name={mark.symbol} size={Math.round(size * 0.61)} />
  {/if}
</span>
