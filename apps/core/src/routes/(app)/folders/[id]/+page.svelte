<script lang="ts">
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
  import FolderSettings from '#lib/chats/FolderSettings.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();
  let back = '/home';
  let dirty = $state(false);
  let pending = $state<string>();
  let busy = $state(false);
  afterNavigate(({ from }) => {
    if (from && !from.url.pathname.startsWith('/folders/'))
      back = from.url.pathname + from.url.search + from.url.hash;
  });
  beforeNavigate((nav) => {
    if (busy || dirty) {
      nav.cancel();
      if (!busy && nav.to && !nav.willUnload)
        pending = nav.to.url.pathname + nav.to.url.search + nav.to.url.hash;
    }
  });
  function leave(path: string) {
    dirty = false;
    pending = undefined;
    void goto(path);
  }
</script>

{#key data.folder.id}
  <FolderSettings {...data} bind:dirty bind:busy close={() => leave(back)} />
{/key}
{#if pending}
  <Confirm
    title="Discard unsaved folder changes?"
    confirm="Discard changes"
    onconfirm={() => leave(pending!)}
    oncancel={() => (pending = undefined)}
  >
    Your saved settings will stay as they are.
  </Confirm>
{/if}
