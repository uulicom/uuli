<script lang="ts">
  import { goto } from '$app/navigation';
  import { onMount } from 'svelte';
  import { newestChatPath, loadChats } from '#lib/chats/store.svelte.ts';

  // /chats opens the newest chat, or Home when there are none.
  onMount(async () => {
    await loadChats();
    await goto(newestChatPath(), { replaceState: true });
  });
</script>
