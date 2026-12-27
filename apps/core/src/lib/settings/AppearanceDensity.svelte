<script lang="ts">
  import Segmented from '../ui/Segmented.svelte';
  import { density, chooseDensity, type Density } from './density.svelte.ts';
  const choices: { id: Density; label: string }[] = [
    { id: 'comfortable', label: 'Comfortable' },
    { id: 'compact', label: 'Compact' }
  ];
</script>

<section class="flex flex-wrap items-center justify-between gap-3 p-4">
  <div class="min-w-0 flex-1 basis-56">
    <h2 class="text-body font-semibold">Density</h2>
    <p class="text-small text-content-secondary mt-1">
      Compact fits more chats, messages and changes on screen.
    </p>
  </div>
  <Segmented label="Density" options={choices} bind:value={() => density.value, chooseDensity} />
</section>
