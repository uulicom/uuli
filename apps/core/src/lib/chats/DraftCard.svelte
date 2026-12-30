<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import { tick } from 'svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  // One draft under a chat answer, as a card of its own: who it is for, the words with their line
  // breaks, and a Copy that takes only them, so nothing Uuli says to the user goes out with it.
  // The card is the AI's `draft` call (`lib/draft-cards.ts`). A draft is never held: the AI leaves
  // a rule's topic out by meaning, and the line under the answer says what it left out.
  // Decisions: docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md,
  // docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md.
  import { DRAFT_CHARS, draftSlot, type ChatDraft } from '#lib/draft-cards.ts';
  import { readAgain, noteCard } from './store.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import VoiceFeedback from './VoiceFeedback.svelte';
  import { renderMarkdown } from '#lib/ui/markdown.ts';

  let {
    draft,
    chat,
    line,
    inFile = false,
    older = false
  }: {
    draft: ChatDraft;
    chat: string;
    line: string;
    /** A later answer wrote this piece again: it rests as one line until opened. */
    inFile?: boolean;
    older?: boolean;
  } = $props();

  let opened = $state(false);
  const firstLine = $derived(draft.text.trim().split('\n')[0]);

  const KIND: Record<ChatDraft['as'], string> = {
    text: 'Text',
    email: 'Email',
    note: 'Note',
    post: 'Post'
  };
  const heading = $derived(
    draft.to ? `${KIND[draft.as]} to ${draft.to}` : `${KIND[draft.as]} for you`
  );

  let copied = $state(false);
  const slot = $derived(draftSlot(chat, line, draft.n));
  const local = $derived(unfinished(slot));
  const words = $derived(local.entry?.body ?? draft.text);
  let preview = $state(false);
  let busy = $state(false);
  let issue = $state('');

  let behind = $state(false);
  const conflict = $derived(
    !!local.entry && local.entry.original !== draft.text && words !== draft.text
  );

  $effect(() => {
    if (!busy && !behind && local.entry?.body === draft.text) local.clear();
  });

  // A refresh never resubmits an edit or replaces different local words.
  async function refreshDraft() {
    if (busy) return;
    busy = true;
    const saving = local;
    const version = saving.entry;
    behind = !(await readAgain(chat));
    await tick();
    if (!behind && version && saving.entry === version && version.body === draft.text)
      saving.clear();
    issue = behind ? 'Could not refresh the draft. Your edits are still here.' : '';
    busy = false;
  }

  async function keep() {
    if (busy || behind || conflict || !local.entry || !words.trim()) return;
    const original = local.entry?.original ?? draft.text;
    const saving = local;
    const version = saving.entry;
    busy = true;
    issue = '';
    try {
      const response = await fetch('/api/chats/' + chat, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ editDraft: { line, n: draft.n, previous: original, text: words } })
      });
      if (!response.ok) {
        behind = response.status === 409 || response.status >= 500;
        issue = behind
          ? 'Refresh the draft to check the saved version. Your edits are still here.'
          : 'Could not save your edit.';
        return;
      }
      if (!(await readAgain(chat))) {
        behind = true;
        issue = 'Edits saved in chat. Refresh to see the saved version.';
        return;
      }
      if (saving.entry === version) saving.clear();
      toast('Edits saved in chat.');
    } catch {
      behind = true;
      issue = 'Could not confirm your edit. Refresh to check the saved version.';
    } finally {
      busy = false;
    }
  }

  let copying = $state(false);
  async function copy() {
    if (copying) return;
    copying = true;
    try {
      await navigator.clipboard.writeText(words);
    } catch {
      issue = 'Couldn’t copy the draft. Select the text and copy it yourself.';
      return;
    } finally {
      copying = false;
    }
    copied = true;
    setTimeout(() => (copied = false), 1600);
  }
</script>

