<script lang="ts">
  import PullSummary from '../../../lib/chats/PullSummary.svelte';
  import type { PullStatus } from '../../../lib/chats/pull-status.ts';
  const sha = 'ab04cd12'.repeat(5);
  const job: PullStatus = {
    number: 42,
    repo: 'orchard/maps',
    branch: 'orchard',
    base: 'main',
    sha,
    merge: true,
    step: 'ci',
    state: 'waiting',
    until: Date.now() + 86400000
  };
  const samples: PullStatus[] = [
    job,
    { ...job, state: 'failed', merge: false, suspendedSha: sha },
    { ...job, state: 'changed', merge: false },
    { ...job, state: 'monitoring', merge: false, mergeSha: 'afa23ef0'.repeat(5) },
    { ...job, state: 'ciPassed', merge: false }
  ];
</script>

<main class="p-6 space-y-4 text-content-primary bg-surface-window">
  <h1 class="text-center font-semibold">Pull request watch examples</h1>
  {#each samples as sample (sample.state)}
    <div
      role="status"
      class="text-small text-content-secondary mx-auto flex flex-wrap items-center gap-2 max-w-[44rem] rounded-10 bg-surface-card px-3 py-2"
    >
      <PullSummary job={sample} />
    </div>
  {/each}
</main>
