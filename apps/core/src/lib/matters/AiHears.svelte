<script lang="ts">
  import { watch } from '#lib/shell/watch.svelte.ts';
  import { READ_FAILED } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Section from '#lib/ui/Section.svelte';
  import { HEARS, sayWrong, type Heard, type HeardRow } from './ai-hears.ts';

  /**
   * What your AI hears about you: the summary who_am_i sends, with That's wrong on each line the
   * user can mark. `onchange` reloads the whole page, so the cares beside it refresh too.
   */
  let { heard, onchange }: { heard: Heard; onchange: () => void | Promise<void> } = $props();

  /** One press at a time: the summary is read again before the next line can be marked. */
  let pressing = $state(false);

  async function wrong(row: HeardRow) {
    if (!row.wrong || pressing) return;
    pressing = true;
    await sayWrong(row.wrong, onchange);
    pressing = false;
  }
</script>

<Section title={HEARS.heading} about={heard.shows === 'counts' ? undefined : HEARS.about}>
  {#if heard.shows === 'counts'}
    <p class="text-content-secondary text-small">
      {#if watch.view?.chatSetup === 'private-mode'}Private mode is on. AI sharing is off.{:else if watch.view?.chatSetup === 'connect'}Full
        text is off. Connected AI profiles can only see counts when they ask about you.{:else}Full
        text is off. This profile can only see counts when it asks about you.{/if}
      <a class="text-accent-label underline underline-offset-2" href="/settings#connect">
        Review AI access
      </a>
    </p>
  {:else if heard.shows === 'failed'}
    <p class="text-status-danger-label text-small" role="alert">{READ_FAILED}</p>
  {:else if heard.shows === 'unmet'}
    <p class="text-content-muted text-small">{HEARS.unmet}</p>
  {:else}
    <div class="flex flex-col gap-2">
      {#if heard.parts.length}
        <div class="card flex flex-col p-1.5">
          {#each heard.parts as part, i (part.heading)}
            <p class="text-content-muted text-caption px-2.5 pb-0.5 {i ? 'pt-3' : 'pt-1.5'}">
              {part.heading}
            </p>
            {#each part.rows as r, j (j)}
              <div class="row group flex items-start gap-3 px-2.5 py-2">
                <div class="min-w-0 flex-1">
                  <p class="copyable text-body">{r.text}</p>
                  {#if r.theirs}
                    <p class="text-content-muted text-small mt-0.5">{HEARS.theirs}</p>
                  {/if}
                </div>
                {#if r.wrong}
                  <span
                    class="ease-out-soft hide-until-hover flex shrink-0 items-center transition-opacity duration-(--motion-fast) group-focus-within:opacity-100 group-hover:opacity-100"
                  >
                    <Button
                      size="sm"
                      variant="quiet"
                      disabled={pressing}
                      title={HEARS.wrongTitle}
                      aria-label="{HEARS.wrong}: {r.text}"
                      onclick={() => wrong(r)}
                    >
                      {HEARS.wrong}
                    </Button>
                  </span>
                {/if}
              </div>
            {/each}
          {/each}
        </div>
      {:else}
        <p class="text-content-muted text-small">{HEARS.empty}</p>
      {/if}
      {#each heard.left as line, i (i)}
        <p class="text-content-muted text-caption">{line}</p>
      {/each}
      {#if heard.held}
        <p class="text-content-muted text-caption">{HEARS.held}</p>
      {/if}
    </div>
  {/if}
</Section>
