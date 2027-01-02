<script lang="ts">
  import { messageSpelling } from '#lib/settings/spelling.svelte.ts';
  import Logo from '#lib/brand/Logo.svelte';

  import { onMount } from 'svelte';
  import { rememberFromPanel } from '#lib/keepers/remember.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { pasteNote, pasteThroughCore, pasteThroughShell } from './paste.ts';

  /**
   * The floating panel (docs/decisions/2026-11-19_uuli-in-other-apps-pastes-never-sends.md):
   * Uuli over any app. The shell opens it
   * with what it saw in the app the user was in (in the address's fragment, which never reaches
   * a server log): the app, its window, and the selected text.
   */
  interface Ctx {
    app?: string;
    bundle?: string;
    window?: string;
    selection?: string;
    field?: string;
  }

  /** The note when the core refuses and says nothing of its own. */
  const DID_NOT_WORK = 'That did not work. Try again.';

  let ctx = $state<Ctx>({});
  let instruction = $state('');
  let result = $state('');
  let mode = $state<'draft' | 'explain' | 'ask' | null>(null);
  let note = $state('');
  /** Whether the note is good news (it gets a tick) or something that did not work. */
  let noteGood = $state(true);
  /** Which button is working, so that one shows it. */
  let doing = $state<'draft' | 'explain' | 'ask' | 'insert' | 'remember' | null>(null);
  const busy = $derived(doing !== null);
  let showContext = $state(false);
  let selection = new AbortController();

  function readHash() {
    // The shell can reuse the open panel. An answer for the old selection
    // must never appear in the next app, even after a late response.
    selection.abort();
    selection = new AbortController();
    doing = null;
    showContext = false;
    const raw = new URLSearchParams(location.hash.slice(1)).get('c');
    try {
      ctx = raw
        ? (JSON.parse(
            decodeURIComponent(escape(atob(raw.replace(/-/g, '+').replace(/_/g, '/'))))
          ) as Ctx)
        : {};
    } catch {
      ctx = {};
    }
    result = '';
    note = '';
    mode = null;
    instruction = '';
  }

  onMount(() => {
    readHash();
    window.addEventListener('hashchange', readHash);
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') window.close();
    };
    window.addEventListener('keydown', esc);
    return () => {
      selection.abort();
      window.removeEventListener('hashchange', readHash);
      window.removeEventListener('keydown', esc);
    };
  });

  // A draft or an explanation is only ever about what the user selected; the core refuses one
  // asked with nothing selected, so these only keep the buttons honest.
  const subject = $derived(ctx.selection ?? '');
  const canDraft = $derived(!!ctx.selection);

  async function go(m: 'draft' | 'explain' | 'ask') {
    if (busy || (m === 'ask' && !instruction.trim())) return;
    showContext = false;
    mode = m;
    const { signal } = selection;
    doing = m;
    note = '';
    result = '';
    const r = await fetch('/api/overlay', {
      signal,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: m,
        context: ctx,
        instruction: instruction.trim() || undefined
      })
    }).catch(() => null);
    const j = (await r?.json().catch(() => null)) as {
      text?: string;
      error?: string;
      note?: string;
    } | null;
    if (signal.aborted) return;
    doing = null;
    // A refusal shows its error, never an empty draft.
    if (!r?.ok || j?.error || !j?.text) {
      note = j?.error ?? DID_NOT_WORK;
      noteGood = false;
    } else {
      result = j.text;
      // What a rule of theirs left out of the draft, or a line to check before sending it.
      if (j.note) {
        note = j.note;
        noteGood = false;
      }
    }
  }

  async function insert() {
    if (busy || !ctx.bundle || !result) return;
    const { signal } = selection;
    doing = 'insert';
    const answer =
      platform.os === 'win32'
        ? await pasteThroughShell(result)
        : await pasteThroughCore({ bundle: ctx.bundle, text: result });
    if (signal.aborted) return;
    doing = null;
    ({ ok: noteGood, note } = pasteNote(answer, platform.os, ctx.app ?? 'the app'));
  }

  async function remember() {
    if (busy) return;
    const { signal } = selection;
    doing = 'remember';
    const r = await rememberFromPanel({ instruction, subject, app: ctx.app });
    if (signal.aborted) return;
    doing = null;
    if (!r) return;
    noteGood = r.ok;
    if (!r.ok) {
      note = r.message;
      return;
    }
    note = 'Uuli will remember that. It is on your list.';
  }

  async function copy() {
    const { signal } = selection;
    try {
      await navigator.clipboard.writeText(result);
      if (signal.aborted) return;
      noteGood = true;
      note = 'Copied.';
    } catch {
      if (signal.aborted) return;
      noteGood = false;
      note = 'Couldn’t copy. Select the draft to copy it manually.';
    }
  }
</script>

<!--
  The panel over another app: what you were looking at, one line for what you want, three things
  to do with it, and the draft to read before it goes in. Once there is a draft, "Put it in" is
  the one filled button.
