<script lang="ts">
  import { suggestedPreference } from '#lib/settings/preferences.ts';
  import { dateWords, isDay } from '@uuli/contract';
  import { platform } from '#lib/platform.svelte.ts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount, tick } from 'svelte';
  import { slide } from 'svelte/transition';
  import { askBeforeDelete, mayDelete, saysKept, type DeleteAsk } from '#lib/chats/delete.ts';
  import {
    answerAsking,
    chats,
    followAnswer,
    forgetNote,
    openChat,
    removeChat,
    send,
    sendNow,
    takeBackReaction,
    tryAgain,
    type Line
  } from '#lib/chats/store.svelte.ts';
  import { reportError } from '#lib/report-error.ts';
  import { MEANING } from '#lib/chats/reactions.ts';
  import {
    ACTIVITY_PAGE,
    activityRows,
    liveActivityRows,
    took,
    type ActivityRow
  } from '#lib/chats/progress.ts';
  import {
    doneButton,
    heldLink,
    lineActions,
    type DoneButton,
    type LineAction
  } from '#lib/chats/thread.ts';
  import { api, CORRECTION_NOT_SAVED, get, type Learned } from '#lib/api.ts';
  import { TOLD } from '#lib/cares/told-words.ts';
  import { itemSaves, saveItem } from '#lib/keepers/nudge.ts';
  import { NO_AI, NO_AI_LINE } from '#lib/no-ai.ts';
  import Button from '#lib/ui/Button.svelte';
  import LiveReadsAsk from '#lib/chats/LiveReadsAsk.svelte';
  import LiveWritesAsk from '#lib/chats/LiveWritesAsk.svelte';
  import ChangeCard from '#lib/chats/ChangeCard.svelte';
  import ReadAskCard from '#lib/chats/ReadAskCard.svelte';
  import { readAsksIn } from '#lib/chats/read-asks.ts';
  import WorkBar from '#lib/chats/WorkBar.svelte';
  import { work } from '#lib/chats/work.svelte.ts';
  import InstallCard from '#lib/chats/InstallCard.svelte';
  import PermitCard from '#lib/permits/PermitCard.svelte';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import { installs } from '#lib/chats/installs.svelte.ts';
  import RuleMade from '#lib/chats/RuleMade.svelte';
  import DraftCard from '#lib/chats/DraftCard.svelte';
  import { draftsIn, endsOnPiece, olderVersions } from '#lib/draft-cards.ts';
  import { QUICK_CHANGES } from '#lib/make/lines.ts';
  import CalendarCard from '#lib/chats/CalendarCard.svelte';
  import MoveTooCard from '#lib/chats/MoveTooCard.svelte';
  import TurnTraceLink from '#lib/chats/TurnTraceLink.svelte';
  import Asides from '#lib/chats/Asides.svelte';
  import ScamSteps from '#lib/chats/ScamSteps.svelte';
  import { scamStepsIn } from '#lib/chats/scam-steps.ts';
  import Chip from '#lib/ui/Chip.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import LinkLine from '#lib/ui/LinkLine.svelte';
  import StillRightChip from '#lib/truth/StillRightChip.svelte';
  import { askingQuestion, shortLabel } from '#lib/truth/asking.ts';
  import { land, ms, settle } from '#lib/ui/motion.ts';
  import { plainText, renderMarkdown } from '#lib/ui/markdown.ts';
  import { toast, toasts } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import { elevenVoice } from '#lib/voice/eleven.ts';
  import { Listener } from '#lib/voice/listen.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * One chat with Uuli. Many can be going at once: each line is sent on its own, and leaving a chat
   * while Uuli is answering never stops the answer. Your lines sit at the end in a bubble; Uuli's
   * answers are reading text, with what they took folded under them. Its steps show as they
   * happen, then the answer as the AI writes it. Uuli answers one
   * turn at a time: what you send while it answers waits under
   * the thinking line with Send now, and the shortcut (Command or Ctrl with Enter) sends it now,
   * into the answer being written.
   */
  const id = $derived(page.params.id ?? '');
  // This chat's tool asks show here, in the chat; the layer over the screen shows the rest.
  $effect(() => {
    const shown = id;
    permits.shownIn = shown;
    return () => {
      if (permits.shownIn === shown) permits.shownIn = null;
    };
  });
  const chat = $derived(chats.list.find((c) => c.id === id));
  const all = $derived(chats.lines[id] ?? []);
  /** The conversation so far; what waits for the next turn shows under the thinking line. */
  const lines = $derived(all.filter((l) => !l.queued));
  const queued = $derived(all.filter((l) => l.queued));
  const thinking = $derived(!!chats.thinking[id]);
  /**
   * What the answer being made is doing: its real steps as they happen, and the answer as the AI
   * writes it. Once the answer is in, the steps fold into one line under it.
   */
  const progress = $derived(thinking ? chats.progress[id] : undefined);
  const liveRows = $derived(liveActivityRows(progress?.steps ?? []));
  let earlierSteps = $state<Record<string, number>>({});
  const current = $derived(liveRows.at(-1));
  const tucked = $derived(
    lines.at(-1)?.role === 'you' &&
      !lines.at(-1)?.failed &&
      !permits.asks.some((a) => a.chat === id)
  );
  /** The clock for "so far", ticking while Uuli answers. */
  let clock = $state(0);
  /** The answers whose steps are open. */
  let trailOpen = $state<Record<string, boolean>>({});
  /** The chat whose answer was showing as it was written: that answer is already there, so it does not rise in. */
  const written = { chat: '' };

  let text = $state('');
  let scroller = $state<HTMLElement | undefined>();
  let box = $state<HTMLTextAreaElement | undefined>();
  let form = $state<HTMLFormElement | undefined>();
  /** Say answers out loud is hidden until its problems are fixed; the mic stays. */
  const SPEAKER_SHOWN = false;
  let speakAloud = $state(false);
  let listening = $state(false);
  let confirming = $state(false);
  /** What the first click on Delete read of what this chat taught that Uuli holds. */
  let ask = $state<DeleteAsk | null>(null);
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;
  let listener: Listener | null = null;
  let spoken = new Set<string>();
  /** The answer whose Copy was just pressed: its button says so for a moment. */
  let copied = $state('');
  let kept = $state('');
  let offer = $state<{ chat: string; words: string } | null>(null);
  let edit = $state('');
  let editingNote = $state(false);
  let noteBusy = $state(false);
  let requestNo = 0;
  async function offerNote(chat: string, words: string) {
    const seq = ++requestNo;
    offer = null;
    if (!suggestedPreference(words)) return;
    const choice = await get<{ learning: string }>('/api/settings').catch(() => null);
    if (seq !== requestNo || choice?.learning !== 'ask' || chat !== id) return;
    editingNote = false;
    edit = words;
    offer = { chat, words };
  }
  async function keepPreference(line: Line) {
    if (noteBusy || !edit.trim()) return;
    const before = offer;
    noteBusy = true;
    try {
      await remember({ ...line, text: edit.trim() }, 'note');
      if (before === offer && kept === 'note:' + line.id) offer = null;
    } finally {
      noteBusy = false;
    }
  }
  /** The answer whose "That's wrong" field is open, and what is typed in it. */
  let wrong = $state('');
  let truth = $state('');
  let saving = $state(false);
  /** Answers corrected since the chat opened: their row says so. */
  let corrected = $state<string[]>([]);
  /** The Mark done a correction brought, by answer, until it is pressed and saved. */
  let offers = $state<Record<string, DoneButton>>({});
  let marking = $state(false);
  /** False once the core says no AI is picked: the line under the box then says so. */
  let aiPicked = $state(true);
  /** "Show what each chat turn saw (debug)" from Settings: each answer offers its trace. */
  let debugOn = $state(false);
  /** Covered lines the user clicked open, by key: shown until the page is left. */
  /** "Still right" chips shown under a note before "and N more" (decision 9 of round 2). */
  const STILL_SHOWN = 3;
  /** Notes whose "Still right" chips the user opened in full, by note id. */
  let stillOpen = $state<Record<string, boolean>>({});

  onMount(() => {
    // A failed read keeps the usual line; an answer still says the no-AI line when it applies.
    api
      .aiPicked()
      .then((picked) => (aiPicked = picked))
      .catch(() => {});
    // A failed read leaves the debug link off: it is a developer's view, never the answer.
    get<{ on: boolean }>('/api/chat-debug')
      .then((j) => (debugOn = j.on))
      .catch(() => {});
  });

  // Lines that are simply here when a chat opens do not play in; later ones are news.
  $effect(() => {
    void id;
    return settle(700);
  });
  /**
   * A reaction that arrives while you watch is thought about for a moment first: a small, quiet
   * turning ring, then the emoji: one picked at once reads as no thought at all. Reactions already
   * there when the chat opens just show.
   */
  const THINK_MS = 1100;
  let seenReactions = new Set<string>();
  let openedAt = 0;
  let mulling = $state<Record<string, boolean>>({});
  $effect(() => {
    void id;
    seenReactions = new Set();
    openedAt = performance.now();
  });
  $effect(() => {
    for (const l of all) {
      const k = l.key ?? l.id;
      if (!l.reaction || seenReactions.has(k)) continue;
      seenReactions.add(k);
      if (performance.now() - openedAt < 900) continue;
      mulling[k] = true;
      setTimeout(() => delete mulling[k], THINK_MS);
    }
  });

  /** The newest answer when last looked, and in which chat: a new one there has landed. */
  let lastAnswer = { chat: '', id: '' };
  /** The answer that landed while you watched: it is the one spoken aloud. */
  let fresh = $state('');
  $effect(() => {
    const newest = lines.findLast((l) => l.role === 'uuli')?.id ?? '';
    if (lastAnswer.chat === id && newest && newest !== lastAnswer.id) {
      fresh = newest;
    }
    lastAnswer = { chat: id, id: newest };
  });

  // While Uuli answers, hear its steps.
  $effect(() => {
    if (!thinking || !id) return;
    return followAnswer(id);
  });
  $effect(() => {
    if (!thinking) return;
    clock = performance.now();
    const t = setInterval(() => (clock = performance.now()), 1000);
    return () => clearInterval(t);
  });
  $effect(() => {
    if (progress?.draft) written.chat = id;
  });
  // The answer as it is written stays in view, unless you have scrolled up to read.
  $effect(() => {
    void progress?.draft.length;
    void progress?.steps.length;
    const s = scroller;
    if (!s || s.scrollHeight - s.scrollTop - s.clientHeight > 120) return;
    void tick().then(() => s.scrollTo({ top: s.scrollHeight }));
  });

  /** An answer that was showing as it was written takes its place without rising in again. */
  function landFor(l: Line): number {
    if (written.chat === id && l.id === lines.findLast((x) => x.role === 'uuli')?.id) {
      written.chat = '';
      return 0;
    }
    return 380;
  }

  $effect(() => {
    const current = id;
    if (current) void openChat(current);
    return () => {
      if (chats.open === current) chats.open = null;
    };
  });

  // The box is ready the moment a chat opens.
  $effect(() => {
    void id;
    cancelConfirm();
    void tick().then(() => box?.focus());
  });

  // A toast sits above the message box, so it never covers what is being typed.
  $effect(() => {
    const el = form;
    if (!el) return;
    toasts.above = el;
    return () => {
      if (toasts.above === el) toasts.above = null;
    };
  });

  // Keep the newest line in view.
  $effect(() => {
    void all.length;
    void thinking;
    void tick().then(() =>
      scroller?.scrollTo({ top: scroller.scrollHeight, behavior: ms(1) ? 'smooth' : 'auto' })
    );
  });

  // The box grows with what is typed, up to about six lines.
  $effect(() => {
    void text;
    if (!box) return;
    box.style.blockSize = 'auto';
    box.style.blockSize = `${Math.min(box.scrollHeight, 152)}px`;
  });

  // Speak a new answer when asked to.
  $effect(() => {
    const last = lines.findLast((l) => l.role === 'uuli');
    if (!speakAloud || !last || last.id !== fresh || spoken.has(last.id)) return;
    spoken.add(last.id);
    void (async () => {
      // Spoken without its marks: no "hash hash" before a heading.
      const clip = await elevenVoice().prepare({
        id: last.id,
        kind: 'open',
        text: plainText(last.text)
      });
      if (!clip) return;
      await clip.play();
    })();
  });

  /** Sends what is typed. While Uuli answers it waits its turn, unless `now`. */
  function submit(q = text, now = false) {
    const t = q.trim();
    if (!t || !id) return;
    if (q === text) text = '';
    void offerNote(id, t);
    void send(id, t, now);
    box?.focus();
  }

  function typing(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    // Command or Ctrl with Enter sends now, into the answer being written.
    submit(text, e.metaKey || e.ctrlKey);
  }

  async function holdStart() {
    if (listening) return;
    listener = new Listener();
    try {
      await listener.start();
      listening = true;
    } catch {
      listener = null;
    }
  }

  async function holdEnd() {
    if (!listening || !listener) return;
    listening = false;
    const stopping = listener;
    listener = null;
    // A refused transcription has no line of its own in the chat, so it says so in a toast.
    const heard = await runSave(() => stopping.stop(), toast);
    if (heard?.value) void send(id, heard.value);
  }

  /** Holding Space or Enter on the mic is the same as holding the pointer down. */
  function micKey(e: KeyboardEvent, down: boolean) {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (down && !e.repeat) void holdStart();
    if (!down) void holdEnd();
  }

  async function remove() {
    if (!(await runSave(() => removeChat(id), toast))) return;
    await goto(chats.list[0] ? `/chats/${chats.list[0].id}` : '/home');
  }

  function cancelConfirm() {
    confirming = false;
    ask = null;
    clearTimeout(confirmTimer);
  }

  /**
   * The first click asks what the chat taught that Uuli holds; the second deletes once that
   * read has answered. Four seconds, or a click elsewhere, takes it back.
   */
  function askRemove() {
    if (confirming) {
      // Before cancelConfirm, which clears `ask`.
      if (!mayDelete(ask, id)) return;
      cancelConfirm();
      void remove();
      return;
    }
    confirming = true;
    confirmTimer = setTimeout(cancelConfirm, 4000);
    const chat = id;
    ask = { chat, answer: 'asking' };
    void askBeforeDelete(chat).then((a) => {
      if (ask?.chat === a.chat) ask = a;
    });
  }

  /**
   * Remember this on an answer, or on your own line Add to list or Keep as a note: you choose, and
   * nothing reads the words to choose for you. The button ticks once it is kept, and stays as it
   * was when Uuli kept it out or it did not save. Your own line counts as typed. Undo takes it back,
   * so the button reads as before again.
   */
  async function remember(
    line: { id: string; text: string; role: Line['role'] },
    kind: 'note' | 'item' = 'item'
  ) {
    const text = plainText(line.text).slice(0, 200);
    const typed = line.role === 'you';
    const saved = await saveItem(itemSaves.remember({ text, app: 'Uuli chat', typed, kind }), {
      // Runs after the save, before `kept` is set below, and again only after an Undo the core took.
      // The check leaves another line's tick alone when an older Undo lands.
      reload: () => {
        if (kept === `${kind}:${line.id}`) kept = '';
      },
      toast
    });
    if (saved?.undo) kept = `${kind}:${line.id}`;
  }

  async function copy(lineId: string, t: string) {
    await navigator.clipboard.writeText(t);
    copied = lineId;
    setTimeout(() => copied === lineId && (copied = ''), 1600);
  }

  /**
   * "That's wrong": the user's words go to Uuli, bound by what the answer cited. When the answer
   * cited one open item and the words say it is done, the row offers Mark done for it.
   */
  async function sayWrong(lineId: string) {
    const words = truth.trim();
    if (!words) return;
    saving = true;
    try {
      const button = doneButton(await api.correct({ message: lineId, action: 'answer', words }));
      if (button) offers[lineId] = button;
      corrected = [...corrected, lineId];
      wrong = '';
      truth = '';
    } catch {
      toast(CORRECTION_NOT_SAVED);
    } finally {
      saving = false;
    }
  }

  /** Closes the offered item with the list's own Done: its words, its Undo. */
  async function markDone(lineId: string, button: DoneButton) {
    const view = { reload: () => {}, toast, busy: (on: boolean) => (marking = on) };
    if (await saveItem(button.save, view)) delete offers[lineId];
  }

  /** The day a "tell me about my day" chat is about, when its context names one. */
  const day = $derived(chat?.context?.startsWith('day:') ? chat.context.slice(4) : '');
  const about = $derived(
    isDay(day)
      ? `About your day, ${dateWords(day)}`
      : `Uuli answers from what it knows about you, on this ${w.computer}.`
  );

  const SUGGEST =
    new Date().getHours() < 12
      ? ["What's on today?", 'What do I owe people?', "What's coming up this week?"]
      : ['Tell me about my day', 'What do I owe people?', "What's coming up this week?"];

  /** What your own line offers, quiet until hovered. */
  const OWN_LINE: LineAction[] = ['copy', 'note', 'remember'];
  const ICON_BTN = 'pressable flex size-8 shrink-0 items-center justify-center rounded-8';
  // "Uuli has not studied how you write" is said once a chat, under its first card written so.
  const firstUnstudied = $derived(
    lines.find((l) => l.role === 'uuli' && draftsIn(l.trail).some((d) => d.unstudied))?.id ?? null
  );
  // A piece a later answer wrote again folds to one line, so the newest version is the one in view.
  const older = $derived(olderVersions(lines));
  // One press asks for a change to the newest piece; it is sent as the person's own line.
  const quickChanges = $derived(!thinking && !queued.length && endsOnPiece(lines));
  const QUIET_ACTION =
    'text-content-muted hover:text-content-primary hover:bg-surface-card-hover text-small pressable flex h-7 items-center gap-1.5 rounded-8 px-2 font-medium';
