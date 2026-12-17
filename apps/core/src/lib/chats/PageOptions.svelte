<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';

  let {
    busy,
    choose
  }: {
    busy: boolean;
    choose: (answer: 'once' | 'chat' | 'always' | 'no') => void;
  } = $props();
</script>

<p class="text-small text-content-secondary">
  Allow any public page in this chat or across chats with this AI profile. Sites receive the full
  address, which could include private details.
</p>
<div class="action-footer">
  <Button size="sm" disabled={busy} onclick={() => choose('once')}>Read it</Button>
  <Button variant="secondary" size="sm" disabled={busy} onclick={() => choose('chat')}>
    Allow for this chat
  </Button>
  <Button variant="secondary" size="sm" disabled={busy} onclick={() => choose('always')}>
    <Icon name="rocket" size={16} /> Always allow
  </Button>
  <Button variant="quiet" size="sm" disabled={busy} onclick={() => choose('no')}>Not now</Button>
</div>