-->
<main class="flex h-full flex-col gap-3 overflow-y-auto px-4 pt-9 pb-4">
  <header class="settle-in flex items-center gap-3">
    <Logo width={48} label="" />
    <div class="min-w-0 flex-1">
      <h1 class="text-heading truncate font-bold" title={ctx.app}>
        Uuli{ctx.app ? ` in ${ctx.app}` : ''}
      </h1>
      <p class="text-content-muted text-caption truncate">
        {ctx.window || 'Ask about what you were looking at'}
      </p>
    </div>
    <kbd
      class="text-content-muted text-caption border-border-subtle rounded-6 border px-1.5 py-0.5 font-sans"
      title="Escape closes the panel"
    >
      esc
    </kbd>
  </header>

  {#if subject}
    <button
      type="button"
      class="bg-surface-inset hover:bg-surface-card-hover text-small in-turn rounded-12 rounded-ss-4 px-3 py-2 text-start transition-colors duration-(--motion-fast)"
      style:--i="1"
      onclick={() => (showContext = !showContext)}
      aria-expanded={showContext}
      title={showContext ? 'Show less' : 'Show all of it'}
    >
      <span class="text-content-muted text-caption block font-medium">You selected</span>
      <span
        class="text-body wrap-anywhere {showContext
          ? 'block max-h-[24dvh] overflow-y-auto whitespace-pre-wrap'
          : 'line-clamp-3'}"
      >
        {subject}
      </span>
    </button>
  {:else}
    <p class="text-content-muted text-small in-turn" style:--i="1">
      Select some text before calling Uuli, and it can draft a reply or explain it.
    </p>
  {/if}

  <form
    class="in-turn"
    style:--i="2"
    onsubmit={(e) => {
      e.preventDefault();
      if (!busy) void go(canDraft ? 'draft' : 'ask');
    }}
  >
    <!-- svelte-ignore a11y_autofocus -- the panel exists to take a line; focus lands where the user types -->
    <input
      bind:value={instruction}
      autofocus
      placeholder={subject ? 'What do you want to say? (optional)' : 'Ask Uuli anything'}
      aria-label="What you want"
      class="field text-body h-10 w-full px-3"
    />
  </form>

  <div class="in-turn grid gap-1.5 {canDraft ? 'grid-cols-3' : 'grid-cols-2'}" style:--i="3">
    {#if canDraft}
      <Button
        variant={result && mode === 'draft' ? 'secondary' : 'primary'}
        disabled={(busy && doing !== 'draft') || !canDraft}
        busy={doing === 'draft'}
        class="text-small! px-2!"
        onclick={() => go('draft')}
      >
        {result && mode === 'draft' ? 'Draft again' : 'Draft a reply'}
      </Button>
      <Button
        variant="secondary"
        disabled={(busy && doing !== 'explain') || !subject}
        busy={doing === 'explain'}
        class="text-small! px-2!"
        onclick={() => go('explain')}
      >
        Explain this
      </Button>
    {:else}
      <Button
        disabled={busy || !instruction.trim()}
        busy={doing === 'ask'}
        class="text-small! px-2!"
        onclick={() => go('ask')}
      >
        Ask Uuli
      </Button>
    {/if}
    <Button
      variant="secondary"
      disabled={busy || (!subject && !instruction.trim())}
      busy={doing === 'remember'}
      class="text-small! px-2!"
      onclick={remember}
    >
      Remember this
    </Button>
  </div>

  {#if busy && mode && doing !== 'insert' && doing !== 'remember'}
    <p class="text-content-secondary text-small settle-in flex items-center gap-2" role="status">
      <span class="flex gap-0.5" aria-hidden="true">
        {#each [0, 1, 2] as d (d)}
          <span
            class="think-dot bg-accent size-1.5 rounded-full"
            style:animation-delay="{d * 160}ms"
          ></span>
        {/each}
      </span>
      {mode === 'draft'
        ? 'Writing it as you would…'
        : mode === 'explain'
          ? 'Reading it…'
          : 'Thinking…'}
    </p>
  {/if}

  {#if result}
    <div class="speak-in flex min-h-28 flex-1 flex-col gap-2">
      {#if mode === 'draft'}
        <textarea
          {...messageSpelling()}
          bind:value={result}
          aria-label="The draft"
          class="field text-body arrive min-h-0 flex-1 resize-none px-3 py-2"></textarea>
        <div class="flex gap-1.5">
          <Button
            class="text-small! min-w-0 flex-1"
            disabled={(busy && doing !== 'insert') || !ctx.bundle || !platform.can('panel-paste')}
            busy={doing === 'insert'}
            title={platform.why('panel-paste') ??
              'Pastes the draft into the text box. Uuli never sends it.'}
            onclick={insert}
          >
            <span class="truncate">Put it in {ctx.app ?? 'the app'}</span>
          </Button>
          <Button variant="secondary" class="text-small!" onclick={copy}>
            <Icon name="copy" size={14} /> Copy
          </Button>
        </div>
        <Unavailable feature="panel-paste" />
      {:else}
        <p
          class="copyable card text-reading min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5 whitespace-pre-wrap wrap-anywhere"
        >
          {result}
        </p>
      {/if}
    </div>
  {/if}

  <div aria-live="polite">
    {#if note}
      {#key note}
        <p
          class="text-small settle-in flex items-start gap-1.5 {noteGood
            ? 'text-content-secondary'
            : 'text-status-danger-label'}"
        >
          {#if noteGood}
            <Icon
              name="check"
              size={14}
              stroke={2.4}
              class="text-status-success-label pop-in mt-0.5"
            />
          {/if}
          {note}
        </p>
      {/key}
    {/if}
  </div>
</main>
