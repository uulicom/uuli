<script lang="ts">
  import { api } from '#lib/api.ts';
  import SwitchCard from './SwitchCard.svelte';

  // The same `people.shareNames` the People page's switch saves; here too because that page shows
  // no switch without a Photos library.
  let checked = $state<boolean | null>(null);
  let failed = $state(false);

  $effect(() => {
    void api
      .shareNames()
      .then((on) => (checked = on))
      .catch(() => (failed = true));
  });
</script>

<SwitchCard label="Let my AI know their names" bind:checked {failed} save={api.setShareNames}>
  Off, an AI you connect hears each person as a role or a contact number. When you ask in a chat,
  the panel, Make or Get it ready, your AI gets the names your question needs.
</SwitchCard>
