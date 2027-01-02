<script lang="ts">
  import { page } from '$app/state';
  import Icon from '../ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import {
    attemptLink,
    handoffId,
    runProgress,
    workerSteps,
    type SidebarRun
  } from './sidebar-runs.ts';
  import { statusLabel } from './workflow-activity.ts';
  import { pathLayers, stepNumber } from './workflow-paths.ts';

  let {
    run,
    id,
    drawer = false,
    close
  }: { run: SidebarRun; id: string; drawer?: boolean; close?: () => void } = $props();
  const progress = $derived(runProgress(run));
  const attempts = $derived(run.stages.flatMap((s) => s.attempts));
  const selected = $derived.by(() => {
    const matches = attempts.filter((a) => a.child === id);
    return (
      matches.find((a) => page.url.hash === '#' + encodeURIComponent(handoffId(a.taskId))) ??
      matches.at(-1)
    )?.taskId;
  });
  const steps = $derived(workerSteps(run));
  const groups = $derived(steps[0]?.dependsOn ? pathLayers(steps) : steps.map((s) => [s]));
  const finished = $derived(['completed', 'failed', 'cancelled'].includes(run.runstate));
  let list: HTMLElement;
  // Reveal the selected pass on navigation without resetting the scroll on live updates.
  $effect(() => {
    if (!selected) return;
    const frame = requestAnimationFrame(() =>
      list?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
    );
    return () => cancelAnimationFrame(frame);
  });
</script>

