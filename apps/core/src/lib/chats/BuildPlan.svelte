<script lang="ts">
  import type { BuildSlice } from '@uuli/contract';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { BuildPlan } from './workflow-activity.ts';
  import { sliceText } from './build-plan.ts';

  let {
    plan,
    portal,
    slices = $bindable(),
    content = $bindable(),
    issue
  }: {
    plan: BuildPlan;
    portal?: HTMLDialogElement;
    slices: (BuildSlice & { included: boolean })[];
    content: string;
    issue: string;
  } = $props();
  const active = $derived(slices.filter((s) => s.included));
  const multiple = $derived(slices.some((s) => (s.wave ?? 1) > 1));
  const queued = $derived(
    active.length - Math.min(active.filter((s) => (s.wave ?? 1) === 1).length, plan.limit)
  );
  const merged = $derived([content, ...active.map(sliceText)].filter(Boolean).join('\n\n'));
  const lines = (s: string) =>
    s
      .split(/\r?\n/)
      .map((v) => v.trim())
      .filter(Boolean);
  let created = $state<string[]>([]);
  function add() {
    const id = crypto.randomUUID();
    created.push(id);
    slices.push({ id, title: '', brief: '', included: true, wave: 1 });
  }
</script>

{#if !slices.length}
  <div>
    <Button
      variant="secondary"
      onclick={() => {
        add();
        add();
      }}
    >
      Split into parallel builds
    </Button>
  </div>
{:else}
  <section class="rounded-14 bg-surface-card border border-border-subtle min-w-0">
    <h3 class="p-3 font-semibold flex justify-between gap-2">
      Parallel build plan <span class="text-content-secondary text-small">
        {active.length} selected
      </span>
    </h3>
    {#each slices as slice, i (slice.id)}
      <div class="border-t border-border-subtle grid gap-2 p-3 min-w-0">
        <div class="flex items-center gap-2 min-w-0">
          <input
            type="checkbox"
            class="accent-accent size-4 shrink-0"
            aria-label={'Include slice ' + (i + 1)}
            bind:checked={slice.included}
          />
          <input
            aria-label={'Slice ' + (i + 1) + ' title'}
            disabled={!slice.included}
            placeholder="Slice title"
            maxlength="120"
            class="field min-w-0 flex-1 px-2 h-8 font-medium"
            bind:value={slice.title}
          />
          {#if multiple}<span class="rounded-8 bg-surface-inset text-caption px-2 py-1">
              Wave {slice.wave ?? 1}
            </span>{/if}
        </div>
        <div class="flex items-center gap-2 justify-between min-w-0">
          <Dropdown
            label={'Builder for slice ' + (i + 1)}
            {portal}
            disabled={!slice.included}
            options={plan.options}
            value={slice.agentId ?? plan.options[0].value}
            onchange={(id) => (slice.agentId = id)}
            size="sm"
          />
          <Button
            variant="danger"
            size="sm"
            onclick={() => slices.splice(i, 1)}
            aria-label={'Remove slice ' + (i + 1)}
          >
            Remove
          </Button>
        </div>
        {#if slice.scopePaths?.length}<p class="text-caption text-content-secondary wrap-anywhere">
            {slice.scopePaths.join(' · ')}
          </p>{/if}
        <details open={created.includes(slice.id)}>
          <summary class="text-small text-content-link cursor-pointer">
            Brief and acceptance criteria
          </summary>
          <fieldset class="grid min-w-0 gap-3 pt-3 text-small" disabled={!slice.included}>
            <label class="grid gap-1">
              Brief
              <textarea class="field p-2 min-w-0" maxlength="4000" rows="4" bind:value={slice.brief}
              ></textarea>
            </label>
            <label class="grid gap-1">
              Scope paths, one per line
              <textarea
                class="field p-2 min-w-0"
                rows="2"
                value={slice.scopePaths?.join('\n') ?? ''}
                onchange={(e) => (slice.scopePaths = lines(e.currentTarget.value))}></textarea>
            </label>
            <label class="grid gap-1">
              Acceptance criteria, one per line
              <textarea
                class="field p-2 min-w-0"
                rows="3"
                value={slice.acceptanceCriteria?.join('\n') ?? ''}
                onchange={(e) => (slice.acceptanceCriteria = lines(e.currentTarget.value))}
              ></textarea>
            </label>
            <label class="flex items-center gap-2">
              Wave
              <input
                type="number"
                min="1"
                max="16"
                step="1"
                class="field h-8 px-2 w-20"
                value={slice.wave ?? 1}
                onchange={(e) => (slice.wave = e.currentTarget.valueAsNumber || 1)}
              />
            </label>
          </fieldset>
        </details>
      </div>
    {/each}
    <div class="flex flex-wrap gap-2 p-3 border-t border-border-subtle">
      <Button size="sm" variant="secondary" disabled={slices.length >= 16} onclick={add}>
        Add slice
      </Button>
      <Button
        size="sm"
        variant="quiet"
        disabled={merged.length > 40000}
        onclick={() => {
          content = merged;
          slices = [];
        }}
      >
        Combine into single build
      </Button>
    </div>
    {#if merged.length > 40000}<p class="text-small px-3 pb-3">
        Shorten the plan to combine it into one spec.
      </p>{/if}
  </section>
  {#if issue}
    <p role="alert" class="text-small text-status-caution-label">{issue}</p>
  {:else}
    <p class="text-small text-content-secondary">
      Each builder gets its own worktree and review.
      {#if queued}Runs up to {plan.limit} at a time, {queued} queued at launch.{/if}
      {#if multiple}Later waves start from the project base after earlier branches finish. Merge
        shared changes before signing off.{/if}
    </p>
  {/if}
{/if}
