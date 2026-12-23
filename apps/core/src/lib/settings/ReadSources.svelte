<script lang="ts">
  import type { SourceKind } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { api, type ReadSource } from '#lib/api.ts';
  import { cannotSee, type MailState } from '#lib/cannot-see.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { FORGOTTEN, forgetQuestion } from '#lib/settings/forget-label.ts';
  import { forgetDone, forgetStarted, type ForgetRows } from '#lib/settings/forget-rows.ts';
  import { heldLabel } from '#lib/settings/read-label.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * "What Uuli has read": one row per source with what Uuli holds from it, and Forget at the end.
   * Forget cannot be undone, so it asks twice in the same place: the first click arms it for four
   * seconds, the second forgets, as the development reset does. A Forget clicked during a run
   * waits for the run to end, and its row says so until that Forget is done. Each row keeps its
   * own Forget (`forget-rows.ts`), so two at once each keep their own line. Under the rows, the
   * one sentence for what Uuli cannot see, as the reveal and a chat say it, by the Mail switch,
   * and where this system reads them, that it reads the words in scans and photos of documents.
   * Under a row, anything about how it was read the user should know: a chat app refused, or
   * Contacts holding no cards.
   */
  let rows = $state<ReadSource[]>([]);
  let failed = $state(false);
  let armed = $state<SourceKind | null>(null);
  let forgetting = $state<ForgetRows>({});
  let forgotten = $state<SourceKind[]>([]);
  /** Whether a run was under way when the rows were last read. A Forget clicked now waits for it. */
  let running = $state(false);
  /** The Mail switch and whether mail is kept, for the line under the rows. */
  let mail = $state<MailState>({ on: false });
  let disarm: ReturnType<typeof setTimeout> | undefined;

  async function load() {
    try {
      ({ sources: rows, running, mail } = await api.readSources());
      failed = false;
    } catch {
      failed = true;
    }
  }
  onMount(load);

  /** Whether there is anything to forget: what the row counts, or anything else held. */
  const forgettable = (r: ReadSource) => r.count > 0 || r.events + r.moments + r.writing > 0;
  // A migrated profile may still have data from another operating system.
  const visible = $derived(
    rows.filter(
      (r) =>
        platform.os !== 'win32' ||
        platform.can(r.id) ||
        forgettable(r) ||
        forgotten.includes(r.id) ||
        r.notes?.length
    )
  );

  async function forget(r: ReadSource) {
    clearTimeout(disarm);
    if (armed !== r.id) {
      armed = r.id;
      disarm = setTimeout(() => (armed = null), 4000);
      return;
    }
    armed = null;
    forgetting = forgetStarted(forgetting, r.id, { running: false });
    // Read again, so the row can say whether this Forget waits for a run.
    await load();
    forgetting = forgetStarted(forgetting, r.id, { running });
    // A refused Forget says it did not save; the line above the rows is for a failed read.
    if (await runSave(() => api.forget(r.id), toast)) {
      forgotten = [...forgotten, r.id];
      await load();
    }
    forgetting = forgetDone(forgetting, r.id);
  }
</script>

{#if failed}
  <p class="text-status-danger-label text-small" role="alert">
    Uuli could not read or forget this just now. Try again in a moment.
  </p>
{/if}
<div class="card overflow-hidden">
  {#each visible as r, i (r.id)}
    {@const label =
      r.id === 'messages' && platform.os === 'win32' ? platform.words.chats.name : r.label}
    <div class="flex items-center gap-4 px-4 py-3 {i ? 'border-border-subtle border-t' : ''}">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">{label}</div>
        <div class="text-content-muted text-small mt-0.5" aria-live="polite">
          {#if forgetting[r.id] === 'waiting'}
            Waiting for the scan to finish
          {:else if forgotten.includes(r.id)}
            {r.id === 'messages' && platform.os === 'win32'
              ? 'Forgotten. Uuli will only read new alerts if chat app alerts are on.'
              : FORGOTTEN[r.id]}
          {:else}
            {heldLabel(r)}
          {/if}
        </div>
        {#each r.notes ?? [] as note (note)}
          <div class="text-status-caution-label text-small mt-0.5">{note}</div>
        {/each}
      </div>
      {#if !forgotten.includes(r.id) && forgettable(r)}
        <Button
          size="sm"
          variant="danger"
          busy={!!forgetting[r.id]}
          onclick={() => forget(r)}
          class={armed === r.id ? 'bg-status-danger-surface! text-status-danger-label!' : ''}
        >
          {armed === r.id ? forgetQuestion(label) : 'Forget'}
        </Button>
      {/if}
    </div>
  {/each}
</div>
<p class="text-content-muted text-small">{cannotSee(platform.words, mail)}</p>
{#if platform.can('scan-text')}
  <!-- macOS's own text recognition, through the bundled helper: nothing leaves (2026-12-08). -->
  <p class="text-content-muted text-small">
    Reads text in scans and photos of documents, on this {platform.words.computer}.
  </p>
{/if}
