<script lang="ts">
  import type { ChatProfile } from './models.ts';
  let {
    limit,
    agent = false,
    guest = false
  }: { limit: NonNullable<ChatProfile['textLimit']>; agent?: boolean; guest?: boolean } = $props();
</script>

<p class="text-small text-content-secondary w-full px-2 py-1" role="status">
  {#if limit === 'private-mode'}Private mode is on.{:else if limit === 'profile-access'}Full text is
    off for this profile.{:else}Full text is off.{/if}
  {#if guest}Guests need full text to read their instructions. You can still ask the main agent.{:else if agent}Your
    AI can’t see agent instructions or earlier messages.{:else}Your AI can’t see earlier messages.{/if}
  <a
    class="text-accent-label whitespace-nowrap underline underline-offset-2"
    href={'/settings#' + limit}
  >
    Review access
  </a>
</p>
