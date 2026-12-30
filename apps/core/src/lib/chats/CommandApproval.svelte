<script lang="ts">
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
  import { clock } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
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

<div
  class="border-border-subtle flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b px-3.5 py-3"
>
  <div class="flex min-w-0 flex-[1_1_21rem] items-center gap-3">
    <span
      class="bg-accent-surface text-accent-label rounded-10 grid size-9 shrink-0 place-items-center"
    >
      <Icon name="key" size={19} />
    </span>
    <div role="status" class="min-w-0">
      <h3 class="text-body font-semibold">Allow commands for this session?</h3>
      <p class="text-content-secondary mt-0.5">
        They can edit files in this {session.isolated ? 'worktree' : 'folder'} until
        <span class="whitespace-nowrap">
          {session.developerSession ? 'the session ends' : until}.
        </span>
      </p>
    </div>
  </div>
  <div class="ms-auto flex flex-wrap items-center justify-end gap-1.5">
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
</div>
