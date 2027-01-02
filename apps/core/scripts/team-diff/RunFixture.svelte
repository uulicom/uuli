<script lang="ts">
  import { setContext, untrack } from 'svelte';
  import { insertDiffComment } from '#lib/chats/diff-review.ts';
  import { teamViewKey } from '#lib/chats/team-feed.ts';
  import TeamRun from '#lib/chats/TeamRun.svelte';
  import type { Ticket } from '#lib/chats/workflow-activity.ts';

  // The real team panel beside a chat, open on Diff. It loads its own details.
  let { task: first = 'garden' }: { task?: string } = $props();
  let version = $state(1);
  let task = $state(untrack(() => first));
  const ticket = $derived<Ticket>({
    id: 'run',
    task,
    version,
    built: true,
    stage: 'Build',
    chain: ['Build'],
    idx: 0,
    managed: true,
    runstate: 'running',
    goal: 'Search notes',
    alert: false,
    private: false,
    title: 'Search notes',
    child: 'worker',
    parent: 'chat',
    cli: 'codex',
    status: 'completed',
    tokens: '0',
    started: '2027-01-01T10:00:00.000Z'
  });
  /** What the chat's own poll passes on, which can land before or after the details do. */
  export function update(next: { version?: number; task?: string }) {
    version = next.version ?? version;
    task = next.task ?? task;
  }
  setContext(insertDiffComment, () => {});
  setContext(teamViewKey, { view: 'Diff' });
  const now = Date.parse('2027-01-01T10:05:00.000Z');
  const pending = new Set<string>();
</script>

<div data-surface class="flex h-screen flex-col bg-surface-page text-small text-content-primary">
  <TeamRun
    {ticket}
    docked
    peers={[ticket]}
    {pending}
    activity=""
    busy={false}
    open={async () => {}}
    {now}
  />
</div>
