<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { chats, loadChats } from '#lib/chats/store.svelte.ts';

  // /chats opens the newest chat, or Home when there are none.
  onMount(async () => {
    await loadChats();
    await goto(chats.list[0] ? `/chats/${chats.list[0].id}` : '/home', { replaceState: true });
  });
</script>
