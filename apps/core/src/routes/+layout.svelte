<script lang="ts">
  import '@fontsource-variable/plus-jakarta-sans';
  import '../app.css';
  import { onMount } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { installTitleBar } from '#lib/shell/title-bar.ts';

  let { children } = $props();

  onMount(() => {
    if (platform.os === 'darwin') return installTitleBar();
  });
</script>

<div class="relative h-full">
  {@render children()}
</div>
