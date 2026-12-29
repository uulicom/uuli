<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import {
    attemptLink,
    attemptStatus,
    handoffId,
    runActivityLink,
    type SidebarRun
  } from './sidebar-runs.ts';
  import { stepNumber } from './workflow-paths.ts';
  import Dropdown from '../ui/Dropdown.svelte';
  import Icon from '../ui/Icon.svelte';
  let { run, id }: { run: SidebarRun; id: string } = $props();
  const steps = $derived(
    run.stages.map((s, i) => ({
      id: String(i + 1),
      dependsOn: s.after?.map(String)
    }))
  );
  const attempts = $derived(run.stages.flatMap((s) => s.attempts));
  const chats = $derived(
    run.stages.flatMap((stage, i) =>
      stage.attempts
        .filter((a) => a.child)
        .map((a) => ({
          value: attemptLink(a, attempts)!,
          attempt: a,
          label:
            stepNumber(steps, i) +
            ' · ' +
            a.agent +
            ' · ' +
            stage.name +
            (a.attempt > 1 ? ' · Pass ' + a.attempt : '')
        }))
    )
  );
  const assignments = $derived(chats.filter((chat) => chat.attempt.child === id));
  const current = $derived(
    assignments.find(
      ({ attempt }) => page.url.hash === '#' + encodeURIComponent(handoffId(attempt.taskId))
    ) ?? assignments.at(-1)
  );
</script>

<nav aria-label="Worker navigation" class="@container min-w-0 pb-3 text-small">
  <div class="flex min-w-0 items-center gap-2 @lg:gap-3">
    <a
      href={runActivityLink(run)}
      class="pressable inline-flex h-8 items-center gap-1.5 px-2.5 rounded-8 bg-accent-surface shrink-0 text-accent-label font-semibold hover:underline"
    >
      <Icon name="arrow-right" class="rotate-180" size={15} />Back to team chat
    </a>
    {#if current}
      {#if chats.length > 1}
        <Dropdown
          label="Switch agent chat"
          size="sm"
          options={chats}
          value={current.value}
          onchange={(href) => void goto(href)}
          class="max-w-md flex-1"
        />
      {:else}
        <span title={current.label} class="truncate text-content-secondary">{current.label}</span>
      {/if}
      <span class="hidden @xl:inline text-caption shrink-0 text-content-secondary">
        {attemptStatus[current.attempt.status]}
      </span>
    {/if}
    <a
      class="ms-auto hidden @lg:inline-flex items-center gap-1.5 text-content-secondary hover:text-content-link hover:underline shrink-0"
      href={'/chats/' + encodeURIComponent(run.parent)}
    >
      <Icon name="chat" size={14} />Parent chat
    </a>
  </div>
</nav>
