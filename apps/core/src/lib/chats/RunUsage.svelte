<script lang="ts">
  import {
    formatCompactTokens as compact,
    exactTokens,
    formatDuration,
    formatShare
  } from '#lib/ui/format.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import WorkflowChecks from './WorkflowChecks.svelte';
  import { workerFace, type Details, type Ticket } from './workflow-activity.ts';
  import type { TeamLibrary } from './team.ts';
  import { runTotals, teamUsage } from './token-mix.ts';

  let {
    details,
    ticket,
    library,
    now
  }: { details: Details; ticket: Ticket; library?: TeamLibrary; now: number } = $props();
  const roster = $derived([...(library?.agents ?? []), ...(library?.removed ?? [])]);
  const total = $derived(runTotals(details.steps));
  const counts = $derived(teamUsage(details.steps, now, ticket.runstate === 'running'));
  const elapsed = $derived(
    (ticket.finished ? Date.parse(ticket.finished) : now) - Date.parse(ticket.started)
  );
  const passes = $derived(details.steps.filter((step) => step.task).length);
  const repeated = $derived(details.steps.some((step) => step.attempt > 1));
</script>

{#snippet tokens(n: number)}
  <span title={exactTokens(n)}>{compact(n)}</span>
{/snippet}

<div class="grid min-w-0 gap-5 tabular-nums text-small">
  <section
    aria-label="Usage summary"
    class="rounded-12 border border-border-subtle bg-surface-card p-4"
  >
    <dl class="flex flex-wrap gap-x-4 gap-y-3">
      {#each ['Total tokens', 'Active time', 'Passes'] as label, i}
        <div class="grow">
          <dt class="text-caption text-content-secondary">{label}</dt>
          <dd class="font-display text-title font-bold my-1">
            {i === 0 ? counts.compact : i === 1 ? formatDuration(counts.ms) : passes}
          </dd>
          <dd class="text-caption text-content-secondary">
            {#if i === 0}{counts.title}
            {:else if i === 1}
              {#if Math.abs(elapsed - counts.ms) >= 1000}{formatDuration(elapsed)} elapsed{:else}Across
                all steps{/if}
            {:else if total.hit !== null}
              <span
                class="rounded-full px-2 py-0.5 {total.hit >= 50
                  ? 'text-status-success-label bg-status-success-surface'
                  : 'bg-surface-inset'}"
                title="Share of input tokens read from cache"
              >
                {total.hit}% cached
              </span>
            {/if}
          </dd>
        </div>
      {/each}
    </dl>
    {#if total.tokens}
      {#if counts.tokens !== total.tokens}
        <p class="mt-3 text-content-secondary">Breakdown includes recorded tokens only.</p>
      {/if}
      <div class="my-4 flex h-2 overflow-hidden rounded-full bg-surface-inset" aria-hidden="true">
        {#each total.parts as part}<span
            class={part.tone}
            style:inline-size={(100 * part.count) / total.tokens + '%'}
          ></span>{/each}
      </div>
      <dl class="grid gap-x-6 gap-y-2 mix text-caption">
        {#each total.parts as part}
          <div class="flex gap-1.5 items-center">
            <dt class="flex items-center gap-1.5 text-content-secondary">
              <span class="size-2 rounded-full {part.tone}"></span>{part.label}
            </dt>
            <dd class="ms-auto font-semibold">{@render tokens(part.count)}</dd>
            <dd class="min-w-9 text-end text-content-secondary">
              {formatShare(part.count, total.tokens)}
            </dd>
          </div>
        {/each}
      </dl>
    {:else}
      <p class="mt-3 text-content-secondary">No recorded token breakdown yet.</p>
    {/if}
    {#if repeated && total.tokens}
      <div
        class="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-t border-border-subtle pt-3 text-caption"
      >
        {#each [total.initial, total.rework] as group, i}
          <p class="grow">
            <strong>{i ? 'Recorded rework' : 'Recorded initial usage'}</strong>
            {@render tokens(group.tokens)} ({formatShare(group.tokens, total.tokens)}) · {formatDuration(
              group.ms
            )}
          </p>
        {/each}
      </div>
    {/if}
  </section>
  {#if details.steps.length}
    <section aria-label="Pass history" class="grid gap-2.5">
      <h3 class="font-display text-heading font-semibold">Steps</h3>
      {#each details.steps as step (step.task ?? 'orchestrator')}
        {const face = $derived(
          workerFace(roster, step.agent, step.specialist ?? (step.task ? 'Agent' : 'Orchestrator'))
        )}
        {const stage = $derived(details.stages.find((s) => s.id === step.stage)?.name)}
        {const stats = $derived(runTotals([step]))}
        {const usage = $derived(teamUsage([step], now))}
        {const resolutions = $derived(
          (step.findings ?? []).flatMap((f) =>
            f.resolution ? [{ id: f.id, summary: f.summary, ...f.resolution }] : []
          )
        )}
        {const fixed = $derived(resolutions.filter((f) => f.status === 'fixed').length)}
        <article class="rounded-10 border border-border-subtle p-3.5">
          <div class="flex flex-wrap items-center gap-2">
            <AgentFace
              agent={{ ...face, icon: face.icon || face.id.replace(/^builtin-/, 'portrait:') }}
              size={24}
            />
            <h4 class="min-w-0 text-body font-semibold">{face.name}</h4>
            {#if stage && stage !== face.name}<span class="text-content-secondary text-caption">
                {stage}
              </span>{/if}
            {#if step.task}<span class="rounded-6 bg-surface-inset px-2 py-0.5 text-caption">
                {step.attempt > 1 ? 'Pass ' + step.attempt : 'Initial pass'}
              </span>{/if}
            {#if step.status !== 'queued'}
              <div class="ms-auto flex flex-wrap items-baseline gap-2">
                <strong class="text-body" title={usage.title}>{usage.label}</strong>
                {#if usage.context}<span>{usage.context}</span>{/if}
                <span class="text-caption text-content-secondary">{formatDuration(usage.ms)}</span>
              </div>
            {/if}
          </div>
          <div
            class="mt-3 mb-2 h-1.5 rounded-full bg-surface-inset overflow-hidden"
            title={formatShare(step.tokens, total.tokens) + ' of run tokens'}
          >
            <div
              class="h-full rounded-full bg-accent-label"
              style:inline-size={(100 * step.tokens) / Math.max(total.tokens, 1) + '%'}
            ></div>
          </div>
          <div class="flex flex-wrap gap-x-2 text-caption text-content-secondary">
            {#each stats.parts.filter((p) => p.count) as part, i}
              <span>
                {#if i}<span aria-hidden="true" class="me-1.5">·</span>{/if}{@render tokens(
                  part.count
                )}
                {part.label.toLowerCase()}
              </span>
            {/each}
          </div>
          {#if step.checks?.length || resolutions.length}
            <div class="mt-3 grid gap-1 border-t border-border-subtle pt-2">
              {#if step.checks?.length}<WorkflowChecks
                  checks={step.checks}
                  agent={face.name}
                />{/if}
              {#if resolutions.length}
                <details class="group text-caption">
                  <summary
                    class="flex cursor-pointer list-none items-center gap-1 rounded-6 py-1 text-content-secondary hover:text-accent-label"
                  >
                    <Icon name="chevron-right" size={13} class="shrink-0 group-open:rotate-90" />
                    <span>
                      {resolutions.length}
                      {resolutions.length === 1 ? 'finding' : 'findings'} reviewed · {fixed} fixed, {resolutions.length -
                        fixed} deferred
                    </span>
                  </summary>
                  <ul class="mt-1 divide-y divide-border-subtle">
                    {#each resolutions as f}
                      <li class="flex items-start gap-2 py-2">
                        <span
                          class="rounded-full px-2 py-0.5 {f.status === 'fixed'
                            ? 'bg-status-success-surface text-status-success-label'
                            : 'bg-status-caution-surface text-status-caution-label'}"
                        >
                          {f.status === 'fixed' ? 'Fixed' : 'Deferred'}
                        </span>
                        <div class="min-w-0 copyable">
                          <p class="text-small">{f.note || f.summary}</p>
                          <code class="text-content-secondary" title={f.id}>
                            {f.id.replace(/^builtin-[^/]+\//, '')}
                          </code>
                        </div>
                      </li>
                    {/each}
                  </ul>
                </details>
              {/if}
            </div>
          {/if}
        </article>
      {/each}
    </section>
  {/if}
</div>

<style>
  .mix {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  }
  summary::-webkit-details-marker {
    display: none;
  }
</style>
