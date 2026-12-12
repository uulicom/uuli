<script lang="ts">
  import MirrorCard from '#lib/mirror/MirrorCard.svelte';
  import Page from '#lib/ui/Page.svelte';

  /**
   * The Mirror: five things your world says about you, and Look again for new angles. It sits under
   * Memory in the sidebar.
   */
</script>

<Page
  title="The Mirror"
  lede="What your world says about you, from what Uuli knows. Look again for new angles."
>
  <div class="max-w-[50rem]"><MirrorCard /></div>
</Page>
