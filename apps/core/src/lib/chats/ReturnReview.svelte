<script lang="ts">
  import { activeBlocker } from './review-findings.ts';
  import Button from '#lib/ui/Button.svelte';
  import type { Details } from './workflow-activity.ts';
  let { id, details }: { id: string; details: Details } = $props();
  const stage = (key: string) => details.stages.find((s) => s.id === key);
  const complete = $derived(
    details.steps.filter((s) => s.task && s.child && s.status === 'completed')
  );
  const reviews = $derived(
    complete.filter((s) => !s.returned && s.findings?.some((f) => activeBlocker(f)))
  );
  let choices = $state<Record<string, string[]>>({});
  let busy = $state(false);
  let problem = $state(false);
  async function returnFindings(reviewerId: string, builderIds: string[]) {
    busy = true;
    problem = false;
    try {
      const result = await fetch('/api/agents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'send_back',
          id,
          version: details.version,
          reviewerId,
          builderIds
        })
      });
      if (!result.ok) throw Error();
    } catch {
      problem = true;
      busy = false;
    }
  }
</script>

{#each reviews as review (review.task)}
  {@const key = review.task!}
  {@const builders = complete.filter(
    (s) => s !== review && s.canRework && stage(s.stage)?.role !== 'review'
  )}
  {#if builders.length}
    <section
      class="grid gap-2 mt-4 rounded-12 border border-accent-line bg-surface-card text-small p-3"
    >
      <h3 class="font-semibold">Blockers from {stage(review.stage)?.name}</h3>
      {#each review.findings ?? [] as f}
        {#if activeBlocker(f)}<p>{f.summary}</p>{/if}
      {/each}
      {#each builders as builder (builder.task)}
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            checked={builders.length === 1 || choices[key]?.includes(builder.task!)}
            disabled={busy || builders.length === 1}
            onchange={(e) =>
              (choices[key] = e.currentTarget.checked
                ? [...(choices[key] ?? []), builder.task!]
                : (choices[key] ?? []).filter((x) => x !== builder.task))}
          />
          {stage(builder.stage)?.name} · {builder.specialist ?? builder.agent}
        </label>
      {/each}
      <Button
        size="sm"
        disabled={busy || (builders.length > 1 && !choices[key]?.length)}
        onclick={() =>
          returnFindings(key, builders.length === 1 ? [builders[0].task!] : choices[key])}
      >
        Send back for changes
      </Button>
      {#if problem}<p role="alert">
          Couldn’t send changes. Check the latest team status and access.
        </p>{/if}
    </section>
  {/if}
{/each}
