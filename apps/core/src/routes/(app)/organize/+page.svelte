<script lang="ts">
  import { glideFrom, glideTo } from '#lib/ui/motion.ts';
  import { onMount } from 'svelte';
  import { files, organize, place, size } from '#lib/organize/client.ts';
  import { skippedNote } from '#lib/organize/words.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import GroupCard from '#lib/organize/GroupCard.svelte';
  import Journal from '#lib/organize/Journal.svelte';
  import type { GroupKind, JournalBatch, PlanView } from '#lib/organize/types.ts';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import Page from '#lib/ui/Page.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';

  let plan = $state<PlanView | null>(null);
  let batches = $state<JournalBatch[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  /** The group open in the side panel. */
  let selected = $state<string | null>(null);
  /** Which kinds of group show. */
  let filter = $state<GroupKind | 'all'>('all');
  /** The plan, or what Uuli has already moved. */
  let view = $state<'plan' | 'history'>('plan');

  const KIND_WORDS: Record<GroupKind, string> = {
    duplicates: 'Second copies',
    installers: 'Installers',
    'old-versions': 'Older versions',
    'old-media': 'Big old videos',
    topic: 'Belongs to a project',
    screenshots: 'Old screenshots'
  };
  const KIND_ICON: Record<GroupKind, IconName> = {
    duplicates: 'copy',
    installers: 'box',
    'old-versions': 'layers',
    'old-media': 'film',
    topic: 'organize',
    screenshots: 'image'
  };

  const kinds = $derived(plan ? [...new Set(plan.groups.map((g) => g.kind))] : []);
  const shownGroups = $derived(
    (plan?.groups ?? [])
      .filter((g) => filter === 'all' || g.kind === filter)
      .sort((a, b) => b.bytes - a.bytes)
  );
  const biggest = $derived(Math.max(1, ...(plan?.groups ?? []).map((g) => g.bytes)));
  // The action and its confirmation must always belong to a visible group.
  const current = $derived(shownGroups.find((g) => g.id === selected) ?? shownGroups[0]);
  const totalFiles = $derived((plan?.groups ?? []).reduce((s, g) => s + g.count, 0));

  const groupsWord = (n: number) => (n === 1 ? '1 group' : `${n} groups`);

  /** The answer, before the folders are named. */
  const found = $derived.by(() => {
    if (!plan) return loading ? 'Looking through your folders.' : '';
    if (plan.folders.length === 0) return 'No folders picked yet.';
    const n = plan.groups.length;
    if (n === 0) return 'Nothing to tidy';
    const what = `${groupsWord(n)} (${files(totalFiles)})`;
    return plan.freeable > 0
      ? `${size(plan.freeable)} could be freed in ${what}`
      : `${what} could be tidied`;
  });

  async function look() {
    loading = true;
    failed = false;
    try {
      plan = await organize.plan();
      if (filter !== 'all' && !kinds.includes(filter)) filter = 'all';
      selected = null;
    } catch {
      failed = true;
    }
    loading = false;
  }

  async function refreshJournal() {
    batches = await organize.journal();
  }

  onMount(() => {
    look();
    refreshJournal();
  });
</script>

{#snippet lede()}
  <p>
    {#if failed && !plan}
      Uuli could not look just now.
    {:else}
      {found}{#if plan?.folders.length}
        {' '}{plan.groups.length ? 'from' : 'in'}
        {#each plan.folders as f, i (i)}
          {i === 0 ? '' : i === plan.folders.length - 1 ? ' and ' : ', '}<span title={f}>
            {place(f)}
          </span>{/each}.{/if}
    {/if}
    Nothing moves until you say yes, and every step can be undone.
  </p>
{/snippet}

{#snippet actions()}
  <Segmented
    bind:value={view}
    label="Show"
    options={[
      { id: 'plan', label: 'Plan' },
      { id: 'history', label: 'History', count: batches.length || undefined }
    ]}
  />
  <Button size="sm" variant="quiet" busy={loading} onclick={look}>
    {#if !loading}<Icon name="refresh" size={14} />{/if}
    Look again
  </Button>
{/snippet}

<Page title="Organize" width="wide" {lede} {actions}>
  {#if view === 'history'}
    <Journal {batches} onchange={refreshJournal} />
  {:else if loading}
    <p class="text-content-muted text-body flex items-center gap-2.5" aria-live="polite">
      <span
        class="size-3.5 animate-spin rounded-full border-2 border-current border-e-transparent"
        aria-hidden="true"
      ></span>
      Looking through your folders…
    </p>
  {:else if failed}
    <div class="flex flex-col items-start gap-3">
      <Empty icon="alert" title="Uuli could not look just now.">
        Nothing was changed. Try again in a moment.
      </Empty>
      <Button size="sm" variant="secondary" onclick={look}>
        <Icon name="refresh" size={14} /> Try again
      </Button>
    </div>
  {:else if plan && plan.folders.length === 0}
    <Empty icon="organize" title="No folders to look through yet.">
      Pick your everyday folders (Downloads, Desktop, Documents, {platform.words.videos} or Pictures)
      when you run Uuli from the start page, then come back.
    </Empty>
  {:else if plan && plan.groups.length === 0}
    <Empty icon="check" title="Nothing to tidy.">
      Your folders look fine as they are. {skippedNote(plan.skipped, platform.words)}
    </Empty>
  {:else if plan}
    {#if kinds.length > 1}
      <div class="-mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Show">
        {#each ['all', ...kinds] as k (k)}
          <Chip pressed={filter === k} onclick={() => (filter = k as GroupKind | 'all')}>
            {k === 'all' ? 'Everything' : KIND_WORDS[k as GroupKind]}
          </Chip>
        {/each}
      </div>
    {/if}

    <div class="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <ul class="card flex flex-col gap-0.5 p-1" aria-label="Groups">
        {#each shownGroups as g, gi (g.id)}
          <li class="in-turn" style:--i={Math.min(gi, 10)}>
            <button
              type="button"
              aria-pressed={current?.id === g.id}
              class="row relative isolate flex w-full items-start gap-3 px-3 py-2.5 text-start"
              onclick={() => (selected = g.id)}
            >
              {#if current?.id === g.id}
                <!-- One marker for "the group you are looking at": it glides to the next. -->
                <span
                  class="bg-surface-card-hover absolute inset-0 -z-10 rounded-10"
                  in:glideTo={{ key: 'group' }}
                  out:glideFrom={{ key: 'group' }}
                  aria-hidden="true"
                >
                  <span class="bg-accent absolute inset-y-2.5 start-0 w-0.5 rounded-full"></span>
                </span>
              {/if}
              <span
                class="bg-surface-inset text-content-secondary mt-0.5 grid size-8 shrink-0 place-items-center rounded-8"
              >
                <Icon name={KIND_ICON[g.kind]} size={16} />
              </span>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="text-content-muted text-caption">{KIND_WORDS[g.kind]}</span>
                <span class="text-body line-clamp-2 font-medium">{g.title}</span>
                <span class="mt-2 flex items-center gap-2.5">
                  <span class="bg-surface-inset h-1 flex-1 overflow-hidden rounded-full">
                    <span
                      class="bg-accent/60 grow-in block h-full rounded-full"
                      style:inline-size="{Math.max(3, (g.bytes / biggest) * 100)}%"
                    ></span>
                  </span>
                  <span class="text-content-secondary text-caption shrink-0 tabular-nums">
                    {size(g.bytes)} · {files(g.count)}
                  </span>
                </span>
              </span>
            </button>
          </li>
        {/each}
      </ul>

      <div class="flex flex-col gap-3 lg:sticky lg:top-4">
        {#if current}
          {#key current.id}
            <div class="settle-in">
              <GroupCard planId={plan.planId} group={current} onchange={refreshJournal} />
            </div>
          {/key}
        {:else}
          <Empty icon="organize" title="Pick a group.">
            You will see its files and what Uuli suggests.
          </Empty>
        {/if}
        {#if skippedNote(plan.skipped, platform.words)}
          <p class="text-content-muted text-caption px-1">
            {skippedNote(plan.skipped, platform.words)}
          </p>
        {/if}
      </div>
    </div>
  {/if}
</Page>
