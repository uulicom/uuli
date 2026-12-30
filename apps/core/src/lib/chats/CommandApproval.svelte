<script lang="ts">
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
  import { clock } from '@uuli/contract';
  import ActionCard from './ActionCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import type { WorkSession } from './work.svelte.ts';
  let {
    session,
    post,
    busy
  }: {
    session: WorkSession;
    post: (body: Record<string, unknown>) => Promise<boolean>;
    busy: boolean;
  } = $props();
  const until = $derived(clock(new Date(session.ends)));
</script>

<ActionCard
  {busy}
  approval
  icon="key"
  label="Work session"
  title="Allow commands for this session?"
>
  <p class="text-small text-content-secondary">
    They can edit files in this {session.isolated ? 'worktree' : 'folder'} until {session.developerSession
      ? 'the session ends'
      : until}.
  </p>
  <div class="action-footer">
    <Button
      size="sm"
      class="bg-accent-label hover:bg-accent-label h-8 px-3 hover:brightness-110"
      disabled={busy}
      onclick={() =>
        void post({ session: session.id, requestId: session.requestId, commandsFine: true })}
    >
      {scopeLabels.continue}
    </Button>
    <Button
      variant="quiet"
      size="sm"
      disabled={busy}
      onclick={() =>
        void post({ session: session.id, requestId: session.requestId, skipCommands: true })}
    >
      {scopeLabels.no}
    </Button>
  </div>
</ActionCard>
