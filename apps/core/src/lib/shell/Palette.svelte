<script lang="ts">
  import { goto } from '$app/navigation';
  import { tick } from 'svelte';
  import { fade, fly, scale } from 'svelte/transition';
  import { chats, startChat } from '#lib/chats/store.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { FIND_HEADING, findable, type FindAnswer, type FindHit, type FindKind } from './find.ts';
  import { findSettings, sectionFor } from '../settings/catalog.ts';
  import { PLACES } from './places.ts';
  import { palette } from './palette.svelte.ts';
  import { asksAQuestion, findQuestion, heldWords, shortWhen } from './palette-words.ts';
  import { setWatch, watch } from './watch.svelte.ts';

  /**
   * Ask or jump (Command K): one box that finds as you type, takes you to any screen or chat by
   * name, or starts a chat with whatever you typed. The fastest way to anything, without leaving
   * the keyboard. It must feel instant: it opens in about a tenth of a second from just above its
   * resting place, and one highlight slides between rows under the arrow keys (rows are all 36 px).
   *
   * What it finds comes from `/api/find`, on this Mac: files, pages, messages, mail, list items,
   * people and Memory, grouped. A list item, a person or a Memory line opens its place in Uuli; a
   * file, a page, a message or a mail opens a preview here, with Show in Finder for a file and the
   * page's own link, opened in the browser only by a click. "Ask Uuli" is always the last row.
   */
  interface Result {
    id: string;
    icon: IconName;
    label: string;
    hint?: string;
    /** A date beside the hint. */
    when?: string;
    /** The heading of the group this row starts. */
    heading?: string;
    /** Pressing it opens a preview in the box, so the box stays open. */
    stays?: true;
    run: () => void | Promise<unknown>;
  }

  const ICON: Record<FindKind, IconName> = {
    file: 'file',
    page: 'globe',
    message: 'message',
    mail: 'mail',
    item: 'list',
    person: 'people',
    memory: 'memory'
  };

  /** How long typing rests before the box searches. */
  const REST_MS = 90;

  let text = $state('');
  let at = $state(0);
  /** The arrow keys or the pointer moved the highlight since the words last changed. */
  let moved = $state(false);
  let input = $state<HTMLInputElement | undefined>();
  let found = $state.raw<FindAnswer | null>(null);
  /** A file, page, message or mail opened in the box. */
  let preview = $state.raw<FindHit | null>(null);
  let previewBox = $state<HTMLElement | undefined>();
  let listBox = $state<HTMLElement | undefined>();

  // Search as you type, after a short rest; an answer that arrives after newer words is dropped.
  $effect(() => {
    const q = text.trim();
    if (!palette.open || !findable(q)) {
      found = null;
      return;
    }
    const ctl = new AbortController();
    const wait = setTimeout(async () => {
      const r = await fetch(`/api/find?q=${encodeURIComponent(q)}`, { signal: ctl.signal }).catch(
        () => null
      );
      if (!r?.ok || ctl.signal.aborted) return;
      const answer = (await r.json().catch(() => null)) as FindAnswer | null;
      if (answer && !ctl.signal.aborted) found = answer;
    }, REST_MS);
    return () => {
      clearTimeout(wait);
      ctl.abort();
    };
  });

  /** One found thing as a row. */
  function hitRow(h: FindHit, heading?: string): Result {
    return {
      id: `${h.kind}-${h.id}`,
      icon: ICON[h.kind],
      label: h.title,
      hint: h.hint,
      when: h.at ? shortWhen(h.at) : undefined,
      heading,
      ...(h.href ? {} : { stays: true as const }),
      run: () => openHit(h)
    };
  }

  const results = $derived.by<Result[]>(() => {
    const q = text.trim().toLowerCase();
    const has = (s: string) => !q || s.toLowerCase().includes(q);
    const out: Result[] = [];
    for (const p of PLACES)
      if (has(p.label) || p.words.some(has))
        out.push({
          id: p.href,
          icon: p.icon,
          label: p.label,
          hint: 'Go to',
          run: () => goto(p.href)
        });
    if (q.length >= 3)
      for (const item of findSettings(
        q,
        import.meta.env.DEV,
        platform.os,
        platform.macDesktop
      ).slice(0, 3)) {
        out.push({
          id: 'setting-' + item.id,
          icon: sectionFor(item.section)[2],
          label: item.title,
          hint: 'Settings',
          run: () => goto('/settings#' + item.id)
        });
      }
    if (!q)
      out.push({
        id: 'new',
        icon: 'plus',
        label: 'New chat',
        hint: platform.shortcut.label('N'),
        run: () => startChat('')
      });
    const v = watch.view;
    if (v?.on && !v.paused && has('take a breather pause'))
      out.push({
        id: 'breather',
        icon: 'pause',
        label: 'Take a breather for 30 minutes',
        run: () => {
          return setWatch({ action: 'pause', minutes: 30 });
        }
      });
    if (v?.paused && has("i'm back resume"))
      out.push({
        id: 'back',
        icon: 'play',
        label: "I'm back: note my day again",
        run: () => {
          return setWatch({ action: 'resume' });
        }
      });
    // An archived chat is tucked away: it shows only when what was typed finds it. A chat is found
    // by its title or by what was said in it; a private one keeps its neutral title, with the line
    // that matched beside it.
    const answered = q && found?.q.trim().toLowerCase() === q ? found : null;
    const saidIn = new Map((answered?.chats ?? []).map((c) => [c.id, c.snippet]));
    const chatRows: Result[] = [];
    for (const c of chats.list)
      if (
        q ? has(c.title) || saidIn.has(c.id) : !c.archived_at && out.length + chatRows.length < 12
      )
        chatRows.push({
          id: c.id,
          icon: c.archived_at ? 'archive' : 'chat',
          label: c.title || 'New chat',
          hint:
            (c.private || !has(c.title) ? saidIn.get(c.id) : null) ??
            (c.archived_at ? 'Archived chat' : 'Chat'),
          run: () => goto(`/chats/${c.id}`)
        });
    const shownChats = q ? chatRows.slice(0, 5) : chatRows;
    let chatsIn = false;
    const placeChats = () => {
      if (chatsIn) return;
      chatsIn = true;
      shownChats.forEach((r, i) => out.push(i === 0 && q ? { ...r, heading: 'Chats' } : r));
    };
    // What was found, group by group; chats sit after people, before Memory.
    for (const g of answered?.groups ?? []) {
      if (g.kind === 'memory') placeChats();
      g.hits.forEach((h, i) => out.push(hitRow(h, i === 0 ? FIND_HEADING[g.kind] : undefined)));
    }
    placeChats();
    if (q)
      out.push({
        id: 'ask',
        icon: 'sparkle',
        label: `Ask Uuli: “${text.trim()}”`,
        hint: 'New chat',
        run: () => startChat(text.trim())
      });
    return out;
  });

  /** Where the highlight rests: on "Ask Uuli" for a question, else on the first row. */
  const restAt = $derived(asksAQuestion(text) ? Math.max(0, results.length - 1) : 0);

  $effect(() => {
    void text;
    moved = false;
    preview = null;
  });

  $effect(() => {
    if (!moved) at = restAt;
  });

  $effect(() => {
    if (palette.open) {
      text = '';
      found = null;
      preview = null;
      void tick().then(() => input?.focus());
    }
  });

  // The highlight sits under the row it marks: a group's heading moves the rows below it down.
  let top = $state(0);
  $effect(() => {
    const r = results[at];
    if (!r || !listBox) return;
    void tick().then(() => {
      const el = listBox?.querySelector<HTMLElement>(`[data-row="${CSS.escape(r.id)}"]`);
      if (!el) return;
      top = el.offsetTop;
      el.scrollIntoView({ block: 'nearest' });
    });
  });

  function close() {
    palette.open = false;
  }

  function pick(r: Result | undefined) {
    if (!r) return;
    if (!r.stays) close();
    void r.run();
  }

  /** A list item, a person or a Memory line goes to its place; the rest open a preview here. */
  async function openHit(h: FindHit) {
    if (h.href) return goto(h.href);
    preview = h;
    await tick();
    previewBox?.querySelector<HTMLElement>('[data-acts] :is(button, a)')?.focus();
  }

  function back() {
    preview = null;
    void tick().then(() => input?.focus());
  }

  async function showInFinder(file: string) {
    const r = await fetch('/api/find/finder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file })
    }).catch(() => null);
    const said = r?.ok ? ((await r.json()) as { ok: boolean; said?: string }) : null;
    if (said?.ok) close();
    else toast(said?.said ?? `${platform.words.fileManager} did not open.`);
  }

  function askAbout(h: FindHit) {
    close();
    void startChat(findQuestion(h));
  }

  function key(e: KeyboardEvent) {
    if (preview) {
      if (e.key === 'Escape') {
        e.preventDefault();
        back();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moved = true;
      at = (at + 1) % Math.max(1, results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moved = true;
      at = (at - 1 + results.length) % Math.max(1, results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(results[at]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }

  const heldLine = $derived(found ? heldWords(found.held) : null);
</script>

{#if palette.open}
  <div
    class="fixed inset-0 z-[60] flex items-start justify-center px-4 pt-[14vh]"
    transition:fade={{ duration: ms(120) }}
  >
    <button
      type="button"
      class="bg-surface-window/70 absolute inset-0 cursor-default"
      aria-label="Close"
      tabindex="-1"
      onclick={close}
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Ask Uuli, find something, or jump to a screen"
      tabindex="-1"
      class="bg-surface-card border-border-control shadow-3 relative flex w-full max-w-[40rem] flex-col overflow-hidden rounded-16 border"
      in:fly={{ y: -8, duration: ms(140) }}
      out:scale={{ start: 0.98, duration: ms(90) }}
      onkeydown={(e) => {
        // Escape on a preview's button goes back to what was found.
        if (preview && e.key === 'Escape' && e.target !== input) key(e);
      }}
    >
      <div class="border-border-subtle flex items-center gap-3 border-b px-4">
        <Icon name="search" class="text-content-muted" />
        <input
          bind:this={input}
          bind:value={text}
          role="combobox"
          aria-expanded={!preview}
          aria-controls="palette-results"
          aria-activedescendant={!preview && results[at] ? `palette-${results[at].id}` : undefined}
          aria-label="Ask Uuli, find something, or jump to a screen"
          placeholder="Find, ask, or jump to a screen"
          class="text-reading placeholder:text-content-muted h-13 min-w-0 flex-1 bg-transparent outline-none"
          onkeydown={key}
        />
        <kbd
          class="text-content-muted text-caption border-border-subtle rounded-6 border px-1.5 py-0.5"
        >
          esc
        </kbd>
      </div>
      {#if preview}
        {@const p = preview}
        <div bind:this={previewBox} class="flex max-h-[26rem] flex-col gap-3 overflow-y-auto p-4">
          <div class="flex items-center gap-2">
            <Button variant="quiet" size="sm" onclick={back}>
              <Icon name="chevron-right" size={14} class="rotate-180 rtl:rotate-0" />
              Back
            </Button>
            <span class="text-content-muted text-caption">{FIND_HEADING[p.kind]}</span>
          </div>
          <div class="flex flex-col gap-1">
            <h2 class="text-body text-content-primary font-semibold break-words">{p.title}</h2>
            {#if p.hint || p.at}
              <p class="text-content-muted text-small">
                {[p.hint, p.at ? shortWhen(p.at) : null].filter(Boolean).join(' · ')}
              </p>
            {/if}
            {#if p.where}
              <p class="text-content-secondary text-small break-all">{p.where}</p>
            {/if}
            {#if p.url}
              <p class="text-content-secondary text-small break-all">{p.url}</p>
            {/if}
          </div>
          {#if p.text && p.text !== p.title}
            <p
              class="bg-surface-inset text-content-secondary text-small rounded-10 px-3 py-2.5 whitespace-pre-wrap"
            >
              {p.text}
            </p>
          {/if}
          <div data-acts class="flex flex-wrap items-center gap-2">
            {#if p.file}
              {@const file = p.file}
              <Button variant="secondary" size="sm" onclick={() => showInFinder(file)}>
                <Icon name="folder" size={14} />
                Show in {platform.words.fileManager}
              </Button>
            {/if}
            {#if p.url}
              <a
                href={p.url}
                target="_blank"
                rel="noopener noreferrer"
                class="pressable border-border-control text-action-secondary-label hover:bg-surface-card-hover hover:border-border-strong text-small inline-flex h-7 items-center gap-1.5 rounded-8 border px-2.5 font-medium"
              >
                <Icon name="external" size={14} />
                Open the page
              </a>
            {/if}
            <Button variant="quiet" size="sm" onclick={() => askAbout(p)}>
              <Icon name="sparkle" size={14} />
              Ask Uuli about it
            </Button>
          </div>
        </div>
      {:else}
        <ul
          id="palette-results"
          role="listbox"
          bind:this={listBox}
          class="relative flex max-h-[26rem] flex-col overflow-y-auto p-1.5"
        >
          {#if results.length}
            <li
              role="presentation"
              class="bg-surface-card-hover ease-out-soft pointer-events-none absolute inset-x-1.5 top-0 h-9 rounded-8 transition-[translate] duration-[calc(var(--motion-fast)*0.6)]"
              style:translate="0 {top}px"
              aria-hidden="true"
            ></li>
          {/if}
          {#each results as r, i (r.id)}
            {#if r.heading}
              <li
                role="presentation"
                class="text-content-muted text-caption shrink-0 px-2.5 pt-2.5 pb-1 font-medium"
              >
                {r.heading}
              </li>
            {/if}
            <li
              id="palette-{r.id}"
              data-row={r.id}
              role="option"
              aria-selected={i === at}
              class="text-body relative flex h-9 shrink-0 cursor-default items-center gap-3 rounded-8 px-2.5 {i ===
              at
                ? 'text-content-primary'
                : 'text-content-secondary'}"
              onpointermove={() => {
                if (at !== i) moved = true;
                at = i;
              }}
              onclick={() => pick(r)}
              onkeydown={key}
            >
              <Icon name={r.icon} size={16} class={i === at ? 'text-accent-label' : ''} />
              <span class="min-w-0 flex-1 truncate">{r.label}</span>
              {#if r.hint}
                <span class="text-content-muted text-caption max-w-[11rem] shrink-0 truncate">
                  {r.hint}
                </span>
              {/if}
              {#if r.when}
                <span class="text-content-muted text-caption shrink-0 tabular-nums">{r.when}</span>
              {/if}
            </li>
          {:else}
            <li class="text-content-muted text-small px-2.5 py-3">Nothing by that name.</li>
          {/each}
          {#if heldLine}
            <li role="presentation" class="text-content-muted text-caption px-2.5 pt-2 pb-1">
              {heldLine}
            </li>
          {/if}
        </ul>
      {/if}
    </div>
  </div>
{/if}
