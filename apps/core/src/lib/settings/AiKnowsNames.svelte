<script lang="ts">
  import { api } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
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
  {#if platform.os !== 'linux'}On by default.{/if}
  Uuli can include people’s names in your reveal and in answers to connected AI apps. Turn this off to
  use roles or contact numbers for those labels. Shared passages and requests you send to your AI can
  still include names.
</SwitchCard>