<div class="flex flex-wrap justify-between items-baseline gap-2 pb-3">
  {#if !drawer}<h2 class="font-display text-heading font-semibold">Plan</h2>{/if}
  <span class="text-caption text-content-secondary tabular-nums">
    {progress.done} of {progress.total} complete
  </span>
  <div class="flex w-full gap-0.5" aria-hidden="true">
    {#each run.stages as stage}
      {const latest = $derived(
        stage.attempts.filter((a) => a.attempt === stage.attempts.at(-1)?.attempt)
      )}
      <span
        class="flex-1 h-1 rounded-full {latest.length &&
        latest.every((a) => a.status === 'completed')
          ? 'bg-status-success'
          : latest.some((a) =>
                ['waiting_user', 'interrupted', 'waiting_alignment'].includes(a.status)
              )
            ? 'bg-status-caution'
            : latest.some((a) => ['running', 'aligning'].includes(a.status))
              ? 'bg-accent'
              : 'bg-border-control'}"
      ></span>
    {/each}
  </div>
</div>
<nav
  aria-label="Agent chats"
  bind:this={list}
  class={['min-h-0 pb-4', { 'overflow-y-auto': !drawer }]}
>
  {#each groups as group (group[0].id)}
    <div
      class={[
        'layer relative',
        { timed: group[0].observedLevel !== undefined, branch: group.length > 1 }
      ]}
    >
      {#if group.length > 1}
        <p
          class="flex items-center gap-1.5 py-1.5 ps-1 text-caption text-content-secondary font-medium"
        >
          <Icon name="branch" size={14} />{group.length} parallel steps
        </p>
      {/if}
      {#each group as { stage, i }}
        {const number = $derived(stepNumber(steps, i))}
        {#each stage.attempts.length ? stage.attempts : [undefined] as attempt (attempt?.taskId ?? 'upcoming')}
          {const href = $derived(attempt && attemptLink(attempt, attempts))}
          {const current = $derived(!!attempt && attempt.taskId === selected)}
          {const spec = $derived(attempt ? attempt.spec : stage.spec)}
          {const name = $derived(attempt?.agent || stage.agent || stage.name)}
          {const state = $derived(
            i === run.idx && attempt === stage.attempts.at(-1) && run.runstate === 'waiting_gate'
              ? 'waiting_gate'
              : attempt?.status
          )}
          {const status = $derived(state ? statusLabel(state) : finished ? 'Skipped' : 'Upcoming')}
          {const needs = $derived(
            state &&
              ['waiting_user', 'waiting_alignment', 'interrupted', 'waiting_gate'].includes(state)
          )}
          {const live = $derived(state === 'running' || state === 'aligning')}
          {const multiple = $derived(stage.attempts.some((a) => a.attempt > 1))}
          {#snippet identity()}
            <span class="relative shrink-0 flex rounded-full bg-surface-window">
              {#if spec}
                <WorkerIdentity {spec} size={31} iconOnly />
              {:else}
                <AgentFace
                  agent={{
                    id: attempt?.taskId ?? number,
                    name,
                    icon: stage.agent === name ? (stage.icon ?? '') : ''
                  }}
                  size={31}
                />
              {/if}
              {#if state === 'completed'}
                <span
                  class="absolute -end-0.5 -bottom-0.5 rounded-full bg-status-success ring-2 ring-surface-window p-0.5 text-surface-page"
                >
                  <Icon name="check" size={10} stroke={3} />
                </span>
              {:else if needs || live}
                <span
                  class="absolute -end-0.5 bottom-0 size-2.5 rounded-full ring-2 ring-surface-window {needs
                    ? 'bg-status-caution'
                    : 'bg-accent'}"
                ></span>
              {/if}
            </span>
            <span class="min-w-0 flex-1 wrap-anywhere">
              <span
                class="block text-small font-semibold {attempt
                  ? 'text-content-primary'
                  : 'text-content-secondary'}"
              >
                <span class="text-content-secondary font-medium tabular-nums">{number}.</span>
                {stage.name}
              </span>
              <span class="block mt-0.5 text-caption text-content-secondary">
                {name}{#if multiple && attempt}
                  · Pass {attempt.attempt}{/if} ·
                <span
                  class={needs
                    ? 'text-status-caution-label'
                    : live
                      ? 'text-accent-label'
                      : state === 'failed'
                        ? 'text-status-danger-label'
                        : ''}
                >
                  {status}
                </span>
              </span>
            </span>
          {/snippet}
          {#if href}
            <a
              {href}
              aria-current={current ? 'page' : undefined}
              onclick={close}
              class="node pressable group relative flex items-center gap-2 px-2 py-2 my-0.5 rounded-10 border scroll-my-2 hover:bg-surface-card-hover {current
                ? 'bg-accent-surface border-accent-line'
                : 'border-transparent'}"
            >
              {@render identity()}
              <Icon
                name="chat"
                size={15}
                class={current
                  ? 'text-accent-label'
                  : 'text-content-muted group-hover:text-content-link'}
              />
            </a>
          {:else}
            <div
              class="node relative flex items-center gap-2 px-2 py-2 my-0.5 rounded-10 border border-transparent"
            >
              {@render identity()}
            </div>
          {/if}
        {/each}
      {/each}
    </div>
  {/each}
</nav>

<style>
  .layer:not(.timed, :last-child)::after {
    position: absolute;
    content: '';
    inset-inline-start: 1.5rem;
    inset-block-start: calc(100% - 0.5rem);
    block-size: 1.25rem;
    border-inline-start: 1px solid var(--color-border-control);
    pointer-events: none;
  }
  .layer:has(+ .branch)::after {
    block-size: 1.625rem;
  }
  .branch {
    padding-inline-start: 1.25rem;
    margin-block: 0.625rem;
  }
  .branch::before {
    position: absolute;
    content: '';
    inset-inline-start: 0.625rem;
    inset-block: 0.9rem 0;
    inline-size: 0.875rem;
    border: 1px solid var(--color-border-control);
    border-inline-end: 0;
    border-start-start-radius: 0.5rem;
    border-end-start-radius: 0.5rem;
    pointer-events: none;
  }
  .branch .node::before {
    position: absolute;
    content: '';
    inset-inline-start: calc(-0.625rem - 1px);
    inline-size: 1.125rem;
    inset-block-start: 1.625rem;
    border-block-start: 1px solid var(--color-border-control);
  }
  .branch .node[aria-current]::before {
    inline-size: 0.625rem;
  }
  .branch:not(:last-child)::after {
    inset-block-start: 100%;
    block-size: 1.25rem;
  }
</style>
