<script lang="ts">
  import { untrack } from 'svelte';
  import WorkflowDialog from '../chats/WorkflowDialog.svelte';
  import AgentFace from '../chats/AgentFace.svelte';
  import WorkerIdentity from '../chats/WorkerIdentity.svelte';
  import { chainStages } from '../chats/handoff-plan.ts';
  import { reviewedMode } from '../chats/workflow-ui.ts';
  import { stepNumber, pathProblem } from '../chats/workflow-paths.ts';
  import { modes } from '../chats/models.ts';
  import type { Reviewed } from '../server/workflows/chain-schema.ts';
  import type { ChatBatch } from './types.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';

  let {
    batch,
    developer,
    title,
    initial,
    initialBrief,
    start,
    close,
    apply
  }: {
    batch: ChatBatch;
    developer: boolean;
    title: string;
    initial: Reviewed[];
    initialBrief: string;
    start: number;
    close: () => void;
    apply: (steps: Reviewed[], brief: string) => void;
  } = $props();

  let steps = $state(untrack(() => $state.snapshot(initial)));
  let brief = $state(untrack(() => initialBrief));
  let current = $state(untrack(() => start));
  let saving = $state(false);
  let reuse = $state(false);
  let name = $state(untrack(() => title.slice(0, 100)));
  let error = $state('');
  const agents = $derived(
    batch.specialists?.filter(
      (a) => (!a.profile || a.spec) && (!batch.resultsOnly || a.role !== 'build')
    ) ?? []
  );
  const agentFor = (id: string) => agents.find((a) => a.id === id);
  const short = (id: string) => agentFor(id)?.label.split(' · ')[0] ?? 'Agent';
  const stages = $derived(chainStages(steps, short));
  const problem = $derived(
    !brief.trim() || brief.length > 16000
      ? 'Enter a brief of up to 16,000 characters.'
      : steps.some((s) => !s.goal.trim())
        ? 'Give every step a goal.'
        : steps.some((s) => s.path?.integrate && s.mode === 'plan')
          ? 'Choose an editing mode for integration.'
          : pathProblem(stages)
  );
  const reusable = $derived(
    !steps.some((s) => agentFor(s.agentId)?.profile || agentFor(s.agentId)?.specialty)
  );
  const selected = $derived(steps[current]);
  const field = 'field h-9 px-3 w-full min-w-0 text-content-primary font-normal';
  const caption = 'text-caption text-content-secondary';
  const label = 'grid gap-1.5 min-w-0 font-medium';
  function select(index: number) {
    current = index;
    error = '';
  }
  function changeAgent(step: Reviewed, id: string) {
    step.agentId = id;
    const a = agentFor(id);
    step.role = a?.role ?? 'custom';
    step.mode = batch.resultsOnly
      ? 'plan'
      : reviewedMode(
          [a?.preferred ?? (['build', 'verify'].includes(step.role) ? 'ask' : 'plan')],
          developer
        );
    if (step.role !== 'review' && step.path) delete step.path.revisions;
    if (!reusable) reuse = false;
  }
  function changeWork(step: Reviewed, kind: string) {
    const path = step.path!;
    path.forEach = kind === 'each' ? (path.forEach ?? { max: 12, concurrency: 3 }) : undefined;
    path.integrate = kind === 'combine' || undefined;
    if (kind !== 'once') {
      delete path.filesFrom;
      delete path.revisions;
      step.workspace = 'new_worktree';
    }
  }
  async function finish() {
    if (problem || saving) return;
    if (reuse && reusable) {
      if (!name.trim()) return;
      saving = true;
      try {
        await send('/api/agents', 'POST', {
          action: 'save',
          folder: batch.folder,
          name: name.trim(),
          slug: 'team-' + crypto.randomUUID().slice(0, 8),
          stages
        });
        toast('Saved to Workflows');
      } catch {
        error = 'Couldn’t save this workflow. Check its name and goals.';
        return;
      } finally {
        saving = false;
      }
    }
    apply($state.snapshot(steps), brief);
  }
</script>

