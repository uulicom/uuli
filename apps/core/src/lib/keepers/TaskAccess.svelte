<script lang="ts">
  import NoAI from '#lib/chats/NoAI.svelte';
  import { watch } from '#lib/shell/watch.svelte.ts';
</script>

<p class="text-small text-content-secondary" role="status">
  {#if watch.view?.chatSetup}
    <NoAI />
  {:else if watch.view?.taskLimit}
    AI plans and drafts need full text{watch.view.taskLimit === 'profile-access'
      ? ' for this profile'
      : ''}.
    <a
      class="text-accent-label underline underline-offset-2"
      href={'/settings#' + watch.view.taskLimit}
    >
      Review access
    </a>
  {/if}
</p>
