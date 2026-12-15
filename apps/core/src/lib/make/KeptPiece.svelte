<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { onMount } from 'svelte';
  import VoiceFeedback from '#lib/chats/VoiceFeedback.svelte';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import { renderMarkdown } from '#lib/ui/markdown.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * A piece kept as a file in Uuli Drafts, opened again: its words as they are on disk now, with
   * Edit (and its Undo), Copy, Print and Show in Finder. "Change it with Uuli" opens a chat about
   * it; the chat's AI reads the file itself.
   */
  let { id }: { id: string } = $props();

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  let draft = $state<{
    title: string;
    body: string;
    file?: string;
    id?: string;
    batchId?: string;
    revision?: string;
    undo?: string;
  } | null>(null);
  let busy = $state(true);
  let error = $state('');
  let editing = $state(false);
  let saving = $state(false);
  let editError = $state('');
  const local = $derived(unfinished('piece:' + id));
  const words = $derived(local.entry?.body ?? draft?.body ?? '');
  const draftId = $derived(draft?.id ?? draft?.batchId);
  const filename = (path: string) => path.split(/[/\\]/).pop();

  onMount(async () => {
    try {
      const r = await fetch('/api/draft?id=' + encodeURIComponent(id));
      if (!r.ok) {
        error =
          r.status === 404
            ? 'This piece is no longer available.'
            : 'Uuli could not open this piece.';
        return;
      }
      draft = (await r.json()).draft;
    } catch {
      error = 'Uuli could not open this piece.';
    } finally {
      busy = false;
    }
  });

  function edit() {
    if (!draft) return;
    editError = '';
    editing = true;
  }

  async function revise(change: { body: string } | { undo: string }) {
    if (!draftId || !draft?.revision || saving) return;
    saving = true;
    editError = '';
    try {
      const response = await fetch('/api/draft', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: draftId,
          revision: local.entry?.original ?? draft.revision,
          ...change
        })
      });
      const result = await response.json();
      if (!response.ok) {
        editError = result.error;
        return;
      }
      draft = { ...draft, ...result.draft, undo: result.draft.undo };
      local.clear();
      editing = false;
      toast('undo' in change ? 'Edit undone.' : 'Changes saved.');
    } catch {
      editError = 'Uuli could not confirm the change. Open the piece again to check.';
    } finally {
      saving = false;
    }
  }

  async function copy() {
    if (!draft) return;
    await navigator.clipboard.writeText(draft.body);
    toast('Copied.');
  }

  async function finder() {
    if (!draft?.file) return;
    await fetch('/api/draft/finder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file: draft.file })
    });
  }

  /** A chat about the kept piece, named by its file so the chat's AI can open it. */
  function change() {
    if (!draft?.file) return;
    void startChat(`Open my draft "${filename(draft.file)}" in Uuli Drafts. I want to change it.`);
  }
</script>

<div class="flex flex-col gap-4">
  <a
    href="/make"
    class="text-content-secondary hover:text-content-primary text-small flex items-center gap-1 self-start"
  >
    <Icon name="chevron-right" size={14} class="rotate-180" /> Make something
  </a>
  {#if busy}
    <p class="text-content-muted text-small" role="status">Opening…</p>
  {:else if error}
    <p class="text-status-danger-label text-small" role="alert">{error}</p>
  {:else if draft}
    <article class="card speak-in arrive flex flex-col gap-3 px-5 py-4">
      <div class="print-document flex flex-col gap-3">
        <div>
          <h1 class="text-title font-bold">{draft.title}</h1>
          {#if draft.file}<p class="text-content-muted text-caption mt-1">
              {filename(draft.file)}
            </p>{/if}
        </div>
        {#if editing || local.entry}
          <label class="flex flex-col gap-1.5">
            <span class="text-small font-semibold">The piece</span>
            <textarea
              class="field copyable text-reading w-full resize-y rounded-12 p-3"
              rows="14"
              disabled={saving}
              value={words}
              oninput={(e) => {
                if (draft?.revision) local.edit(e.currentTarget.value, draft.revision);
              }}></textarea>
          </label>
        {:else}
          <!-- renderMarkdown escapes everything first, so a piece can never run HTML. -->
          <div class="markdown copyable text-reading break-words">
            {@html renderMarkdown(draft.body)}
          </div>
        {/if}
      </div>
      {#if editError}<p class="text-status-danger-label text-small" role="alert">
          {editError}
        </p>{/if}
      <div class="border-border-subtle flex flex-wrap items-center gap-1.5 border-t pt-3">
        {#if editing || local.entry}
          <Button size="sm" busy={saving} onclick={() => revise({ body: words })}>
            Save changes
          </Button>
          <Button
            size="sm"
            variant="quiet"
            disabled={saving}
            onclick={() => {
              local.clear();
              editing = false;
              editError = '';
            }}
          >
            Discard edits
          </Button>
        {:else}
          <Button size="sm" onclick={copy}><Icon name="copy" size={14} /> Copy</Button>
          {#if draft.file}<Button size="sm" variant="secondary" onclick={change}>
              Change it with Uuli
            </Button>{/if}
          {#if draftId && draft.revision}
            <Button size="sm" variant="secondary" disabled={saving} onclick={edit}>Edit</Button>
            {#if draft.undo}<Button
                size="sm"
                variant="quiet"
                disabled={saving}
                onclick={() => draft?.undo && revise({ undo: draft.undo })}
              >
                Undo edit
              </Button>{/if}
          {/if}
          <Button size="sm" variant="quiet" onclick={() => window.print()}>Print</Button>
          {#if draft.file}<Button
              size="sm"
              variant="quiet"
              disabled={!platform.can('show-in-folder')}
              onclick={finder}
            >
              Show in {w.fileManager}
            </Button>
            <Unavailable feature="show-in-folder" />{/if}
          {#key draftId ?? draft.body}<VoiceFeedback slot={'piece-feedback:' + id} />{/key}
        {/if}
      </div>
    </article>
  {/if}
</div>
