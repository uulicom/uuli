<script lang="ts">
  import { longDayWords, messageTime } from '@uuli/contract';
  import Icon from '#lib/ui/Icon.svelte';
  import { land } from '#lib/ui/motion.ts';
  import { runActivityLink, runBadge, type SidebarRun } from './sidebar-runs.ts';

  let {
    run,
    watchTeam
  }: { run: SidebarRun; watchTeam?: (event: MouseEvent, run: string) => void } = $props();
  const badge = $derived(runBadge(run));
  const started = $derived(new Date(run.started));
</script>

<article
  aria-label={'Workflow · ' + run.title}
  class="min-w-0 max-w-full self-start @sm:max-w-[85%]"
  in:land={{ duration: 200 }}
>
  <a
    href={runActivityLink(run)}
    onclick={(event) => watchTeam?.(event, run.id)}
    class="bg-surface-card border-border-subtle hover:bg-surface-card-hover flex min-w-0 items-start gap-3 rounded-16 rounded-es-4 border px-4 py-3"
  >
    <span
      class="bg-accent-surface text-accent-label grid size-8 shrink-0 place-items-center rounded-full"
    >
      <Icon name="activity" size={18} />
    </span>
    <div class="flex min-w-0 flex-col gap-1">
      <div class="text-caption text-content-muted flex flex-wrap items-center gap-x-2">
        <span class="font-medium {badge.tone}">{badge.label}</span>
        <time
          class="whitespace-nowrap tabular-nums"
          datetime={started.toISOString()}
          title={longDayWords(started)}
        >
          {messageTime(started)}
        </time>
      </div>
      <p data-find-text class="text-body font-semibold wrap-anywhere">{run.title}</p>
      <span class="text-small text-accent-label mt-1 inline-flex items-center gap-1 font-semibold">
        Watch the work <Icon name="arrow-right" size={15} />
      </span>
    </div>
  </a>
</article>
