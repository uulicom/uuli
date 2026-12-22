<script lang="ts">
  import { page } from '$app/state';
  import KeptPiece from '#lib/make/KeptPiece.svelte';
  import Page from '#lib/ui/Page.svelte';
</script>

<Page title="Saved draft" width="mid">
  {#key page.params.id}<KeptPiece id={page.params.id!} />{/key}
</Page>
