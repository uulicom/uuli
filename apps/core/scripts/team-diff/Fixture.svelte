<script lang="ts">
  import { setContext } from 'svelte';
  import { insertDiffComment } from '#lib/chats/diff-review.ts';
  import TeamMerge from '#lib/chats/TeamMerge.svelte';
  import type { Details } from '#lib/chats/workflow-activity.ts';
  import { files } from './sample.ts';

  // `docked` is the team panel beside a chat. Without it, this is Mission Control.
  let { docked, task = 'garden' }: { docked: boolean; task?: string } = $props();
  let version = $state(1);
  let changed = $state.raw(files);
  const details = $derived({
    stages: [],
    steps: [],
    receipt: { changedFiles: changed }
  } as unknown as Details);
  /** A team update, as the chat passes one on. */
  export function post(next = [...files]) {
    version++;
    changed = next;
  }
  setContext(insertDiffComment, () => {});
</script>

<div data-surface class="flex h-screen flex-col bg-surface-page text-small text-content-primary">
  <div
    role="region"
    aria-label="Team diff"
    class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
  >
    <TeamMerge {task} {details} {docked} version={String(version)} />
  </div>
</div>
