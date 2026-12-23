<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { onMount } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import VoiceFeedback from '#lib/chats/VoiceFeedback.svelte';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import { renderMarkdown } from '#lib/ui/markdown.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { printLinuxDraft } from './print.ts';

  /**
   * A piece kept as a file in Uuli Drafts, opened again: its words as they are on disk now, with
   * Edit (and its Undo), Copy, Print and Show in Finder. "Revise with Uuli" opens a chat about
   * it; the chat's AI reads the file itself.
   */
  let { id }: { id: string } = $props();
  let task = $state('');
  afterNavigate(({ from }) => {
    if (
      platform.os === 'linux' &&
      from?.url.pathname === '/list' &&
      from.url.hash.startsWith('#item=')
    ) {
      task = '/list' + from.url.hash;
    }
  });

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  let draft = $state<{
    title: string;
    body: string;
    file?: string;
    id?: string;
    batchId?: string;
    revision?: string;
    revisionPath?: string | null;
    undo?: string;
  } | null>(null);
  let busy = $state(true);
  let error = $state('');
  let editing = $state(false);
  let saving = $state(false);
  let editError = $state('');
  let printBody: HTMLDivElement | undefined = $state();
  let printing = $state(false);
  const local = $derived(unfinished('piece:' + id));
  const words = $derived(local.entry?.body ?? draft?.body ?? '');
  let behind = $state(false);
  const dirty = $derived(words !== draft?.body);
  const conflict = $derived(dirty && !!local.entry && local.entry.original !== draft?.revision);
  const draftId = $derived(draft?.id ?? draft?.batchId);
  const filename = (path: string) => path.split(/[/\\]/).pop();

  onMount(() => {
    void load();
    if (!platform.linuxDesktop) return;
    const unavailable = () =>
      toast(
        'This desktop couldn’t open the print dialog. Copy the draft to print it in another app.'
      );
    window.addEventListener('uuli-print-unavailable', unavailable);
    return () => window.removeEventListener('uuli-print-unavailable', unavailable);
  });

  async function load() {
    const current = draft;
    saving = true;
    editError = '';
    try {
      const r = await fetch('/api/draft?id=' + encodeURIComponent(id));
      if (!r.ok) throw new Error(r.status === 404 ? 'missing' : 'unavailable');
      const result = await r.json();
      draft = result.draft;
      behind = false;
      if (local.entry?.body === draft?.body) {
        local.clear();
        editing = false;
      }
      return true;
    } catch (e) {
      const message =
        e instanceof Error && e.message === 'missing'
          ? 'This piece is no longer available.'
          : 'Uuli could not open this piece.';
      if (current) {
        behind = true;
        editError = message;
      } else error = message;
      return false;
    } finally {
      busy = false;
      saving = false;
    }
  }

  function edit() {
    if (!draft) return;
    editError = '';
    editing = true;
  }

  async function revise(change: { body: string } | { undo: string }) {
    if (!draftId || !draft?.revision || saving || behind || conflict) return;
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
        behind = response.status === 409 || response.status === 404 || response.status >= 500;
        editError = behind ? 'Refresh the card to check the saved version.' : result.error;
        return;
      }
      draft = { ...draft, ...result.draft, undo: result.draft.undo };
      local.clear();
      editing = false;
      toast('undo' in change ? 'Edit undone.' : 'Changes saved.');
    } catch {
      behind = true;
      editError = 'Uuli could not confirm the change. Refresh the card to check.';
    } finally {
      saving = false;
    }
  }

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(words);
      toast('Copied.');
    } catch {
      toast('Couldn’t copy the draft. Select the text and copy it yourself.');
    }
  }

  async function printDraft() {
    if (!printBody || printing) return;
    printing = true;
    try {
      if (platform.linuxDesktop) await printLinuxDraft(printBody);
      else window.print();
    } catch {
      toast('Couldn’t open the print dialog. Try again.');
    } finally {
      printing = false;
    }
  }

  async function finder() {
    if (!draft?.file) return;
    try {
      const r = await fetch('/api/draft/finder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file: draft.file })
      });
      if (r.ok && (await r.json()).ok) return;
    } catch {
      // A failed request needs the same guidance as a missing file.
    }
    toast(`Couldn’t show the draft in ${w.fileManager}. Check that the file is still there.`);
  }

  /** A chat about the kept piece, named by its file so the chat's AI can open it. */
  async function change() {
    if (saving || behind || !draft?.revisionPath) return;
    const previous = draft;
    if (!(await load())) return;
    if (
      !draft.revisionPath ||
      previous.revisionPath !== draft.revisionPath ||
      previous.revision !== draft.revision
    ) {
      editError = draft.revisionPath
        ? 'The file changed. Review the new version first.'
        : 'Chat can’t read this file. You can still edit it here.';
      return;
    }
    void startChat(`Open my draft at "${draft.revisionPath}". I want to change it.`);
  }
</script>

<div class="flex flex-col gap-4">
  <a
    href={task || '/home'}
    class="text-content-secondary hover:text-content-primary text-small flex items-center gap-1 self-start"
  >
    <Icon name="chevron-right" size={14} class="rotate-180" />
    {task ? 'Back to task' : 'Home'}
  </a>
  {#if busy}
    <p class="text-content-muted text-small" role="status">Opening…</p>
  {:else if error}
    <p class="text-status-danger-label text-small" role="alert">{error}</p>
  {:else if draft}
    <article class="card speak-in arrive flex flex-col gap-3 px-5 py-4">
      <div bind:this={printBody} class="print-document flex flex-col gap-3">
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
              readonly={behind || conflict}
              value={words}
              oninput={(e) => {
                if (!draft?.revision) return;
                editing = true;
                if (e.currentTarget.value === draft.body) local.clear();
                else local.edit(e.currentTarget.value, draft.revision);
              }}></textarea>
          </label>
        {:else}
          <!-- renderMarkdown escapes everything first, so a piece can never run HTML. -->
          <div class="markdown copyable text-reading break-words">
            {@html renderMarkdown(draft.body)}
          </div>
        {/if}
      </div>
      {#if conflict && !behind}
        <p class="text-status-caution-label text-small" role="alert">
          The file changed. Copy your edits before discarding them to use the saved version.
        </p>
        <details class="text-small">
          <summary>Saved version</summary>
          <p class="whitespace-pre-wrap">{draft.body}</p>
        </details>
      {/if}
      {#if editError}<p class="text-status-danger-label text-small" role="alert">
          {editError}
        </p>{/if}
      <div class="border-border-subtle flex flex-wrap items-center gap-1.5 border-t pt-3">
        {#if behind}
          <Button size="sm" busy={saving} onclick={() => load()}>Refresh card</Button>
          <Button size="sm" variant="quiet" onclick={copy}>{dirty ? 'Copy edits' : 'Copy'}</Button>
        {:else if editing || local.entry}
          {#if conflict}
            <Button size="sm" onclick={copy}>Copy edits</Button>
          {:else if dirty}
            <Button size="sm" busy={saving} onclick={() => revise({ body: words })}>
              Save changes
            </Button>
          {/if}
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
            {dirty ? 'Discard edits' : 'Cancel'}
          </Button>
        {:else}
          <Button size="sm" onclick={copy}><Icon name="copy" size={14} /> Copy</Button>
          {#if draft.revisionPath}<Button
              size="sm"
              variant="secondary"
              disabled={saving}
              onclick={change}
            >
              Revise with Uuli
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
          <Button size="sm" variant="quiet" disabled={printing} onclick={printDraft}>Print</Button>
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
