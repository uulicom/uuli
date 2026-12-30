<script lang="ts">
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';

  let {
    busy,
    profileLabel,
    choose
  }: {
    busy: boolean;
    profileLabel?: string;
    choose: (answer: 'once' | 'chat' | 'always' | 'no') => void;
  } = $props();
</script>

<p class="text-small text-content-secondary">
  Allow any public page in this chat or across chats with {profileLabel ?? 'this AI profile'}. Sites
  receive the full address, which could include private details.
</p>
<div class="action-footer">
  <Button size="sm" disabled={busy} onclick={() => choose('once')}>{scopeLabels.once}</Button>
  <Button variant="secondary" size="sm" disabled={busy} onclick={() => choose('chat')}>
    {scopeLabels.chat}
  </Button>
  <Button variant="secondary" size="sm" disabled={busy} onclick={() => choose('always')}>
    <Icon name="rocket" size={16} />
    {scopeLabels.always}
  </Button>
  <Button variant="quiet" size="sm" disabled={busy} onclick={() => choose('no')}>
    {scopeLabels.no}
  </Button>
</div>
