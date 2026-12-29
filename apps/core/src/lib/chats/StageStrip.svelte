<script lang="ts">
  import { page } from '$app/state';
  import { attemptStatus, handoffId, runActivityLink, type SidebarRun } from './sidebar-runs.ts';
  import Icon from '../ui/Icon.svelte';
  let { run, id }: { run: SidebarRun; id: string } = $props();
  const assignments = $derived(
    run.stages.flatMap((stage) =>
      stage.attempts
        .filter((attempt) => attempt.child === id)
        .map((attempt) => ({ stage, attempt }))
    )
  );
  const current = $derived(
    assignments.find(
      ({ attempt }) => page.url.hash === '#' + encodeURIComponent(handoffId(attempt.taskId))
    ) ?? assignments.at(-1)
  );
</script>

<nav aria-label="Worker navigation" class="@container min-w-0 pb-2 text-small">
  <div class="flex items-center gap-2.5">
    <a
      href={runActivityLink(run)}
      class="inline-flex items-center gap-1 shrink-0 text-accent-label font-medium hover:underline"
    >
      <Icon name="arrow-right" class="rotate-180" size={15} />Back to team chat
    </a>
    {#if current}
      <span
        class="truncate text-content-secondary border-s border-border-subtle ps-2.5"
        title={current.stage.name}
      >
        {current.stage.name}
      </span>
      <span class="hidden @lg:flex text-caption shrink-0 items-center gap-1.5 text-content-muted">
        {#if current.attempt.attempt > 1}Pass {current.attempt.attempt} ·
        {/if}
        {attemptStatus[current.attempt.status]}
      </span>
    {/if}
    <a
      class="ms-auto hidden @xl:inline text-content-secondary hover:underline shrink-0"
      href={'/chats/' + encodeURIComponent(run.parent)}
    >
      Parent chat
    </a>
  </div>
</nav>
