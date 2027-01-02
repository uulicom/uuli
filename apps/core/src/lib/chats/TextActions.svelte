<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { writeClipboard } from '#lib/ui/copy-selection.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { readAgain } from './store.svelte.ts';
  import { selectedPassage, explainPassage, type Target } from './passages.ts';
  import { DRAFT_CHARS } from '#lib/draft-cards.ts';

  let {
    chat,
    root,
    quote,
    explain,
    disabled,
    sending = false
  }: {
    chat?: string;
    sending?: boolean;
    root: HTMLElement;
    quote: (words: string, comment?: string) => void;
    explain: (prompt: string) => void;
    disabled: boolean;
  } = $props();
  let target = $state<Target | null>(null);
  let selected = $state(0);
  let toolbar = $state<HTMLElement>();
  let editor: HTMLDialogElement;
  let field: HTMLTextAreaElement;
  let comment = $state('');
  let words = $state('');
  let editing = $state<{ line: string }>();
  const saveInChat = $derived(chat && editing?.line);
  let error = $state('');
  let busy = $state(false);
  let copied = $state(false);
  let pos = $state({ x: 0, y: 0 });
  const passage = $derived(target?.choices[selected]?.text ?? '');

  // Keep the source visible when typing moves the browser selection into the input.
  $effect(() => {
    if (!target || target.trigger || typeof Highlight === 'undefined' || !CSS.highlights) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const mark = new Highlight(selection.getRangeAt(0).cloneRange());
    CSS.highlights.set('chat-passage', mark);
    return () => {
      if (CSS.highlights.get('chat-passage') === mark) CSS.highlights.delete('chat-passage');
    };
  });

  function dismiss(restore = false) {
    const handle = target?.trigger;
    target = null;
    if (restore) handle?.focus({ preventScroll: true });
  }
  export async function open(value: Target) {
    if (editing) return;
    comment = '';
    target = value;
    selected = 0;
    await tick();
    if (!toolbar || !target || target.rect !== value.rect) return;
    const rect = value.rect;
    const { width, height } = toolbar.getBoundingClientRect();
    const left = value.trigger ? rect.left : rect.left + (rect.width - width) / 2;
    const above = rect.top - height - 12;
    const top =
      above >= 8
        ? above
        : Math.max(8, Math.min(rect.bottom + 12, window.innerHeight - height - 12));
    pos = {
      x: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(top, window.innerHeight - height - 12))
    };
    toolbar.classList.toggle('below', above < 8);
    toolbar.style.setProperty(
      '--pointer',
      Math.max(14, Math.min(width - 24, rect.left + Math.min(rect.width / 2, 48) - pos.x)) + 'px'
    );
    if (value.trigger) toolbar.querySelector('button')?.focus({ preventScroll: true });
  }
  onMount(() => {
    let down = false;
    const inside = (event: Event) =>
      event.target instanceof Node && toolbar?.contains(event.target);
    function preserve(e: MouseEvent) {
      if (inside(e) && (e.target as Element).closest('button')) e.preventDefault();
    }
    function start(e: PointerEvent) {
      if (inside(e)) return;
      down = true;
      dismiss();
    }
    function selection() {
      if (down || editing || target?.trigger || toolbar?.contains(document.activeElement)) return;
      const chosen = selectedPassage(root, window.getSelection());
      if (chosen) void open(chosen);
      else if (!toolbar?.contains(document.activeElement)) dismiss();
    }
    function finish(e: PointerEvent) {
      down = false;
      if (!inside(e)) selection();
    }
    function reset() {
      down = false;
      dismiss();
    }
    function key(e: KeyboardEvent) {
      if (!target || e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        dismiss(true);
        return;
      }
      if (!toolbar) return;
      if (e.key === 'Tab' && !toolbar.contains(document.activeElement)) {
        e.preventDefault();
        toolbar.querySelector('button')?.focus({ preventScroll: true });
      }
      if (
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLSelectElement) &&
        ['ArrowLeft', 'ArrowRight'].includes(e.key) &&
        toolbar.contains(document.activeElement)
      ) {
        const items = Array.from(
          toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
        );
        const i = items.findIndex((b) => b === document.activeElement);
        e.preventDefault();
        items[(i + items.length + (e.key === 'ArrowLeft' ? -1 : 1)) % items.length]?.focus();
      }
    }
    function focus(e: FocusEvent) {
      if (target && !inside(e) && target.trigger !== e.target) dismiss();
    }
    const scroller = chat ? root.parentElement : root;
    document.addEventListener('mousedown', preserve, true);
    document.addEventListener('pointerdown', start, true);
    document.addEventListener('pointerup', finish, true);
    document.addEventListener('pointercancel', reset);
    document.addEventListener('selectionchange', selection);
    document.addEventListener('keydown', key);
    document.addEventListener('focusin', focus);
    window.addEventListener('blur', reset);
    window.addEventListener('resize', reset);
    scroller?.addEventListener('scroll', reset);
    return () => {
      document.removeEventListener('mousedown', preserve, true);
      document.removeEventListener('pointerdown', start, true);
      document.removeEventListener('pointerup', finish, true);
      document.removeEventListener('pointercancel', reset);
      document.removeEventListener('selectionchange', selection);
      document.removeEventListener('keydown', key);
      document.removeEventListener('focusin', focus);
      window.removeEventListener('blur', reset);
      window.removeEventListener('resize', reset);
      scroller?.removeEventListener('scroll', reset);
    };
  });
  async function copy(value: string, html?: string) {
    try {
      await writeClipboard(value, html);
      if (editing) copied = true;
      else toast('Copied');
    } catch {
      if (editing) error = 'Couldn’t copy. Select the text and copy it manually.';
      else toast('Couldn’t copy this text.');
    }
  }
  function use(action: 'copy' | 'quote' | 'explain' | 'edit') {
    if (!target || !passage.trim()) return;
    const { text, clipboardHtml } = target.choices[selected],
      line = target.line;
    dismiss(action === 'copy' || action === 'edit');
    window.getSelection()?.removeAllRanges();
    if (action === 'copy') void copy(text, clipboardHtml?.());
    else if (action === 'quote') quote(text, comment);
    else if (action === 'explain') explain(explainPassage(text));
    else {
      editing = { line };
      words = text;
      error = '';
      copied = false;
      editor.showModal();
      field.focus();
    }
  }
  async function save() {
    if (!editing || busy || !words.trim() || words.length > DRAFT_CHARS) return;
    if (!chat || !editing.line) {
      if (sending) return;
      quote(words);
      editor.close();
      return;
    }
    busy = true;
    error = '';
    const id = chat;
    try {
      const res = await fetch('/api/chats/' + id, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ saveExcerpt: { line: editing.line, text: words } })
      });
      if (!res.ok) {
        error =
          res.status === 409
            ? 'This answer is unavailable or has reached its saved copy limit.'
            : 'Couldn’t save your edit.';
        return;
      }
      editor.close();
      toast(
        (await readAgain(id))
          ? 'Edited copy saved in chat.'
          : 'Saved. Reopen this chat to see your edit.'
      );
    } catch {
      error = 'Couldn’t confirm the save. Your edit is still here.';
    } finally {
      busy = false;
    }
  }