{#if inFile && !opened && !local.entry}
  <div class="text-small flex flex-wrap items-center gap-3">
    <button
      type="button"
      class="pressable flex items-center gap-1.5 font-semibold"
      disabled={copying}
      onclick={copy}
    >
      <Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Copied' : 'Copy draft'}
    </button>
    <button type="button" class="pressable font-semibold" onclick={() => (opened = true)}>
      Edit draft in chat
    </button>
    <VoiceFeedback
      onsaved={() => void noteCard(chat, line, 'feedback')}
      slot={'feedback:' + chat + ':' + line + ':' + draft.n}
    />
  </div>
  {#if issue}<p class="text-status-danger-label text-small" role="alert">{issue}</p>{/if}
  {#if draft.before}<p class="text-content-muted text-caption">{draft.before}</p>{/if}
{:else if older && !opened && !local.entry}
  <button
    type="button"
    class="card text-content-muted hover:text-content-secondary hover:bg-surface-card-hover text-small pressable flex w-full items-center gap-3 px-3.5 py-2 text-start"
    aria-expanded="false"
    onclick={() => (opened = true)}
  >
    <span class="min-w-0 flex-1 truncate">Earlier version · {firstLine}</span>
    <span class="shrink-0 font-medium">Show</span>
  </button>
{:else}
  <ActionCard
    busy={busy || copying}
    icon="pencil"
    label={older ? 'Earlier draft' : 'Draft'}
    title={heading}
  >
    {#if inFile}
      <p class="text-small text-content-secondary">
        Editing this draft won’t change the file below.
      </p>
    {/if}
    {#snippet headerEnd()}
      {#if older || inFile}<Button variant="quiet" size="sm" onclick={() => (opened = false)}>
          Hide
        </Button>{/if}
    {/snippet}
    {#if preview}
      <div class="action-detail markdown text-reading copyable break-words">
        {@html renderMarkdown(words)}
      </div>
    {:else}
      <textarea
        class="action-detail field copyable text-reading min-h-28 max-h-96 w-full resize-y [field-sizing:content]"
        aria-label="Draft text"
        rows="5"
        maxlength={DRAFT_CHARS}
        disabled={busy}
        readonly={behind || conflict}
        value={words}
        oninput={(e) => {
          issue = '';
          copied = false;
          local.edit(e.currentTarget.value, draft.text);
        }}></textarea>
    {/if}
    <div class="action-footer">
      {#if behind}
        <Button size="sm" variant="primary" type="button" disabled={busy} onclick={refreshDraft}>
          Refresh card
        </Button>
      {:else if local.entry && !conflict && words !== draft.text}
        <Button
          size="sm"
          variant="primary"
          type="button"
          disabled={busy || !words.trim()}
          onclick={keep}
        >
          {busy ? 'Saving…' : 'Save edits in chat'}
        </Button>
      {/if}
      <Button
        size="sm"
        variant="secondary"
        type="button"
        disabled={!words.trim() || copying}
        onclick={copy}
      >
        <Icon name={copied ? 'check' : 'copy'} size={14} />
        {copied ? 'Copied' : 'Copy draft'}
      </Button>
      <Button size="sm" variant="secondary" type="button" onclick={() => (preview = !preview)}>
        {preview ? 'Back to draft' : 'Preview'}
      </Button>
      {#if local.entry && !behind && words !== draft.text}
        <Button
          size="sm"
          variant="quiet"
          type="button"
          disabled={busy}
          onclick={() => {
            local.clear();
            issue = '';
          }}
        >
          Discard edits
        </Button>
      {/if}
      <VoiceFeedback
        onsaved={() => void noteCard(chat, line, 'feedback')}
        slot={'feedback:' + chat + ':' + line + ':' + draft.n}
      />
    </div>
    {#if conflict && !behind}
      <p class="text-status-caution-label text-small" role="alert">
        The saved draft changed. Copy your edits before discarding them to use the saved version.
      </p>
      <details class="text-small">
        <summary>Saved version</summary>
        <p class="whitespace-pre-wrap">{draft.text}</p>
      </details>
    {/if}
    {#if issue}<p class="text-status-danger-label text-small" role="alert">{issue}</p>{/if}
    {#if draft.before}
      <p class="text-content-muted text-caption">{draft.before}</p>
    {/if}
  </ActionCard>
{/if}
