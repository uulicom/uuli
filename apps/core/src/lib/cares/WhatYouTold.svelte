<script lang="ts">
  import { flip } from 'svelte/animate';
  import { api, READ_FAILED, type ToldRow } from '#lib/api.ts';
  import { toldDay } from '#lib/told-day.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import KeepOrForget from '#lib/memory/KeepOrForget.svelte';
  import { FLIP } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { TOLD, toldMark } from './told-words.ts';

  /**
   * What you told Uuli, on What matters and Memory: the lines Uuli learned in a chat and the user's
   * own words. A learned line can be marked That's me, which lets an AI the user connects hear
   * it; a line the user said is wrong says so; any line can be edited or removed. A refused press says so and the page's reload shows the row as it
   * is, so the screen never shows a change that did not happen. The page loads the rows, so one
   * reload refreshes them with the cares beside them.
   */
  let {
    rows,
    failed,
    onchange
  }: {
    rows: ToldRow[];
    /** The rows could not be read: the section says so, and the cares still show. */
    failed: boolean;
    onchange: () => void | Promise<void>;
  } = $props();

  let busy = $state<string | null>(null);
  /** The row being edited, and its words as typed. */
  let editing = $state<string | null>(null);
  let draft = $state('');

  /** Edit keeps the new words as the user's own in place of the row's. */
  async function saveEdit(row: ToldRow) {
    const words = draft.trim();
    if (!words || words === row.words) return void (editing = null);
    const saved = await act(row, () => api.editTold(row.id, words), TOLD.edited);
    if (saved) editing = null;
  }

  /**
   * A row's Remove or "That's me". A refused one says so, and the reload shows the row as it is.
   * It answers what `runSave` gave, so a caller can use the core's answer.
   */
  async function act<T>(row: ToldRow, run: () => Promise<T>, done?: string) {
    busy = row.id;
    const saved = await runSave(run, toast);
    if (saved && done) toast(done);
    busy = null;
    await onchange();
    return saved;
  }

  /**
   * That's me, then a toast with Undo, which puts the line back to what it was. A line another
   * window already marked has nothing to go back to, so its toast has no Undo.
   */
  async function confirmRow(row: ToldRow) {
    const saved = await act(row, () => api.confirmLearned(row.id));
    if (!saved) return;
    const was = saved.value.was;
    toast(
      `${TOLD.saidSo}.`,
      was === 'confirmed'
        ? undefined
        : async () => {
            await api.unconfirmLearned(row.id, was);
            await onchange();
          }
    );
  }

  /** What a row is called to a screen reader: a held row's words are held from it too. */
  const named = (r: ToldRow) => (r.held ? 'Held by your rules' : r.words);
</script>

{#if failed}
  <p class="text-status-danger-label text-small" role="alert">
    {READ_FAILED}
  </p>
{/if}
{#if rows.length}
  <div class="card flex flex-col p-1.5">
    {#each rows as r (r.id)}
      {const mark = $derived(toldMark(r))}
      <div animate:flip={FLIP}>
        <div class="row group flex items-start gap-3 px-2.5 py-2" aria-busy={busy === r.id}>
          <div class="min-w-0 flex-1">
            {#if r.held}
              <p class="text-content-muted text-body">Held by your rules</p>
            {:else if editing === r.id}
              <form
                class="flex items-center gap-2"
                onsubmit={(e) => {
                  e.preventDefault();
                  void saveEdit(r);
                }}
              >
                <!-- svelte-ignore a11y_autofocus -- the field opens because the user asked to edit -->
                <input
                  class="bg-surface-inset text-body rounded-8 min-w-0 flex-1 px-2.5 py-1.5"
                  bind:value={draft}
                  autofocus
                  disabled={busy === r.id}
                  aria-label="What you told Uuli"
                  onkeydown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      editing = null;
                    }
                  }}
                />
                <Button size="sm" variant="secondary" busy={busy === r.id} type="submit">
                  Save
                </Button>
              </form>
            {:else}
              <p
                class={['copyable text-body font-medium', { 'line-through': mark === 'saidWrong' }]}
              >
                {r.words}
              </p>
              {#if r.by === 'you' && mark !== 'saidWrong' && r.statement && r.statement !== r.words}
                <details class="text-content-secondary text-small mt-0.5">
                  <summary>Uuli’s note</summary>
                  <p>{r.statement}</p>
                </details>
              {/if}
            {/if}
            {#if r.replaced && !r.held}
              <!-- What this correction replaced, so a correction never vanishes (P3). A "not right"
                   with no words of theirs shows the line itself, marked, so it is not said twice. -->
              {#each [...new Set(r.replaced.map((p) => p.text))].filter((t) => t !== r.words) as prior (prior)}
                <p class="text-content-muted text-small mt-0.5">
                  {#if prior}
                    {TOLD.corrected}: <span class="line-through">{prior}</span>
                  {:else}
                    Your rules hold the previous wording
                  {/if}
                </p>
              {/each}
            {/if}
            <p class="text-content-muted text-small mt-0.5">
              {#if mark === 'saidWrong'}
                Marked incorrect {toldDay(r.at)}
              {:else if r.by === 'you'}
                You told Uuli, {toldDay(r.at)}
              {:else if r.chat}
                <a class="hover:text-content-primary underline" href="/chats/{r.chat}">
                  From a chat, {toldDay(r.at)}
                </a>
              {:else}
                From a chat, {toldDay(r.at)}
              {/if}
            </p>
          </div>

          <div class="flex shrink-0 items-center gap-2">
            <!-- Remove waits for hover beside the row's other actions; on a held row it is the only one, so it always shows. -->
            <span
              class={[
                'ease-out-soft flex items-center transition-opacity duration-(--motion-fast) group-focus-within:opacity-100 group-hover:opacity-100',
                { 'hide-until-hover': !r.held }
              ]}
            >
              {#if !r.held}
                <button
                  type="button"
                  class="pressable text-content-secondary hover:text-content-primary hover:bg-surface-inset grid size-7 place-items-center rounded-8 disabled:opacity-45"
                  disabled={busy === r.id}
                  aria-label="Edit: {named(r)}"
                  title="Edit it"
                  onclick={() => {
                    draft = r.words;
                    editing = r.id;
                  }}
                >
                  <Icon name="pencil" size={15} />
                </button>
              {/if}
              <button
                type="button"
                class="pressable text-content-secondary hover:text-content-primary hover:bg-surface-inset grid size-7 place-items-center rounded-8 disabled:opacity-45"
                disabled={busy === r.id}
                aria-label="Remove: {named(r)}"
                title="Remove it"
                onclick={() => act(r, () => api.removeTold([r.id]), TOLD.removed)}
              >
                <Icon name="x" size={15} />
              </button>
            </span>
            {#if !r.held}
              <!-- Keep private: it stays here and never goes to an AI (docs/decisions/2026-12-07_held-never-missing.md). -->
              <KeepOrForget target={{ claim: r.id }} compact />
            {/if}
            {#if mark === 'saidSo'}
              <span class="text-content-secondary text-caption flex h-7 items-center gap-1.5">
                <Icon name="check" size={13} stroke={2} />
                {TOLD.saidSo}
              </span>
            {:else if mark === 'saidWrong'}
              <span class="text-content-secondary text-caption flex h-7 items-center">
                {TOLD.saidWrong}
              </span>
            {:else if mark === 'thatsMe'}
              <Button
                size="sm"
                variant="secondary"
                busy={busy === r.id}
                onclick={() => confirmRow(r)}
              >
                {TOLD.thatsMe}
              </Button>
            {/if}
          </div>
        </div>
      </div>
    {/each}
  </div>
{/if}
