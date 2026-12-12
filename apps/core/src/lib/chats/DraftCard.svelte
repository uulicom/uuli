<script lang="ts">
  // One draft under a chat answer, as a card of its own: who it is for, the words with their line
  // breaks, and a Copy that takes only them, so nothing Uuli says to the user goes out with it.
  // The card is the AI's `draft` call (`lib/draft-cards.ts`). A draft is never held: the AI leaves
  // a rule's topic out by meaning, and the line under the answer says what it left out.
  // Decisions: docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md,
  // docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md.
  import { DRAFT_CHARS, type ChatDraft } from '#lib/draft-cards.ts';
  import { readAgain } from './store.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import VoiceFeedback from './VoiceFeedback.svelte';
  import { renderMarkdown } from '#lib/ui/markdown.ts';

  let {
    draft,
    chat,
    line,
    offerStudy = false,
    older = false
  }: {
    draft: ChatDraft;
    chat: string;
    line: string;
    /** Say once in a chat that Uuli has not studied how they write, with the way to turn it on. */
    offerStudy?: boolean;
    /** A later answer wrote this piece again: it rests as one line until opened. */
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
  let editing = $state(false);
  let original = $state('');
  let words = $state('');
  let busy = $state(false);
  let issue = $state('');

  function edit() {
    original = draft.text;
    words = original;
    issue = '';
    editing = true;
  }

  async function keep() {
    busy = true;
    issue = '';
    try {
      const response = await fetch('/api/chats/' + chat, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ editDraft: { line, n: draft.n, previous: original, text: words } })
      });
      if (!response.ok) {
        issue =
          response.status === 409
            ? 'The draft changed. Reopen it to edit the latest version.'
            : 'Could not save your edit.';
        return;
      }
      await readAgain(chat);
      editing = false;
    } catch {
      issue = 'Could not save your edit.';
    } finally {
      busy = false;
    }
  }

  async function copy() {
    // The words as the AI wrote them, line breaks and all.
    await navigator.clipboard.writeText(draft.text);
    copied = true;
    setTimeout(() => (copied = false), 1600);
  }
</script>

{#if older && !opened}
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
  <section class="card flex flex-col gap-1.5 px-3.5 pt-2.5 pb-2" aria-label={heading}>
    <p class="text-content-muted text-caption flex items-center justify-between gap-3 font-medium">
      {heading}{older ? ', earlier version' : ''}
      {#if older}
        <button
          type="button"
          class="pressable hover:text-content-primary"
          onclick={() => (opened = false)}
        >
          Hide
        </button>
      {/if}
    </p>
    <!-- renderMarkdown escapes everything first, so a draft can never run HTML. -->
    {#if editing}
      <textarea
        class="field min-h-32"
        aria-label="Draft text"
        maxlength={DRAFT_CHARS}
        bind:value={words}></textarea>
      <div class="flex gap-3">
        <button disabled={busy || !words.trim()} onclick={keep}>Save edit</button><button
          disabled={busy}
          onclick={() => (editing = false)}
        >
          Cancel
        </button>
      </div>
      {#if issue}<p role="alert">{issue}</p>{/if}
    {:else}
      <div class="markdown text-reading copyable break-words">
        {@html renderMarkdown(draft.text)}
      </div>
      <div class="-ms-2 flex flex-wrap">
        <button
          type="button"
          class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover text-small pressable flex h-7 items-center gap-1.5 rounded-8 px-2 font-medium"
          onclick={() => void copy()}
        >
          <Icon name={copied ? 'check' : 'copy'} size={14} />
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" class="pressable text-small px-2" onclick={edit}>Edit</button>
        <VoiceFeedback />
      </div>
    {/if}
    {#if draft.before}
      <p class="text-content-muted text-caption">{draft.before}</p>
    {/if}
    {#if offerStudy && draft.unstudied}
      <p class="text-content-muted text-caption">
        Uuli has not studied how you write. <a class="underline" href="/settings#writing">
          Set up writing
        </a>
      </p>
    {/if}
  </section>
{/if}