</script>

{#if target}
  <div
    bind:this={toolbar}
    role="group"
    aria-label="Text actions"
    class="actions fixed z-[75] flex flex-wrap items-center gap-0.5 rounded-12 border border-border-control bg-surface-card p-1 pb-2.5 text-small text-content-primary shadow-xl"
    style:inset-inline-start={pos.x + 'px'}
    style:inset-block-start={pos.y + 'px'}
  >
    {#if target.choices.length > 1}
      <div
        role="group"
        aria-label="Apply to"
        class="flex items-center gap-0.5 border-e border-border-control pe-1"
      >
        {#each target.choices as choice, i}
          <button type="button" aria-pressed={selected === i} onclick={() => (selected = i)}>
            {choice.label}
          </button>
        {/each}
      </div>
    {/if}
    <button onclick={() => use('copy')}><Icon name="copy" size={15} />Copy</button>
    <button
      class="bg-accent-surface text-accent-label"
      disabled={sending}
      onclick={() => use('quote')}
    >
      <Icon name="quote" size={15} />Add to chat
    </button>
    <button
      {disabled}
      onclick={() => use('explain')}
      title="Send the passage to your AI for an explanation"
    >
      <Icon name="info" size={15} />Explain
    </button>
    <button onclick={() => use('edit')}><Icon name="pencil" size={15} />Edit</button>
    <div
      class="flex basis-full items-center rounded-10 bg-surface-inset ps-3 mt-1 focus-within:ring-1 focus-within:ring-accent-line"
    >
      <input
        class="min-w-0 flex-1 bg-transparent outline-none placeholder:text-content-muted"
        placeholder="Add an optional comment…"
        aria-label="Optional comment"
        disabled={sending}
        bind:value={comment}
        onkeydown={(event) => {
          if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            use('quote');
          }
        }}
      />
      <button
        aria-label="Add passage to chat"
        class="text-accent-label"
        disabled={sending}
        onclick={() => use('quote')}
      >
        ↵
      </button>
    </div>
  </div>
{/if}
<dialog
  bind:this={editor}
  aria-label="Edit a copy"
  class="m-auto rounded-16 border border-border-control bg-surface-card p-5 text-content-primary shadow-xl"
  oncancel={(e) => {
    if (busy) e.preventDefault();
  }}
  onclose={() => {
    editing = undefined;
    words = '';
  }}
>
  <h2 class="font-semibold">Edit a copy</h2>
  <p class="text-small text-content-muted mt-1 mb-3">
    The original stays unchanged. {saveInChat
      ? 'Saved copies become part of this chat’s context.'
      : chat
        ? 'Add the edited quote to your draft before sending.'
        : 'Add the edited quote to your team draft before sending.'}
  </p>
  <textarea
    bind:this={field}
    class="field copyable w-full resize-y text-reading"
    aria-label="Edited text"
    rows="9"
    bind:value={words}
    disabled={busy}
    oninput={() => {
      error = '';
      copied = false;
    }}></textarea>
  {#if error || words.length > DRAFT_CHARS}<p
      role="alert"
      class="text-small text-status-danger-label"
    >
      {error || 'Shorten this copy to ' + DRAFT_CHARS.toLocaleString() + ' characters to save it.'}
    </p>{/if}
  <div class="mt-4 flex flex-wrap justify-end gap-2">
    <Button variant="quiet" disabled={busy} onclick={() => editor.close()}>Cancel</Button>
    <Button variant="secondary" disabled={!words.trim()} onclick={() => copy(words)}>
      {copied ? 'Copied' : 'Copy'}
    </Button>
    <Button
      disabled={!words.trim() || words.length > DRAFT_CHARS || busy || sending}
      onclick={save}
    >
      {busy ? 'Saving…' : saveInChat ? 'Save to chat' : 'Add to chat'}
    </Button>
  </div>
</dialog>

<style>
  :global([data-answer-line]::highlight(chat-passage)),
  :global([data-answer-line] ::highlight(chat-passage)) {
    background-color: var(--color-accent-surface);
    color: var(--color-accent-label);
  }
  .actions {
    inline-size: 23rem;
    justify-content: space-between;
  }
  .actions::after {
    content: '';
    position: absolute;
    inset-inline-start: var(--pointer);
    inset-block-end: -7px;
    inline-size: 12px;
    block-size: 12px;
    background: inherit;
    border-inline-end: inherit;
    border-block-end: inherit;
    transform: rotate(45deg);
  }
  .actions:global(.below)::after {
    inset-block-start: -7px;
    transform: rotate(225deg);
  }
  [role='group'] {
    max-inline-size: calc(100vw - 16px);
  }
  [role='group'] button {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-block-size: 32px;
    padding-inline: 0.5rem;
    border-radius: 0.5rem;
  }
  [role='group'] button[aria-pressed='true'],
  [role='group'] button:hover,
  [role='group'] button:focus-visible {
    color: var(--color-accent-label);
    background: var(--color-accent-surface);
  }
  dialog {
    inline-size: min(36rem, calc(100vw - 32px));
    max-block-size: calc(100vh - 32px);
  }
  dialog::backdrop {
    background: color-mix(in srgb, var(--color-content-primary) 22%, transparent);
  }
</style>