</script>

<svelte:window
  onpointerdown={(e) => {
    if (confirming && !(e.target as Element | null)?.closest?.('[data-confirm-delete]'))
      cancelConfirm();
  }}
/>

{#snippet keepActions(l: Line, actions: LineAction[])}
  {#if actions.includes('copy')}
    <button type="button" class={QUIET_ACTION} onclick={() => copy(l.id, l.text)}>
      {#if copied === l.id}
        <span class="pop-in text-status-success-label flex">
          <Icon name="check" size={14} stroke={2.4} />
        </span>
        <span aria-live="polite">Copied</span>
      {:else}
        <Icon name="copy" size={14} /> Copy
      {/if}
    </button>
  {/if}
  {#if actions.includes('note')}
    <button type="button" class={QUIET_ACTION} onclick={() => remember(l, 'note')}>
      {#if kept === `note:${l.id}`}
        <span class="pop-in text-accent-label flex">
          <Icon name="check" size={14} stroke={2.4} />
        </span>
        Kept
      {:else}
        <Icon name="bookmark" size={14} /> Keep as a note
      {/if}
    </button>
  {/if}
  {#if actions.includes('remember')}
    <button type="button" class={QUIET_ACTION} onclick={() => remember(l)}>
      {#if kept === `item:${l.id}`}
        <span class="pop-in text-accent-label flex">
          <Icon name="check" size={14} stroke={2.4} />
        </span>
        {l.role === 'you' ? 'Added' : 'Remembered'}
      {:else}
        <Icon name={l.role === 'you' ? 'plus' : 'bookmark'} size={14} />
        {l.role === 'you' ? 'Add to list' : 'Remember this'}
      {/if}
    </button>
  {/if}
{/snippet}

{#snippet notedLines(l: Line)}
  <!-- What Uuli kept from your line: said quietly under it, with Undo. -->
  {#each l.noted ?? [] as n (n.id)}
    {#if n.calendar}
      <!-- A change to the calendar, with Undo, or one waiting for a Yes (2026-12-08). -->
      <CalendarCard chat={id} note={{ ...n, calendar: n.calendar }} spaced={!!l.reaction} />
    {:else if n.tool && n.waiting}
      <!-- "Move this too?" after a Yes moved an event: Move or Not now (2026-12-08). -->
      <MoveTooCard chat={id} line={l.id} note={n} spaced={!!l.reaction} />
    {:else if n.tool}
      <!-- A change a list tool made to Your list, said as it stands, with the user's own words it
        rests on and its Undo. -->
      <p
        class="text-caption bg-surface-card border-border-subtle ms-auto flex w-fit max-w-[92%] flex-wrap items-center gap-1.5 rounded-10 border px-2.5 py-1 {l.reaction
          ? 'mt-2'
          : ''}"
      >
        <span class="text-accent-label flex"><Icon name="check" size={12} stroke={2.2} /></span>
        <span class="text-content-muted">{n.where ?? 'Your list'}</span>
        <span aria-hidden="true" class="text-content-muted">·</span>
        <span class="text-content-primary">{n.text}</span>
        {#if n.because}
          <span class="text-content-muted">because you said: "{n.because}"</span>
        {/if}
        <span aria-hidden="true" class="text-content-muted">·</span>
        <button
          type="button"
          class="text-accent-label pressable rounded-4 hover:underline"
          aria-label="Undo: {n.text}"
          onclick={() => void forgetNote(id, l, n.id)}
        >
          Undo
        </button>
      </p>
    {:else}
      <p
        class="text-content-muted text-caption flex items-center justify-end gap-1.5 {l.reaction
          ? 'mt-2'
          : ''}"
      >
        <Icon name="check" size={12} stroke={2} />
        {#if n.forgot}
          <span>Forgot: {n.text}</span>
        {:else if n.replaced}
          <!-- A later word of theirs replaced it: never shown as still noted. -->
          <span>
            <span class="line-through">Noted: {n.text}</span> · Replaced by what you said later
          </span>
        {:else}
          <span>Noted: {n.text}</span>
        {/if}
        {#if n.items?.length}
          {@const title = n.items.length === 1 ? n.items[0].title : undefined}
          <!-- Names the item it closed, so a wrong one is plain to see. -->
          <span aria-hidden="true">·</span>
          <span>
            {n.items.length > 1
              ? `${n.items.length} done on your list`
              : title && !n.text.includes(title)
                ? `Done on your list: ${title}`
                : 'Done on your list'}
          </span>
        {/if}
        <span aria-hidden="true">·</span>
        <button
          type="button"
          class="text-accent-label pressable rounded-4 hover:underline"
          aria-label={n.forgot ? `Undo: Uuli remembers ${n.text}` : `Undo: Uuli forgets ${n.text}`}
          onclick={() => void forgetNote(id, l, n.id)}
        >
          Undo
        </button>
      </p>
    {/if}
    {#if n.asking?.options.length}
      {@const asking = n.asking}
      {@const said = askingQuestion(asking.options.map((o) => o.ref))}
      <!-- The note corrects something but named no line, so it asks which, never guessing by
           words: a question that says what picking does, then the few things near its words. -->
      <div
        class="text-caption flex flex-col items-end gap-1.5"
        role="group"
        aria-label={said.question}
      >
        <p class="text-content-secondary text-end">
          {said.question} <span class="text-content-muted">{said.does}</span>
        </p>
        <div class="flex flex-wrap items-center justify-end gap-1.5">
          {#each asking.options as o (o.ref)}
            <button
              type="button"
              class="border-border-control text-content-primary hover:bg-surface-card-hover pressable rounded-8 border px-2 py-0.5"
              title={o.label}
              onclick={() => void answerAsking(id, l, asking.claim, o.ref)}
            >
              {shortLabel(o.label)}
            </button>
          {/each}
          <button
            type="button"
            class="text-content-muted pressable rounded-4 hover:underline"
            onclick={() => void answerAsking(id, l, asking.claim, null)}
          >
            Neither, keep it as I said it
          </button>
        </div>
      </div>
    {:else if n.picked}
      <!-- What the pick did, so the answer is seen; the note's Undo above takes it back too. -->
      <p class="text-content-muted text-caption text-end" role="status">{n.picked}</p>
    {/if}
    {#if n.stillRight?.length}
      <!-- What else Uuli holds on the same things the note fixed, by id: the user's screen only. -->
      <!-- Three at most until they ask for the rest. -->
      {@const more = stillOpen[n.id] ? 0 : Math.max(0, n.stillRight.length - STILL_SHOWN)}
      <div class="flex flex-col items-end gap-1.5">
        {#each more ? n.stillRight.slice(0, STILL_SHOWN) : n.stillRight as s (s.claim)}
          <!-- Answered, the chip stays as a line saying what the answer did, with its Undo. A
               reload shows it no more: the core shows only those still asking. -->
          <StillRightChip still={s} class="max-w-[34rem]" />
        {/each}
        {#if more}
          <button
            type="button"
            class="text-content-muted text-caption pressable rounded-4 hover:underline"
            onclick={() => (stillOpen[n.id] = true)}
          >
            and {more} more
          </button>
        {/if}
      </div>
    {/if}
  {/each}
{/snippet}

{#snippet stepRow(s: ActivityRow, live: boolean)}
  <!-- One real step of an answer: done ones with a tick, the one under way turning. -->
  <li class="flex items-start gap-2" in:land={{ duration: live ? 200 : 0 }}>
    <span class="flex h-[1.4em] w-3.5 shrink-0 items-center justify-center" aria-hidden="true">
      {#if s.failures === s.count && s.end !== undefined}
        <Icon name="x" size={12} stroke={2.2} />
      {:else if live && s.end === undefined}
        <span
          class="border-accent/25 border-t-accent size-3 rounded-full border-[1.5px] motion-safe:animate-spin"
        ></span>
      {:else}
        <span class={live ? 'pop-in flex' : 'flex'}>
          <Icon name="check" size={12} stroke={2.2} />
        </span>
      {/if}
    </span>
    <span class="min-w-0">
      <span class={live && s.end === undefined ? 'text-content-primary' : ''}>
        {s.count > 1 && s.done && s.end !== undefined
          ? s.done[0].toUpperCase() + s.done.slice(1)
          : s.text}
      </span>
      {#if s.count > 1}<span
          class="text-content-muted whitespace-nowrap"
          aria-label={`${s.count} times`}
        >
          ×{s.count}
        </span>{/if}
      {#if s.count > 1 && s.failures}<span class="text-content-muted">
          · {s.failures} failed
        </span>{/if}
      {#if s.detail && s.count === 1}<span class="text-content-muted">{` · ${s.detail}`}</span>{/if}
      {#if !live && s.count === 1 && s.end !== undefined && s.end - s.at >= 1000}<span
          class="text-content-muted"
        >
          {` · ${took(s.end - s.at)}`}
        </span>{/if}
    </span>
  </li>
{/snippet}

{#snippet reaction(l: Line)}
  <!-- Uuli's reaction on your line, picked on this computer. It sits on the bubble's
       starting corner like a friend's reaction; clicking it takes it back, and Uuli learns. -->
  {#if l.reaction && mulling[l.key ?? l.id]}
    <!-- Deciding: a small, thin, muted ring that turns, in the same spot the reaction lands. Typing
         dots would draw the eye more than the reaction does. -->
    <span
      class="pop-in bg-surface-card border-border-subtle absolute -start-4 -bottom-4 grid size-7 place-items-center rounded-full border"
      role="status"
      aria-label="Uuli is thinking about a reaction"
    >
      <span
        class="border-content-muted/25 border-t-content-muted size-3 rounded-full border-[1.5px] motion-safe:animate-spin"
      ></span>
    </span>
  {:else if l.reaction}
    <button
      type="button"
      class="slap-in pressable bg-surface-card border-border-subtle hover:bg-surface-card-hover text-body absolute -start-4 -bottom-4 grid h-7 min-w-7 place-items-center rounded-full border px-1.5 leading-none shadow-sm"
      aria-label="Uuli reacted {l.reaction}, {MEANING[l.reaction] ?? ''}. Take it back"
      title="Uuli: {MEANING[l.reaction] ?? l.reaction}. Click to take it back."
      onclick={() => void takeBackReaction(id, l)}
    >
      {l.reaction}
    </button>
  {/if}
{/snippet}

<main class="flex h-full flex-col">
  <!-- The window's drag strip covers the top 40px, so the header's controls start below it. -->
  <header class="border-border-subtle flex items-center gap-3 border-b px-6 pt-10 pb-3 md:px-9">
    <div class="min-w-0 flex-1">
      <!-- A private chat's real title shows only here; lists show "Private chat, <day>". -->
      <h1 class="text-heading font-display flex items-center gap-2 font-semibold">
        <span class="truncate">{chats.titles[id] || chat?.title || 'New chat'}</span>
        {#if chat?.private}
          <span
            class="text-content-muted shrink-0"
            role="img"
            aria-label="Private: your lists show it as {chat.title}"
            title="Private: your lists show it as {chat.title}"
          >
            <Icon name="lock" size={15} />
          </span>
        {/if}
      </h1>
      {#if confirming && saysKept(ask, id)}
        <p class="text-content-secondary text-small" role="status">
          What Uuli learned from it stays on What matters, under {TOLD.heading}.
        </p>
      {:else}
        <p class="text-content-muted text-small truncate">{about}</p>
      {/if}
    </div>
    <div class="flex shrink-0 items-center gap-1">
      {#if SPEAKER_SHOWN}
        <button
          type="button"
          class="{ICON_BTN} {speakAloud
            ? 'bg-accent-surface text-accent-label'
            : 'text-content-muted hover:text-content-primary hover:bg-surface-card-hover'}"
          aria-pressed={speakAloud}
          aria-label="Say answers out loud"
          title="Say answers out loud"
          onclick={() => (speakAloud = !speakAloud)}
        >
          <Icon name={speakAloud ? 'speaker' : 'speaker-off'} size={17} />
        </button>
      {/if}
      {#if confirming}
        <button
          type="button"
          data-confirm-delete
          aria-busy={ask?.answer === 'asking'}
          class="bg-status-danger-surface text-status-danger-label pressable pop-in text-small flex h-8 shrink-0 items-center gap-1.5 rounded-8 px-2.5 font-semibold"
          onclick={askRemove}
        >
          <Icon name="trash" size={15} />
          Delete chat?
        </button>
      {:else}
        <button
          type="button"
          data-confirm-delete
          class="{ICON_BTN} text-content-muted hover:text-status-danger-label hover:bg-status-danger-surface"
          aria-label="Delete chat"
          title="Delete chat"
          onclick={askRemove}
        >
          <Icon name="trash" size={17} />
        </button>
      {/if}
    </div>
  </header>

  <div bind:this={scroller} class="min-h-0 flex-1 overflow-y-auto px-6 py-6 md:px-9">
    <div class="@container mx-auto flex min-h-full max-w-[44rem] flex-col gap-5">
      {#each lines as l, li (l.key ?? l.id)}
        <!-- One line that cannot be shown never takes the chat with it: it shows plainly, and the
             error goes to the server's log. -->
        <svelte:boundary onerror={(e) => reportError(e, 'a chat line')}>
          {#if l.role === 'you'}
            <div
              class="group ms-auto flex max-w-[85%] flex-col items-end gap-1"
              in:land={{ duration: 200 }}
            >
              <div class="relative">
                <p
                  class="copyable bg-surface-inset text-reading rounded-14 rounded-ee-4 px-3.5 py-2 break-words whitespace-pre-wrap"
                >
                  <span class="sr-only">You: </span>{l.text}
                </p>
                {@render reaction(l)}
              </div>
              {@render notedLines(l)}
              {#if offer?.chat === id && !l.failed && l.text === offer.words && !l.noted?.length && lines.findLast((x) => x.role === 'you') === l && kept !== 'note:' + l.id}
                <div class="card text-small mt-1 grid gap-2 p-3">
                  <div class="font-semibold">Remember this preference?</div>
                  {#if editingNote}
                    <input
                      class="field w-full px-2 py-1"
                      aria-label="Note to remember"
                      maxlength={200}
                      bind:value={edit}
                    />
                  {:else}<p class="text-content-secondary">{edit}</p>{/if}
                  <p class="text-content-muted">
                    Saved notes can inform answers to connected AI apps.
                  </p>
                  <div class="flex gap-4">
                    <button
                      class="text-accent-label"
                      disabled={noteBusy || !edit.trim()}
                      onclick={() => keepPreference(l)}
                    >
                      Save note
                    </button>
                    {#if !editingNote}<button
                        disabled={noteBusy}
                        onclick={() => (editingNote = true)}
                      >
                        Edit
                      </button>{/if}
                    <button disabled={noteBusy} onclick={() => (offer = null)}>Skip</button>
                  </div>
                </div>
              {/if}
              <!-- Copy and Remember this on your own line too, quiet until hovered. Under a reaction
                 the row starts below the badge, which hangs past a short bubble; a Noted line
                 already clears it. -->
              <div
                class="ease-out-soft hide-until-hover relative -me-2 flex items-center gap-0.5 transition-opacity duration-(--motion-fast) group-focus-within:opacity-100 group-hover:opacity-100 {l.reaction &&
                !l.noted?.length
                  ? 'mt-3'
                  : ''}"
              >
                {@render keepActions(l, OWN_LINE)}
              </div>
            </div>
            {#if l.failed}
              <p class="text-status-danger-label text-small ms-auto -mt-3.5" role="status">
                {l.failed}
              </p>
            {/if}
          {:else}
            {@const held = heldLink(l.held)}
            {@const actions = lineActions(l)}
            <article
              class="group flex flex-col gap-2"
              aria-label="Uuli's answer"
              in:land={{ duration: landFor(l) }}
            >
              {#if l.text === NO_AI}
                <p class="text-reading"><LinkLine line={NO_AI_LINE} /></p>
              {:else}
                <!-- Uuli's own words, then each piece the AI wrote to send, a card with its own Copy. -->
                {#if l.text.trim()}
                  <div class="markdown text-reading copyable break-words">
                    {@html renderMarkdown(l.text)}
                  </div>
                {/if}
                {#each draftsIn(l.trail) as draft (draft.n)}
                  <DraftCard
                    {draft}
                    chat={id}
                    line={l.id}
                    offerStudy={l.id === firstUnstudied}
                    older={older.has(`${l.id}:${draft.n}`)}
                  />
                {/each}
                {#if l.trail?.asides?.length}
                  <!-- Uuli's own lines about the answer: beside it, never written into it. -->
                  <Asides asides={l.trail.asides} />
                {/if}
                {#if l.failed && l.id === lines.at(-1)?.id && !thinking}
                  <!-- The turn went wrong: the same lines answered again, nothing kept twice. -->
                  <div class="-ms-2">
                    <button
                      type="button"
                      class={QUIET_ACTION}
                      onclick={() => void tryAgain(id, l.id)}
                    >
                      <Icon name="refresh" size={14} /> Try again
                    </button>
                  </div>
                {/if}
              {/if}
              {#if l.trail?.steps.length}
                <!-- What the answer took, folded into one quiet line; it opens to the steps. -->
                <div>
                  <button
                    type="button"
                    class="text-content-muted hover:text-content-secondary text-caption pressable -ms-1 flex items-center gap-1 rounded-4 px-1"
                    aria-expanded={!!trailOpen[l.id]}
                    onclick={() => (trailOpen[l.id] = !trailOpen[l.id])}
                  >
                    <span
                      class="ease-out-soft flex transition-transform duration-(--motion-fast) {trailOpen[
                        l.id
                      ]
                        ? 'rotate-90'
                        : ''}"
                    >
                      <Icon name="chevron-right" size={12} stroke={2} />
                    </span>
                    {l.trail.summary} · {took(l.trail.ms)}
                  </button>
                  {#if trailOpen[l.id]}
                    {@const rows = activityRows(l.trail.steps)}
                    {@const end = rows.length - (earlierSteps[l.id] ?? 0)}
                    <ol
                      class="text-content-secondary text-caption ms-1 mt-1.5 flex flex-col gap-1 ps-4"
                      transition:slide={{ duration: ms(200) }}
                    >
                      {#each rows.slice(Math.max(0, end - ACTIVITY_PAGE), end) as s (s.key)}
                        {@render stepRow(s, false)}
                      {/each}
                    </ol>
                    {#if l.trail.pages?.length}
                      <details class="ms-5 text-caption">
                        <summary>Page details</summary>
                        {#each l.trail.pages as visit}
                          <p>
                            {visit.host ?? 'Page'} · {visit.outcome === 'cached'
                              ? 'Read from this Mac'
                              : visit.outcome === 'fetched'
                                ? 'Fetched from site'
                                : 'Unavailable'}
                          </p>
                        {/each}
                      </details>
                    {/if}
                    {#if rows.length > ACTIVITY_PAGE}
                      <div class="text-content-muted text-caption mt-1 flex gap-3 ps-5">
                        <button
                          type="button"
                          class="hover:underline disabled:opacity-40"
                          disabled={end <= ACTIVITY_PAGE}
                          onclick={() =>
                            (earlierSteps[l.id] = (earlierSteps[l.id] ?? 0) + ACTIVITY_PAGE)}
                        >
                          Earlier activity
                        </button>
                        <button
                          type="button"
                          class="hover:underline disabled:opacity-40"
                          disabled={end === rows.length}
                          onclick={() =>
                            (earlierSteps[l.id] = (earlierSteps[l.id] ?? 0) - ACTIVITY_PAGE)}
                        >
                          Later activity
                        </button>
                      </div>
                    {/if}
                  {/if}
                </div>
              {/if}
              {#if debugOn}
                <TurnTraceLink chat={id} message={l.id} />
              {/if}
              {#if l.rules?.length}
                <RuleMade rules={l.rules} />
              {/if}
              <!-- After acting on a scam: the urgent steps, each one tap onto the list. -->
              {#if scamStepsIn(l.trail)}
                {@const scamOffer = scamStepsIn(l.trail)!}
                <ScamSteps offer={scamOffer} />
              {/if}
              <!-- A folder this answer could not read, with one press to add it (2026-12-10). -->
              {#if readAsksIn(l.trail).length}
                <ReadAskCard asks={readAsksIn(l.trail)} chat={id} answer={l.id} />
              {/if}
              <!-- What this answer changed on the Mac, with Apply or Undo (2026-12-07). -->
              {#each work.setsFor(id, l.id) as set (set.id)}
                <ChangeCard {set} chat={id} />
              {/each}
              <!-- A tool this answer asked to install, with Install or Uninstall (2026-12-07). -->
              {#each installs.for(id, l.id) as item (item.id)}
                <InstallCard {item} chat={id} />
              {/each}
              {#if held}
                <p class="text-content-muted text-caption">
                  {#if typeof held === 'string'}{held}{:else}<LinkLine line={held} />{/if}
                </p>
              {/if}
              <!-- `lineActions` says what each line offers: a failed line, the no-AI line among them, has no row.
                 The row stays in view while its field is open or once it says the answer was corrected. -->
              {#if actions.length}
                <div
                  class="ease-out-soft -ms-2 flex items-center gap-0.5 transition-opacity duration-(--motion-fast) group-focus-within:opacity-100 group-hover:opacity-100 {wrong ===
                    l.id || corrected.includes(l.id)
                    ? 'opacity-100'
                    : 'hide-until-hover'}"
                >
                  {@render keepActions(l, actions)}
                  {#if corrected.includes(l.id)}
                    <span class="text-content-muted text-small px-2" aria-live="polite">
                      Uuli will remember you said this.
                    </span>
                    {#if offers[l.id]}
                      <button
                        type="button"
                        class="{QUIET_ACTION} min-w-0"
                        disabled={marking}
                        onclick={() => void markDone(l.id, offers[l.id])}
                      >
                        <Icon name="check" size={14} />
                        <span class="truncate">{offers[l.id].label}</span>
                      </button>
                    {/if}
                  {:else if actions.includes('wrong')}
                    <button
                      type="button"
                      class={QUIET_ACTION}
                      aria-expanded={wrong === l.id}
                      onclick={() => {
                        wrong = wrong === l.id ? '' : l.id;
                        truth = '';
                      }}
                    >
                      <Icon name="pencil" size={14} /> That's wrong
                    </button>
                  {/if}
                </div>
              {/if}
              {#if wrong === l.id}
                <form
                  class="flex gap-2"
                  onsubmit={(e) => {
                    e.preventDefault();
                    void sayWrong(l.id);
                  }}
                >
                  <!-- svelte-ignore a11y_autofocus -- the field opens because the user asked to type into it -->
                  <input
                    bind:value={truth}
                    autofocus
                    disabled={saving}
                    placeholder="What's true?"
                    aria-label="What's true?"
                    onkeydown={(e) => e.key === 'Escape' && (wrong = '')}
                    class="field text-body h-7 min-w-0 flex-1 px-3"
                  />
                  <Button size="sm" type="submit" busy={saving} disabled={!truth.trim()}>
                    Save
                  </Button>
                  <Button variant="quiet" size="sm" onclick={() => (wrong = '')}>Cancel</Button>
                </form>
              {/if}
            </article>
          {/if}
          {#snippet failed()}
            <p
              class="text-reading break-words whitespace-pre-wrap {l.role === 'you'
                ? 'bg-surface-inset rounded-14 ms-auto max-w-[85%] px-3.5 py-2'
                : ''}"
            >
              {l.text}
            </p>
          {/snippet}
        </svelte:boundary>
      {:else}
        {#if !thinking}
          <div
            class="settle-in m-auto flex max-w-[30rem] flex-col items-center gap-4 py-6 text-center"
          >
            <div>
              <h2 class="text-heading font-semibold">What's on your mind?</h2>
              <p class="text-content-muted text-body mt-1">
                Ask anything, or think out loud. Uuli answers from what it knows on this {w.computer}.
              </p>
            </div>
            <div class="flex flex-wrap justify-center gap-1.5">
              {#each SUGGEST as s (s)}
                <Chip onclick={() => submit(s)}>{s}</Chip>
              {/each}
            </div>
          </div>
        {/if}
      {/each}
      {#each permits.asks.filter((a) => a.chat === id) as ask (ask.id)}
        <div class="max-w-[85%]" in:land={{ duration: 200 }}>
          <PermitCard {ask} />
        </div>
      {/each}
      {#if thinking}
        {#if progress?.steps.length}
          <!-- What Uuli is really doing: each step as it happens, then the answer as the AI writes
               it. Screen readers hear the step under way, not every word. -->
          <div class:tucked class="flex flex-col gap-3" in:land={{ duration: 200 }}>
            <ol class="text-content-secondary text-small flex flex-col gap-1">
              {#each liveRows as s (s.key)}
                {@render stepRow(s, true)}
              {/each}
            </ol>
            <p class="sr-only" role="status">{current?.text ?? ''}</p>
            {#if progress.draft}
              <div class="markdown text-reading break-words" aria-hidden="true">
                {@html renderMarkdown(progress.draft)}
              </div>
            {/if}
            <p class="text-content-muted text-caption" aria-hidden="true">
              {took(progress.ms + Math.max(0, clock - progress.heard))} so far. You can open another chat
              meanwhile.
            </p>
          </div>
        {:else}
          <div
            class:tucked
            class="text-content-secondary text-small flex items-center gap-2.5"
            role="status"
            in:land={{ duration: 200 }}
          >
            <span class="flex gap-1" aria-hidden="true">
              {#each [0, 1, 2] as d (d)}
                <span
                  class="think-dot bg-accent size-1.5 rounded-full"
                  style:animation-delay="{d * 160}ms"
                ></span>
              {/each}
            </span>
            Uuli is thinking. You can open another chat meanwhile.
          </div>
        {/if}
      {/if}
      {#each queued as l (l.key ?? l.id)}
        <div class="ms-auto flex max-w-[85%] flex-col items-end gap-1" in:land={{ duration: 200 }}>
          <div class="relative">
            <p
              class="copyable bg-surface-inset text-reading text-content-secondary rounded-14 rounded-ee-4 px-3.5 py-2 break-words whitespace-pre-wrap"
            >
              <span class="sr-only">You, waiting for this answer: </span>{l.text}
            </p>
            {@render reaction(l)}
          </div>
          <p class="text-content-muted text-caption flex items-center gap-1.5">
            Sends after this answer
            <span aria-hidden="true">·</span>
            <button
              type="button"
              class="text-accent-label pressable rounded-4 hover:underline"
              aria-keyshortcuts={platform.shortcut.aria('Enter')}
              title="Add it to the answer Uuli is writing"
              onclick={() => void sendNow(id)}
            >
              Send now
            </button>
          </p>
        </div>
      {/each}
    </div>
  </div>

  <div class="px-6 pt-1 pb-3 md:px-9">
    <LiveReadsAsk />
    <LiveWritesAsk />
    <!-- Reads the work again whenever an answer starts or lands, so its Apply shows with it. -->
    <WorkBar chat={id} answers={lines.length * 2 + (thinking ? 1 : 0)} />
    {#if quickChanges}
      <div
        class="settle-in mx-auto mb-2 flex w-full max-w-[44rem] flex-wrap gap-2"
        role="group"
        aria-label="Change the piece"
      >
        {#each QUICK_CHANGES as change (change)}
          <Chip onclick={() => submit(change)}>{change}</Chip>
        {/each}
      </div>
    {/if}
    <form
      bind:this={form}
      class="field focus-within:border-accent-line mx-auto flex w-full max-w-[44rem] items-end gap-1.5 rounded-14 py-1.5 ps-4 pe-1.5 focus-within:shadow-[0_0_0_3px_var(--color-accent-surface)]"
      onsubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <!-- The form shows the focus ring for its textarea, so the textarea's own outline is off. -->
      <textarea
        bind:this={box}
        bind:value={text}
        rows="1"
        placeholder={listening ? 'Listening…' : 'Message Uuli'}
        aria-label="Message Uuli"
        class="copyable text-reading placeholder:text-content-muted min-w-0 flex-1 resize-none self-center bg-transparent py-1.5 outline-none"
        onkeydown={typing}></textarea>
      <button
        type="button"
        class="pressable flex size-9 shrink-0 items-center justify-center rounded-10 {listening
          ? 'bg-accent-surface text-accent-label shadow-[0_0_0_4px_var(--color-accent-surface)]'
          : 'text-content-muted hover:text-content-primary hover:bg-surface-card-hover'}"
        aria-label={listening ? 'Listening. Let go to send.' : 'Hold to talk'}
        title="Hold to talk"
        aria-pressed={listening}
        onpointerdown={holdStart}
        onpointerup={holdEnd}
        onpointerleave={holdEnd}
        onkeydown={(e) => micKey(e, true)}
        onkeyup={(e) => micKey(e, false)}
        onblur={holdEnd}
      >
        <Icon name="mic" size={18} />
      </button>
      <!-- One filled button in view: while "What's true?" is open, its Save is the filled one. -->
      <Button
        type="submit"
        variant={wrong ? 'quiet' : 'primary'}
        class="size-9! px-0! disabled:scale-90 disabled:opacity-30!"
        disabled={!text.trim()}
        aria-label={thinking ? 'Send after this answer' : 'Send'}
        title={thinking ? 'Send after this answer' : 'Send'}
      >
        <Icon name="send" size={17} stroke={2} />
      </Button>
    </form>
    <p class="text-content-muted text-caption mx-auto mt-2 max-w-[44rem] text-center">
      {#if thinking}
        Uuli is answering. Enter sends your message after this answer; {platform.shortcut.label(
          'Enter'
        )} adds it to this one.
      {:else if !aiPicked}
        <LinkLine line={NO_AI_LINE} />
      {:else}
        Answers come from your own AI, with what Uuli knows on this {w.computer}.
      {/if}
    </p>
  </div>
</main>

<style>
  .tucked {
    margin-block-start: -1rem;
  }
  /* On a wide chat the activity can sit beside the bubble's hover actions. Keep the draft full width. */
  @container (min-width: 38rem) {
    .tucked {
      margin-block-start: -2.25rem;
    }
    .tucked > ol,
    .tucked[role='status'] {
      margin-inline-end: 21rem;
      overflow-wrap: anywhere;
    }
  }
</style>
