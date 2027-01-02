<script lang="ts">
  import { tick } from 'svelte';
  import AgentFace from './AgentFace.svelte';
  import StandIn from '../permits/StandIn.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import { AI_NAME } from './progress.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { formatDuration } from '#lib/ui/format.ts';
  import { prettyModelLabel } from './models.ts';
  import { progressGroup, progressGroups, type TeamRow } from './team-feed.ts';
  import { pathLayers, pathOptions } from './workflow-paths.ts';
  let {
    rows,
    docked = false,
    folder,
    jump,
    selected = $bindable('')
  }: {
    rows: TeamRow[];
    docked?: boolean;
    folder?: string;
    jump: (id: string) => void;
    selected?: string;
  } = $props();
  const groups = $derived(
    docked ? progressGroups(rows) : rows[0]?.dependsOn ? pathLayers(rows) : rows.map((row) => [row])
  );
  let showCompleted = $state(false);
  const byId = $derived(new Map(rows.map((row) => [row.id, row])));
</script>

<div role="group" aria-label="Workflow paths" class={{ docked: docked }}>
  {#each groups as group (group[0].id)}
    {const branch = $derived(!docked && group.length > 1)}
    {const label = $derived(progressGroup(group[0]))}
    {const completed = $derived(docked && label === 'Completed')}
    {const visible = $derived(
      !completed || showCompleted || group.some((row) => row.id === selected)
    )}
    <div
      class={[
        'layer relative',
        { timed: docked || group[0].observedLevel !== undefined, branch: branch }
      ]}
    >
      {#if completed}
        <button
          type="button"
          class="flex w-full items-center gap-2 px-2 py-3 text-small font-semibold text-content-secondary hover:text-content-link"
          aria-expanded={visible}
          onclick={() => {
            if (visible && group.some((row) => row.id === selected)) selected = '';
            showCompleted = !visible;
          }}
        >
          <Icon name="check" size={15} />Completed {group.length}<Icon
            name="chevron-right"
            size={15}
            class={visible ? 'ms-auto rotate-90' : 'ms-auto'}
          />
        </button>
      {:else if docked}
        <h3
          class="px-2 pt-3 pb-1 text-small font-semibold {group[0].needs
            ? 'text-status-caution-label'
            : ''}"
        >
          {label} <span class="ms-1 font-normal text-content-muted">{group.length}</span>
        </h3>
      {:else if branch}
        <div
          class="flex items-center gap-1.5 py-1.5 ps-1 text-caption font-medium text-content-secondary"
        >
          <Icon name="branch" size={14} />{group.length} parallel steps
          <span class="ms-auto me-2">{group.filter((s) => s.done).length} complete</span>
        </div>
      {/if}
      {#each visible ? group : [] as row (row.id)}
        {const open = $derived(row.id === selected)}
        {const link = $derived(row.href)}
        {const inputs = $derived(
          (row.dependsOn ?? []).map((id) => byId.get(id)).filter((s) => s !== undefined)
        )}
        {const brief = $derived(row.stage.item?.brief || row.stage.goal)}
        <div
          class={[
            `node relative scroll-my-3 my-0.5 rounded-10 border ${
              row.needs
                ? 'border-status-caution/30 bg-status-caution-surface'
                : row.live && !docked
                  ? 'border-accent-line bg-accent-surface'
                  : open
                    ? 'border-border-subtle bg-surface-card'
                    : 'border-transparent'
            }`,
            { marked: row.needs || row.live || open }
          ]}
        >
          <div
            class="flex items-center gap-0.5 rounded-10 hover:bg-accent-surface focus-within:bg-accent-surface transition-colors motion-reduce:transition-none"
          >
            {#snippet identity()}
              {const model = $derived(row.modelSpec)}
              {const hint = $derived(
                model
                  ? AI_NAME[model.provider] +
                      ' · ' +
                      (model.model ? prettyModelLabel(model.model) : 'Default model')
                  : ''
              )}
              <span
                class={[
                  'shrink-0 flex rounded-full bg-surface-window provider',
                  { relative: !docked || !row.spec }
                ]}
              >
                {#if row.spec}<WorkerIdentity
                    spec={row.spec}
                    size={31}
                    iconOnly
                    compact={docked}
                  />{:else}<AgentFace agent={row.agent} size={31} />{/if}
                {#if docked && row.spec && hint}<span class="model-tip">{hint}</span>{/if}
                {#if row.done && !(docked && row.spec)}<span
                    class="absolute -end-0.5 -bottom-0.5 rounded-full bg-status-success ring-2 ring-surface-window p-0.5 text-surface-page"
                  >
                    <Icon name="check" size={10} stroke={3} />
                  </span>
                {:else if !docked && (row.needs || row.live)}<span
                    class="absolute -end-0.5 bottom-0 size-2.5 rounded-full ring-2 ring-surface-window {row.needs
                      ? 'bg-status-caution'
                      : 'bg-accent'}"
                  ></span>{/if}
              </span>
              {#if docked}
                <span class="min-w-0 flex-1 grid gap-1">
                  <span class="flex items-center gap-1 text-small min-w-0">
                    <strong class="truncate">
                      {row.name}{row.count > 1 ? ' +' + (row.count - 1) : ''}
                    </strong>
                    {#if row.responsibility && row.responsibility !== 'Agent'}
                      <span class="truncate text-caption text-content-secondary">
                        · {row.responsibility}
                      </span>
                    {/if}
                    {#if model && !row.spec}
                      <span class="provider inline-flex shrink-0">
                        <WorkerIdentity spec={model} size={22} iconOnly compact />
                        <span class="model-tip">{hint}</span>
                      </span>
                    {/if}
                  </span>
                  <span class="text-small wrap-anywhere">{row.title}</span>
                  {#if row.needs || label === 'Stopped' || row.stage.standIn}
                    <span class={'text-caption ' + row.tone}>
                      {row.stage.standIn ? 'Temporary · ' : ''}{row.status}
                    </span>
                  {/if}
                </span>
              {:else}
                <span class="min-w-0 flex-1">
                  <span class="block text-small font-semibold wrap-anywhere">
                    <span class="text-content-secondary font-medium tabular-nums">
                      {row.number}.
                    </span>
                    {row.title}
                  </span>
                  <span
                    class="flex flex-wrap items-baseline gap-x-1 mt-0.5 text-caption text-content-secondary"
                  >
                    <span class="truncate">
                      {row.spec ? AI_NAME[row.spec.provider] : row.agent.name}{row.count > 1
                        ? ' +' + (row.count - 1)
                        : ''}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span class={row.done ? '' : row.tone}>{row.status}</span>
                    {#if inputs.length > 1}<span aria-hidden="true">·</span><span
                        class="inline-flex items-center gap-1"
                      >
                        <Icon name="layers" size={12} />{inputs.length} inputs
                      </span>{/if}
                  </span>
                </span>
              {/if}
            {/snippet}
            {#if link}
              <a
                class="pressable group flex min-w-0 flex-1 items-center gap-2 rounded-10 px-2 py-2 text-start hover:text-content-link focus-visible:text-content-link"
                data-member-chat
                href={link}
                aria-label={'Open chat · ' +
                  row.number +
                  ' ' +
                  row.title +
                  ' · ' +
                  row.name +
                  (docked && row.modelSpec
                    ? ' · ' +
                      AI_NAME[row.modelSpec.provider] +
                      ' · ' +
                      (row.modelSpec.model || 'Default model')
                    : '')}
                title={docked ? undefined : 'Open chat · ' + row.name + ' (' + row.number + ')'}
              >
                {@render identity()}
                <Icon
                  name="chat"
                  size={15}
                  class="shrink-0 text-content-muted group-hover:text-content-link"
                />
              </a>
            {/if}
            <button
              type="button"
              data-step={row.id}
              aria-label={link ? 'Step details · ' + row.number + ' ' + row.title : undefined}
              title={open ? 'Hide step details' : 'Show step details'}
              aria-expanded={open}
              class="pressable group flex items-center gap-2 rounded-8 text-start hover:text-content-link focus-visible:text-content-link {link
                ? 'shrink-0 justify-center me-1 size-8 relative before:absolute before:start-0 before:h-4 before:border-s before:border-border-control'
                : 'min-w-0 flex-1 px-2 py-2'}"
              onclick={async (event) => {
                const node = event.currentTarget.closest('.node');
                selected = open ? '' : row.id;
                if (!selected) return;
                await tick();
                node?.scrollIntoView({ block: 'nearest' });
              }}
            >
              {#if !link}{@render identity()}{/if}
              <Icon
                name="chevron-right"
                size={15}
                class={'shrink-0 text-content-secondary group-hover:text-content-link group-focus-visible:text-content-link ' +
                  (open ? 'rotate-90' : '')}
              />
            </button>
          </div>
          {#if open}
            <div class="px-3 pb-3 pt-1 text-small text-content-secondary wrap-anywhere grid gap-2">
              {#if docked}
                <span class="text-caption">Step {row.number} · {row.status}</span>
                <span class="flex flex-wrap gap-x-2 text-caption text-content-muted tabular-nums">
                  {#if row.usage}
                    <span class="inline-flex items-center gap-1">
                      <Icon name="clock" size={13} />{formatDuration(row.usage.ms)}
                    </span>
                    <span title={row.usage.title} class="inline-flex flex-wrap items-center gap-1">
                      <Icon name="usage" size={13} />{row.usage.label}
                      {#if row.usage.context}<span>{row.usage.context}</span>{/if}
                    </span>
                  {/if}
                  {#if row.step && row.step.attempt > 1}<span>Pass {row.step.attempt}</span>{/if}
                  {#if inputs.length}<span>
                      After {inputs.map((item) => item.number).join(', ')}
                    </span>{/if}
                </span>
              {/if}
              {#if row.stage.standIn}<StandIn agent={row.stage.standIn} {folder} compact />{/if}
              {#if inputs.length}
                <div>
                  <p class="text-caption font-medium">
                    {row.stage.integrate
                      ? 'Combines files from'
                      : row.observedLevel !== undefined
                        ? 'Uses inputs from'
                        : 'After'}
                  </p>
                  {#each inputs as input}
                    {#if input.href}
                      <a
                        data-member-chat
                        href={input.href}
                        class="block text-caption text-content-link hover:underline"
                      >
                        {input.number}. {input.title}
                      </a>
                    {:else}
                      <p class="text-caption">{input.number}. {input.title}</p>
                    {/if}
                  {/each}
                </div>
              {/if}
              {#if pathOptions(row.stage)}<p class="text-caption">{pathOptions(row.stage)}</p>{/if}
              {#if docked && row.step?.summary}
                <p class="copyable whitespace-pre-wrap max-h-40 overflow-auto text-content-primary">
                  {row.step.summary}
                </p>
              {/if}
              {#if brief}<p class="copyable whitespace-pre-wrap max-h-40 overflow-auto">
                  {brief}
                </p>{/if}
              <div
                class="flex flex-wrap items-center gap-x-4 gap-y-1 text-content-link font-medium"
              >
                {#if row.step && (row.step.status !== 'queued' || row.step.summary)}
                  <button
                    type="button"
                    class="hover:underline"
                    onclick={() => jump('task-' + row.step!.taskId)}
                  >
                    Show in team chat
                  </button>
                {/if}
              </div>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/each}
</div>

<style>
  .model-tip {
    display: none;
    position: absolute;
    z-index: 5;
    inset-block-end: calc(100% - 0.25rem);
    inset-inline-start: 50%;
    transform: translateX(-50%);
    inline-size: max-content;
    max-inline-size: 95%;
    overflow-wrap: anywhere;
    pointer-events: none;
    padding: 0.375rem 0.625rem;
    border-radius: 0.5rem;
    color: var(--color-content-primary);
    background: var(--color-surface-inset);
    border: 1px solid var(--color-border-control);
    font-size: var(--text-caption);
  }
  .provider:hover .model-tip,
  :is(a, button):focus-visible .model-tip {
    display: block;
  }
  .docked .layer + .layer {
    border-block-start: 1px solid var(--color-border-subtle);
    padding-block: 0.125rem;
  }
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
  .branch .node.marked::before {
    inline-size: 0.625rem;
  }
  .branch:not(:last-child)::after {
    inset-block-start: 100%;
    block-size: 1.25rem;
  }
</style>
