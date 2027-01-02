<script lang="ts">
  import { reviewURL, reviewNumber, kindOf, forgeName } from './forge.ts';
  import { pullLabels, pullProgress, type PullStatus } from './pull-status.ts';
  import { pullIcon, pullTone } from './pull-summary.ts';
  import Icon from '../ui/Icon.svelte';
  let { job }: { job: PullStatus } = $props();
</script>

<a
  href={reviewURL(job.repo, job.number)}
  target="_blank"
  rel="noreferrer"
  title={job.repo + ' · ' + job.sha.slice(0, 8)}
  class="{pullTone(job.state)} font-medium inline-flex gap-1 items-center hover:underline"
>
  <Icon name={pullIcon(job.state)} size={14} />{reviewNumber(job.repo, job.number)}<Icon
    name="external"
    size={13}
  />
</a>
<span>
  {pullLabels[job.state]
    .replace('GitHub', forgeName[kindOf(job.repo)])
    .replace('PR open', kindOf(job.repo) === 'gitlab' ? 'MR open' : 'PR open')}
</span>
<span class="text-caption text-content-muted">{pullProgress(job)} · {job.base}</span>
{#if job.failedCount && job.repairMessage}<span>{job.repairMessage}</span>{/if}
