<script lang="ts">
  import { slide } from 'svelte/transition';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import type { ListPlaced } from './order-types.ts';
  import { dueWords } from '@uuli/contract';
  import { ago, type KeeperView } from './types.ts';

  /**
   * Uuli's read of one item: the job, what done looks like, what it needs (found or missing), how
   * firm the deadline is and the cares it touches. On a card it is one quiet line that opens; it
   * starts open only when something it needs is missing, because that is the part the person has to
   * act on. Only what the read holds is shown: with the plain rules there is no "done when", and
   * nothing is made up to fill the gap. `open` shows it whole, for a place that is already a
   * detail.
   */
  let {
    k,
    open = false,
    placed
  }: {
    k: KeeperView;
    open?: boolean;
    /**
     * Where the order placed this item. The cares it touches come from here, worked out on this
     * read, never from the stored read, so the line shows only where a caller passes one.
     */
    placed?: ListPlaced;
  } = $props();

  const r = $derived(k.about ?? null);
  const touches = $derived(placed?.touches ?? []);
  const job = $derived(r && r.job.trim() && r.job.trim() !== k.title.trim() ? r.job.trim() : '');
  const found = $derived(r?.needs.filter((n) => n.found) ?? []);
  const missing = $derived(r?.needs.filter((n) => !n.found) ?? []);
  /** A read that only says "no hard deadline" says nothing worth a line. */
  const worth = $derived(
    !!r &&
      (!!job || !!r.done_when || r.needs.length > 0 || touches.length > 0 || !!r.deadline?.firm)
  );

  // svelte-ignore state_referenced_locally -- how it starts; after that the person opens and shuts it
  let shown = $state(open || (k.about?.needs.some((n) => !n.found) ?? false));

  /** The line while shut: what was found, what is missing, how firm the date is. */
  const more = (n: number) => (n > 1 ? ` and ${n - 1} more` : '');
  const sure = $derived(
    !r
      ? ''
      : r.score >= 85
        ? 'Uuli is sure of this read'
        : r.score >= 50
          ? 'Uuli is fairly sure of this read'
          : 'This read is a first guess'
  );

  /** "Documents/Halden": the last two folders a file sits in, never the whole path. */
  function folder(path?: string): string {
    if (!path) return '';
    const parts = path.split(/[\\/]/).filter(Boolean).slice(0, -1);
    return parts.slice(-2).join('/');
  }
  function where(f: NonNullable<NonNullable<KeeperView['about']>['needs'][number]['found']>) {
    if (f.kind === 'event')
      return f.at ? `on your calendar, ${dueWords({ at: f.at }, new Date())}` : 'on your calendar';
    return [folder(f.path), f.at ? `edited ${ago(f.at)}` : ''].filter(Boolean).join(', ');
  }
</script>

{#if r && worth}
  <div class="flex flex-col gap-2">
    {#if !open}
      <button
        type="button"
        class="pressable text-small group/read -ms-1 flex w-fit max-w-full items-center gap-1.5 rounded-6 pe-1.5 text-start"
        aria-expanded={shown}
        onclick={() => (shown = !shown)}
      >
        <Icon
          name="chevron-right"
          size={14}
          class="text-content-muted ease-out-soft transition-transform duration-(--motion-fast) {shown
            ? 'rotate-90'
            : 'rtl:rotate-180'}"
        />
        <span class="text-content-secondary group-hover/read:text-content-primary font-medium">
          Uuli's read
        </span>
        {#if !shown}
          <span class="text-content-muted min-w-0 truncate">
            {#if missing.length}
              <span class="text-status-caution-label">
                Missing: {missing[0].what}{more(missing.length)}
              </span>
            {:else if found.length}
              Has {found[0].found?.label}{more(found.length)}
            {:else if job}
              {job}
            {:else if touches.length}
              Touches {touches[0].label}{more(touches.length)}
            {/if}
            {#if r.deadline?.firm}
              {missing.length || found.length || job || touches.length ? ' · ' : ''}Firm deadline
            {/if}
          </span>
        {/if}
      </button>
    {/if}

    {#if shown}
      <dl
        class="text-small grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 {open
          ? ''
          : 'ps-4'}"
        transition:slide={{ duration: ms(200) }}
      >
        {#if job}
          <dt class="text-content-muted">The job</dt>
          <dd class="copyable">{job}</dd>
        {/if}
        {#if r.done_when}
          <dt class="text-content-muted">Done when</dt>
          <dd class="copyable">{r.done_when}</dd>
        {/if}
        {#if r.needs.length}
          <dt class="text-content-muted">Needs</dt>
          <dd class="flex flex-col gap-1">
            {#each r.needs as n (n.what)}
              {#if n.found}
                <p class="flex items-start gap-1.5">
                  <Icon
                    name="check"
                    size={14}
                    stroke={2.2}
                    class="text-status-success-label mt-0.5"
                  />
                  <span class="min-w-0">
                    <span class="copyable font-medium">{n.found.label}</span>
                    {#if where(n.found)}
                      <span class="text-content-muted">· {where(n.found)}</span>
                    {/if}
                  </span>
                </p>
              {:else}
                <p class="flex items-start gap-1.5">
                  <span
                    class="text-status-caution-label w-3.5 shrink-0 text-center font-semibold"
                    aria-hidden="true"
                  >
                    ?
                  </span>
                  <span class="min-w-0">
                    <span class="text-status-caution-label font-medium">{n.what}</span>
                    <span class="text-content-muted">· not found{n.hint ? `. ${n.hint}` : ''}</span>
                  </span>
                </p>
              {/if}
            {/each}
          </dd>
        {/if}
        {#if r.deadline}
          <dt class="text-content-muted">Deadline</dt>
          <dd>
            <span class="font-medium">{r.deadline.firm ? 'Firm' : 'Soft'}</span>{r.deadline.why
              ? `: ${r.deadline.why}`
              : ''}
          </dd>
        {/if}
        {#if touches.length}
          <dt class="text-content-muted">Touches</dt>
          <dd class="flex flex-wrap gap-1.5">
            {#each touches as t (t.id)}
              <a
                href="/matters"
                class="bg-surface-inset text-content-secondary hover:text-content-primary text-caption max-w-full truncate rounded-full px-2 py-0.5"
                title="Something that matters to you"
              >
                {t.label}
              </a>
            {/each}
          </dd>
        {/if}
        <dt class="sr-only">How sure</dt>
        <dd class="text-content-muted text-caption col-span-2">
          {sure}{r.by === 'ai' ? ', written by your AI.' : ', from plain rules.'}
          {#if r.minutes}About {r.minutes < 60
              ? `${r.minutes} minutes`
              : `${Math.round(r.minutes / 60)} hours`} of work.{/if}
        </dd>
      </dl>
    {/if}
  </div>
{/if}