<WorkflowDialog wide title="Edit plan" {close} locked={saving}>
  <div class="editor text-small">
    <div class="md:hidden min-w-0 px-4 py-2.5 bg-surface-page">
      <Dropdown
        class="w-full"
        label="Select step"
        value={current}
        onchange={select}
        options={[
          { value: -1, label: 'Task brief' },
          ...stages.map((s, i) => ({
            value: i,
            label: stepNumber(stages, i) + ' · ' + s.name + ' · ' + short(steps[i].agentId)
          }))
        ]}
      />
    </div>
    <nav aria-label="Plan steps" class="hidden md:block min-w-0 bg-surface-page">
      <div class="hidden md:grid gap-1 px-2 pt-1 pb-4">
        <h3 class="text-body font-semibold wrap-anywhere line-clamp-3" {title}>{title}</h3>
        <span class={caption}>
          {steps.length} steps · {batch.resultsOnly ? 'Read-only' : batch.provider}
        </span>
      </div>
      <button
        type="button"
        class="entry"
        aria-current={current === -1 ? 'step' : undefined}
        onclick={() => select(-1)}
      >
        <span class="grid place-items-center size-8 text-content-secondary">
          <Icon name="file" size={18} />
        </span>
        <span class="font-medium">Task brief</span>
      </button>
      <ol class="steps">
        {#each steps as s, i}
          {@const who = agentFor(s.agentId)}
          <li>
            <button
              type="button"
              class="entry"
              aria-current={current === i ? 'step' : undefined}
              onclick={() => select(i)}
            >
              <span class="relative shrink-0">
                {#if who?.spec && !who.icon}<WorkerIdentity spec={who.spec} iconOnly size={32} />
                {:else}<AgentFace
                    agent={{ id: s.agentId, name: short(s.agentId), icon: who?.icon ?? '' }}
                    size={32}
                  />{/if}
              </span>
              <span class="min-w-0 grid gap-0.5">
                <span class="truncate font-semibold" title={stages[i].name}>
                  <span class="text-accent-label me-1.5 tabular-nums">
                    {stepNumber(stages, i)}
                  </span>{stages[i].name}
                </span>
                <span class="truncate {caption}">
                  {short(s.agentId)}{s.path?.forEach
                    ? ' · Parallel'
                    : s.path?.integrate
                      ? ' · Combine'
                      : s.gate === 'pause'
                        ? ' · Pause for me'
                        : ''}
                </span>
              </span>
            </button>
          </li>
        {/each}
      </ol>
    </nav>
    {#key current}
      <fieldset disabled={saving} class="pane min-w-0 overflow-y-auto overscroll-contain">
        {#if current === -1}
          <label class={label}>
            Task brief
            <textarea
              aria-label="Task brief"
              class="field p-3 font-normal leading-relaxed w-full"
              rows="12"
              maxlength="16000"
              bind:value={brief}></textarea>
          </label>
          <p class={caption}>All agents receive this brief. It stays out of saved workflows.</p>
        {:else if selected?.path}
          {@const p = selected.path}
          {@const agent = agentFor(selected.agentId)}
          {@const number = stepNumber(stages, current)}
          <label class="flex items-center gap-3">
            <span
              class="text-accent-label font-semibold text-caption rounded-8 bg-accent-surface px-2.5 py-1.5 shrink-0"
            >
              Step {number}
            </span>
            <input
              aria-label="Step name"
              class="min-w-0 flex-1 font-display text-heading font-semibold rounded-8 px-1 py-1 hover:bg-surface-inset focus:bg-surface-inset"
              value={p.name ?? stages[current].name}
              maxlength="100"
              oninput={(e) => (p.name = e.currentTarget.value)}
              onblur={() => (p.name = p.name?.trim() || undefined)}
            />
            <Icon name="pencil" size={16} class="shrink-0 text-content-muted" />
          </label>
          {#if agent?.spec}<WorkerIdentity
              spec={{ ...agent.spec, mode: selected.mode }}
              size={20}
            />{:else if agent?.provider}<span class={caption}>{agent.provider}</span>{/if}
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div class={label}>
              Agent
              <Dropdown
                label="Agent"
                value={selected.agentId}
                onchange={(id) => changeAgent(selected, id)}
                options={agents.map((a) => ({ value: a.id, label: a.label }))}
              />
            </div>
            <div class={label}>
              Permission mode
              {#if batch.resultsOnly || !agent?.preferred}
                <span class="font-normal text-content-secondary py-1">
                  {batch.resultsOnly ? 'Read only' : 'Provider defaults'}
                </span>
              {:else}
                <Dropdown
                  label="Permission mode"
                  options={modes
                    .filter(
                      (m) =>
                        (developer && !agent.managedOnly) || m.value === 'ask' || m.value === 'plan'
                    )
                    .map((m) =>
                      m.value === agent.preferred && !agent.profile
                        ? { ...m, label: m.label + ' · Agent default' }
                        : m
                    )}
                  bind:value={steps[current].mode}
                />
              {/if}
            </div>
            <div class={label}>
              When finished
              <Dropdown
                label="When finished"
                bind:value={steps[current].gate}
                options={[
                  { value: 'pause', label: 'Pause for me' },
                  {
                    value: 'auto',
                    label: current === steps.length - 1 ? 'Finish automatically' : 'Auto-advance'
                  }
                ]}
              />
            </div>
          </div>
          <label class={label}>
            Instructions for {short(selected.agentId)}
            <textarea
              class="field p-3 leading-relaxed font-normal w-full"
              rows="3"
              maxlength="3000"
              bind:value={steps[current].goal}></textarea>
          </label>
          {#if current > 0}
            <fieldset class="min-w-0 border-t border-border-subtle pt-4">
              <legend class="float-start w-full font-medium mb-2">Wait for results from</legend>
              <div class="clear-both flex flex-wrap gap-2">
                {#each stages.slice(0, current) as prior, k}
                  <label class="input-chip">
                    <input
                      type="checkbox"
                      class="accent-(--color-accent) shrink-0"
                      checked={p.after.includes(k + 1)}
                      onchange={(e) => {
                        p.after = e.currentTarget.checked
                          ? [...p.after, k + 1].sort((a, b) => a - b)
                          : p.after.filter((n) => n !== k + 1);
                        if (p.filesFrom === k + 1) {
                          delete p.filesFrom;
                          selected.workspace = 'new_worktree';
                        }
                      }}
                    />
                    <span class="wrap-anywhere">{stepNumber(stages, k)} · {prior.name}</span>
                  </label>
                {/each}
              </div>
            </fieldset>
            <fieldset class="min-w-0">
              <legend class="font-medium mb-2">How to run</legend>
              <div class="flex gap-1 rounded-12 p-1 bg-surface-page border border-border-subtle">
                {#each [{ key: 'once', name: 'Run once' }, ...(current < steps.length - 1 ? [{ key: 'each', name: 'For each item' }] : []), ...(!batch.resultsOnly ? [{ key: 'combine', name: 'Combine files' }] : [])] as choice}
                  <button
                    type="button"
                    class="choice"
                    aria-pressed={(p.forEach ? 'each' : p.integrate ? 'combine' : 'once') ===
                      choice.key}
                    onclick={() => changeWork(selected, choice.key)}
                  >
                    {choice.name}
                  </button>
                {/each}
              </div>
            </fieldset>
            {#if p.forEach}
              <div class="grid gap-3">
                <div class="grid grid-cols-2 gap-3">
                  <label class={label}>
                    Maximum items<input
                      class={field}
                      type="number"
                      min="1"
                      max="16"
                      bind:value={steps[current].path!.forEach!.max}
                    />
                  </label>
                  <label class={label}>
                    At once<input
                      class={field}
                      type="number"
                      min="1"
                      max={p.forEach.max}
                      bind:value={steps[current].path!.forEach!.concurrency}
                    />
                  </label>
                </div>
                <p class={caption}>
                  One {short(selected.agentId)} per item in a separate {batch.resultsOnly
                    ? 'chat'
                    : 'worktree'}. Up to {p.forEach.concurrency} can run together, subject to your folder
                  and app limits.
                </p>
              </div>
            {:else if p.integrate}
              <p class={caption}>
                Combine eligible text edits in a fresh worktree with Undo. Resolve overlaps before
                review. Unsupported changes pause the run.
              </p>
            {/if}
          {/if}
          <div class="grid gap-3 sm:grid-cols-2 empty:hidden">
            {#if !batch.resultsOnly && current && !p.forEach && !p.integrate}
              <div class={label}>
                Working files
                <Dropdown
                  label="Working files"
                  value={String(p.filesFrom ?? 0)}
                  onchange={(v) => {
                    p.filesFrom = Number(v) || undefined;
                    selected.workspace = Number(v) ? 'shared_worktree' : 'new_worktree';
                  }}
                  options={[
                    { value: '0', label: 'New isolated worktree' },
                    ...p.after
                      .filter((n) => !stages[n - 1]?.forEach)
                      .map((n) => ({
                        value: String(n),
                        label: 'Files from ' + stages[n - 1]?.name
                      }))
                  ]}
                />
              </div>
            {/if}
            {#if !batch.resultsOnly && selected.role === 'review' && !p.forEach && !p.integrate}
              <label class={label}>
                Revision rounds<input
                  class={field}
                  type="number"
                  min="0"
                  max="5"
                  value={p.revisions ?? 0}
                  onchange={(e) => (p.revisions = e.currentTarget.valueAsNumber)}
                />
              </label>
              <p class="sm:col-span-2 {caption}">
                Return blockers to their builders, then combine and review again. Set 0 to pause on
                blockers.
              </p>
            {/if}
          </div>
          {#if agent?.instructions}
            <details class={caption}>
              <summary class="cursor-pointer text-accent-label">Agent instructions</summary>
              <p class="whitespace-pre-wrap mt-2 wrap-anywhere">{agent.instructions}</p>
            </details>
          {/if}
        {/if}
      </fieldset>
    {/key}
  </div>
  {#snippet footer()}
    <footer
      class="max-h-[42dvh] overflow-y-auto shrink-0 border-t border-border-subtle p-4 grid gap-3 text-small"
    >
      {#if reuse && reusable}
        <label class={label}>
          Workflow name<input class={field} maxlength="100" bind:value={name} />
        </label>
        <p class={caption}>
          Reuse the steps and agents. The task brief and permissions stay in this chat.
        </p>
      {/if}
      {#if problem || error}<p role="alert" class="text-status-danger-label">
          {problem || error}
        </p>{/if}
      <div class="flex flex-wrap gap-2 items-center">
        {#if reusable}<label
            class="inline-flex items-center gap-2 text-content-secondary cursor-pointer"
          >
            <input
              type="checkbox"
              class="size-4 accent-(--color-accent)"
              bind:checked={reuse}
              disabled={saving}
            />Save as workflow
          </label>{/if}
        <div class="ms-auto flex gap-2">
          <Button variant="quiet" disabled={saving} onclick={close}>Cancel</Button>
          <Button disabled={!!problem || (reuse && !name.trim())} busy={saving} onclick={finish}>
            {reuse ? 'Save and apply' : 'Apply changes'}
          </Button>
        </div>
      </div>
    </footer>
  {/snippet}
</WorkflowDialog>

<style>
  .editor {
    display: grid;
    grid-template-columns: 16.5rem minmax(0, 1fr);
    height: 100%;
    grid-template-rows: minmax(0, 1fr);
  }
  nav {
    padding: 1rem 0.75rem;
    overflow: auto;
    border-inline-end: 1px solid var(--color-border-subtle);
  }
  .steps {
    margin-block-start: 0.6rem;
    padding-block-start: 0.6rem;
    border-block-start: 1px solid var(--color-border-subtle);
    display: grid;
    gap: 0.25rem;
  }
  .entry {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    width: 100%;
    padding: 0.65rem 0.6rem;
    text-align: start;
    border-radius: 0.65rem;
    cursor: pointer;
  }
  .entry:hover,
  .choice:hover,
  .input-chip:hover {
    background: var(--color-surface-inset);
  }
  .entry[aria-current],
  .input-chip:has(:checked) {
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
  }
  .pane {
    padding: 1.25rem 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
    overflow-wrap: anywhere;
  }
  .pane > * {
    flex-shrink: 0;
  }
  .input-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    cursor: pointer;
    max-width: 100%;
    border: 1px solid var(--color-border-control);
    border-radius: 0.5rem;
    padding: 0.4rem 0.65rem;
    color: var(--color-content-secondary);
  }
  .input-chip:has(:checked) {
    border-color: var(--color-accent-line);
  }
  .choice {
    flex: 1;
    cursor: pointer;
    padding: 0.4rem 0.25rem;
    border-radius: 0.5rem;
    color: var(--color-content-secondary);
    font-weight: 500;
  }
  .choice[aria-pressed='true'] {
    color: var(--color-accent-label);
    background: var(--color-accent-surface);
    font-weight: 600;
    box-shadow: 0 1px 3px #0002;
  }
  @media (max-width: 47.99rem) {
    .editor {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }
    .pane {
      padding: 1rem;
    }
  }
</style>
