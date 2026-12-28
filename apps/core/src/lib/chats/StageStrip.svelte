<script lang="ts">
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { still } from '../ui/motion.ts';
  import {
    attemptLink,
    handoffId,
    attemptStatus,
    layers,
    type SidebarRun
  } from './sidebar-runs.ts';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import Icon from '../ui/Icon.svelte';
  import { took } from './progress.ts';
  import MissionControl from './MissionControl.svelte';
  let { run, id }: { run: SidebarRun; id: string } = $props();
  let menu = $state(-1);
  const runParent = $derived(run.parent);
  const runId = $derived(run.id);
  const stages = $derived(layers(run));
  const showStages = $derived(stages.length > 1 || (stages[0]?.attempts.length ?? 0) > 1);
  const showControl = $derived(
    ['needs_user', 'waiting_gate', 'waiting_alignment', 'interrupted', 'paused_quota'].includes(
      run.runstate
    )
  );

  function visit(event: MouseEvent, child?: string) {
    if (!child) return;
    menu = -1;
    const link = event.currentTarget as HTMLAnchorElement;
    if (
      child !== id ||
      !link.hash ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    if (link.hash !== page.url.hash) {
      void goto(link.href, { reset: false });
    } else {
      document.getElementById(decodeURIComponent(link.hash.slice(1)))?.scrollIntoView({
        block: 'start',
        behavior: still ? 'instant' : 'smooth'
      });
    }
  }

  function passName(role: string | undefined, name: string, pass: number) {
    if (role === 'review') return pass > 1 ? 'Verify rework' : 'Full review';
    if (role === 'build') return pass > 1 ? 'Rework' : 'Initial build';
    return name;
  }
</script>

{#if showStages || showControl}
  <div class="max-h-[38vh] overflow-auto border-b border-border-subtle bg-surface-card text-small">
    {#if showStages}
      <nav
        aria-label="Run stages"
        class="flex items-center gap-1 overflow-x-auto px-4 py-1.5 md:px-6"
      >
        {#each stages as stage, i}
          {@const selected = stage.children.includes(id)}
          {#snippet label()}
            {#if stage.spec}<WorkerIdentity spec={stage.spec} size={20} iconOnly />{/if}
            {i + 1}. {stage.agent}
            {#if stage.after?.length}<span class="text-caption text-content-secondary">
                {stage.after.length > 1 ? 'Join' : 'After'}
                {stage.after.join(' + ')}
              </span>{/if}
            <span aria-hidden="true" class={stage.tone}>{stage.mark}</span>
          {/snippet}
          {#if stage.attempts.length > 1}
            {@const passes = new Set(stage.attempts.map((a) => a.attempt)).size}
            {@const parallel = passes < stage.attempts.length}
            {@const count = passes > 1 ? passes : stage.attempts.length}
            {@const caption = count + (passes > 1 ? ' passes' : ' workers')}
            {@const active =
              stage.attempts.find(
                (a) =>
                  a.child === id && page.url.hash === '#' + encodeURIComponent(handoffId(a.taskId))
              ) ?? stage.attempts.findLast((a) => a.child === id)}
            <ToolbarMenu
              bind:open={
                () => menu === i,
                (value) => {
                  if (value) menu = i;
                  else if (menu === i) menu = -1;
                }
              }
              label={stage.title + ' · ' + caption}
              align="start"
              width="w-72"
              class={'shrink-0 rounded-8 gap-1.5 px-2 py-1 ' +
                (selected ? 'text-accent-label bg-accent-surface font-semibold' : '')}
            >
              {#snippet trigger()}
                {i + 1}. {parallel ? stage.name : stage.agent}
                <span class="text-content-muted font-normal">
                  · {count}
                </span>
                <span aria-hidden="true" class={stage.tone}>{stage.mark}</span><Icon
                  name="chevron-down"
                  size={13}
                />
              {/snippet}
              {#each stage.attempts as item (item.taskId)}
                {@const current = item === active}
                {@const duration =
                  item.started && item.finished ? took(item.finished - item.started) : ''}
                <a
                  href={attemptLink(item, stage.attempts)}
                  onclick={(event) => visit(event, item.child)}
                  aria-disabled={!item.child}
                  aria-current={current ? 'page' : undefined}
                  class="block rounded-8 px-3 py-2 {current
                    ? 'bg-accent-surface text-accent-label'
                    : item.child
                      ? 'hover:bg-surface-card-hover'
                      : 'text-content-muted'}"
                >
                  <span class="flex items-baseline gap-2">
                    <span class="font-medium">
                      Pass {item.attempt} · {passName(
                        stage.role,
                        stage.name,
                        item.attempt
                      )}{parallel ? ' · ' + item.agent : ''}
                    </span>
                    {#if current}<span class="ms-auto text-caption text-accent-label">
                        Current
                      </span>{/if}
                  </span>
                  <span class="text-caption text-content-secondary">
                    {[duration, attemptStatus[item.status]].filter(Boolean).join(' · ')}
                  </span>
                </a>
              {/each}
            </ToolbarMenu>
          {:else if stage.children.length}
            <a
              href={'/chats/' + encodeURIComponent(selected ? id : stage.children[0])}
              aria-current={selected ? 'step' : undefined}
              aria-label={i + 1 + '. ' + stage.title}
              title={stage.title}
              class="shrink-0 rounded-8 px-2 py-1 {selected
                ? 'font-semibold text-accent-label bg-accent-surface'
                : 'hover:bg-surface-card-hover'}"
            >
              {@render label()}
            </a>
          {:else}
            <span class="shrink-0 px-2 py-1 text-content-muted" title={stage.title}>
              {@render label()}<span class="sr-only">{stage.title}</span>
            </span>
          {/if}
        {/each}
      </nav>
    {/if}
    {#if showControl}
      <div class="px-4 md:px-6 {showStages ? 'pb-2' : 'py-2'}">
        <MissionControl parent={runParent} workerRun={runId} />
      </div>
    {/if}
  </div>
{/if}
