<script lang="ts">
  import { api, get } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import SwitchCard from './SwitchCard.svelte';

  let checked = $state<boolean | null>(null);
  let failed = $state(false);

  $effect(() => {
    void get<{ on: boolean }>('/api/slipping')
      .then((j) => (checked = j.on))
      .catch(() => (failed = true));
  });
</script>

<SwitchCard
  label="Mark promises that are slipping"
  initial
  bind:checked
  {failed}
  save={api.setSlipping}
>
  {#if platform.os === 'win32'}
    A day before a promise is due, you can choose New date or Ask me tomorrow. Once it’s late, Home
    and Uuli’s tray menu mark it as Slipping. Turn this off to show only the date.
  {:else}
    A promise you made shows Slipping on Home and in the menu bar once it is late, and New date and
    Ask me tomorrow from a day before. Off, it shows its date only.
  {/if}
</SwitchCard>
