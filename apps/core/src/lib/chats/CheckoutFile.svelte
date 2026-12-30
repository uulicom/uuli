<script lang="ts">
  import { send } from '../api.ts';
  import Button from '../ui/Button.svelte';
  import { renderFilePreview } from '../ui/markdown.ts';
  import { toast } from '../ui/toast.svelte.ts';
  import { workFor } from './work.svelte.ts';
  import { chats } from './store.svelte.ts';

  let {
    chat,
    session,
    file,
    message,
    label = 'Diff'
  }: { chat: string; session: string; file: string; message?: string; label?: string } = $props();
  const work = $derived(workFor(chat));
  type Result = {
    patch?: string;
    truncated?: boolean;
    token?: string;
    remove?: boolean;
    error?: string;
    base?: string;
    undo?: string;
    ok?: boolean;
  };
  let dialog = $state<HTMLDialogElement>();
  let review = $state<Result>();
  let confirming = $state(false);
  let busy = $state(false);
  async function inspect(revert = false) {
    if (busy) return;
    const request = { checkoutFile: true, session, file, message };
    const target = chat;
    const url = '/api/chats/' + encodeURIComponent(chat) + '/work';
    if (!revert) {
      confirming = false;
      review = undefined;
      dialog?.showModal();
    }
    busy = true;
    try {
      const result = await send<Result>(url, 'POST', {
        ...request,
        revert: revert ? review?.token : undefined
      });
      if (result.ok && result.undo) {
        dialog?.close();
        toast('File reverted.', async () => {
          try {
            const restored = await send<Result>(url, 'POST', { ...request, undo: result.undo });
            toast(
              restored.ok ? 'Changes restored.' : restored.error || 'Couldn’t restore this file.'
            );
          } catch {
            toast('Couldn’t restore this file.');
          }
          if (work.chat === target) void work.load(target);
        });
        if (work.chat === target) void work.load(target);
      } else review = result;
    } catch {
      review = { error: 'Couldn’t verify this file. Refresh the work session and try again.' };
    } finally {
      busy = false;
      confirming = false;
    }
  }
</script>

<button
  type="button"
  title={'Review changes to ' + file}
  aria-label={'Review changes to ' + file}
  class="row pressable text-caption text-accent-label text-start px-2 py-1 font-mono whitespace-pre-wrap wrap-anywhere hover:bg-accent-surface hover:underline"
  onclick={() => void inspect()}
>
  {label}
</button>
<dialog
  bind:this={dialog}
  aria-label={'Changes to ' + file}
  class="m-auto rounded-16 bg-surface-card text-content-primary w-[min(56rem,94vw)] shadow-lg backdrop:bg-surface-window/70"
  oncancel={(e) => {
    if (confirming || busy) {
      e.preventDefault();
      if (!busy) confirming = false;
    }
  }}
>
  <div class="flex max-h-[80vh] min-w-0 flex-col gap-3 p-4 text-small">
    <header class="flex items-center gap-3">
      <div class="min-w-0 me-auto">
        <h3 class="font-semibold wrap-anywhere">{file}</h3>
        {#if review?.base}<p class="text-caption text-content-secondary">
            Current file compared with {review.base}
          </p>{/if}
      </div>
      <Button variant="quiet" disabled={busy && confirming} onclick={() => dialog?.close()}>
        Close
      </Button>
    </header>
    {#if review?.patch}
      <div class="markdown copyable min-h-0 overflow-auto text-caption">
        {@html renderFilePreview('changes.diff', review.patch)}
      </div>
      {#if review.truncated}<p>
          Showing part of this diff. Open the worktree for the complete file.
        </p>{/if}
    {:else}<p role="status">
        {review ? (review.error ?? 'No changes remain.') : 'Loading diff…'}
      </p>{/if}
    {#if review?.token}
      <footer class="flex flex-wrap gap-2 items-center justify-end">
        {#if confirming}
          <p class="me-auto text-content-primary flex-1 min-w-40">
            {review.remove
              ? 'Remove this untracked file?'
              : 'Discard all uncommitted edits to this file and restore it from HEAD?'}
          </p>
          <Button variant="quiet" disabled={busy} onclick={() => (confirming = false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy || chats.thinking[chat]}
            onclick={() => void inspect(true)}
          >
            {review.remove ? 'Remove file' : 'Discard changes'}
          </Button>
        {:else}
          <Button
            variant="secondary"
            disabled={busy || chats.thinking[chat]}
            onclick={() => (confirming = true)}
          >
            Revert file
          </Button>
        {/if}
      </footer>
    {:else if review?.patch}
      <p class="text-caption text-content-muted">
        Only complete, unstaged text changes against HEAD can be reverted here.
      </p>
    {/if}
  </div>
</dialog>
