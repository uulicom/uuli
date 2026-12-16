<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { onMount, tick } from 'svelte';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import type { MakeIdea } from '#lib/ideas/ideas.ts';
  import { ago } from '#lib/keepers/types.ts';
  import { NO_AI_LINE } from '#lib/no-ai.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import LinkLine from '#lib/ui/LinkLine.svelte';
  import { settle } from '#lib/ui/motion.ts';
  import {
    STARTERS,
    keptWhere,
    onList,
    pieceLine,
    replyAsk,
    replyWhere,
    repliesShown,
    type ChatPiece,
    type KeptPiece,
    type Replyable
  } from './lines.ts';

  /**
   * Make something's front door. One box: whatever is typed opens a chat, where the piece comes
   * back as a card and every next line changes it. Under it, the replies someone is waiting for,
   * each one press from a chat that drafts it. Beside it, the pieces still in a chat and the
   * pieces kept as files. No mode is picked: the chat's AI reads what was asked.
   */
  let {
    idea,
    replies,
    pieces,
    kept,
    local,
    aiPicked = true
  }: {
    idea?: MakeIdea;
    replies: Replyable[];
    pieces: ChatPiece[];
    kept: KeptPiece[];
    /** Whether kept pieces go to Uuli's own folder; null until the server says. */
    local: boolean | null;
    aiPicked?: boolean;
  } = $props();

  const shown = $derived(repliesShown(replies));
  const where = $derived(keptWhere(local, platform.words));

  const composer = unfinished('make');
  let box = $state<HTMLTextAreaElement>();
  let starting = $state(false);
  let opening = $state<string>();
  onMount(() => {
    settle();
    if (idea) void make(idea.ask, idea.context);
    else box?.focus();
  });

  async function make(example?: string, context?: string) {
    const line = (example ?? composer.text).trim();
    if (!line || starting) return;
    opening = context ? line : undefined;
    starting = true;
    try {
      await startChat(line, context, example === undefined ? 'make' : undefined);
    } finally {
      opening = undefined;
      starting = false;
    }
  }

  /** A starter writes the opening of the ask; the person finishes it. */
  async function begin(stem: string) {
    composer.text = stem + composer.text;
    await tick();
    box?.focus();
    box?.setSelectionRange(stem.length, stem.length);
  }

  function typing(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void make();
  }
</script>

<div class="grid items-start gap-x-10 gap-y-9 lg:grid-cols-[minmax(0,1fr)_19rem]">
  <div class="flex min-w-0 flex-col gap-8">
    <div class="flex flex-col gap-3">
      <form
        class="field focus-within:border-accent-line flex flex-col gap-2 rounded-14 px-4 pt-3 pb-2.5 focus-within:shadow-[0_0_0_3px_var(--color-accent-surface)]"
        aria-label="Make something"
        onsubmit={(e) => {
          e.preventDefault();
          void make();
        }}
      >
        <!-- The form shows the focus ring for its textarea, so the textarea's own outline is off. -->
        <textarea
          bind:this={box}
          value={opening ?? composer.text}
          oninput={(event) => (composer.text = event.currentTarget.value)}
          disabled={starting}
          rows="2"
          placeholder="What do you want to make? A reply, a post, a plan, a checklist. Say it your way."
          aria-label="What do you want to make?"
          class="copyable text-reading placeholder:text-content-muted w-full resize-none bg-transparent outline-none"
          onkeydown={typing}></textarea>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p class="text-content-muted text-caption">
            {#if aiPicked}
              Opens a chat, so you can keep changing it. Uuli never sends.
            {:else}
              <LinkLine line={NO_AI_LINE} />
            {/if}
          </p>
          <Button type="submit" size="sm" busy={starting} disabled={!composer.text.trim()}>
            Make it
          </Button>
        </div>
      </form>
      {#if !starting}
        <div class="flex flex-wrap gap-2" role="group" aria-label="Ways to start">
          {#each STARTERS as s (s.label)}
            <Chip onclick={() => void begin(s.stem)}>{s.label}</Chip>
          {/each}
        </div>
      {/if}
    </div>

    {#if shown.length}
      <section class="flex flex-col gap-3" aria-labelledby="make-replies">
        <h2 id="make-replies" class="text-heading font-semibold">Waiting for a reply</h2>
        <ul class="flex flex-col gap-3">
          {#each shown as r, i (r.ref)}
            {@const from = replyWhere(r)}
            <li class="card in-turn flex items-start gap-3 px-4 py-3.5" style:--i={i}>
              <Avatar name={r.who} />
              <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                {#if r.theirs}
                  <!-- Their words, as a message: grey, at the start, never mistaken for the user's. -->
                  <p
                    class="bg-surface-inset text-reading copyable line-clamp-3 self-start rounded-14 rounded-es-4 px-3.5 py-2 break-words"
                  >
                    <span class="sr-only">{r.who} wrote: </span>{r.text}
                  </p>
                {:else}
                  <!-- No message kept: the item's title, as Tasks words it. -->
                  <p class="text-body pt-1 font-semibold break-words">{r.text}</p>
                {/if}
                <p class="text-content-muted text-caption">
                  {r.who}{from ? ` · ${from}` : ''}{r.at ? ` · ${ago(r.at)}` : ''}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                class="shrink-0"
                disabled={starting}
                onclick={() => void make(replyAsk(r))}
              >
                Draft a reply
              </Button>
            </li>
          {/each}
        </ul>
        {#if shown.some(onList)}
          <p class="text-content-muted text-caption">
            Each opens a chat. You can also draft a reply in Tasks.
          </p>
        {/if}
      </section>
    {/if}
  </div>

  <aside class="flex min-w-0 flex-col gap-8" aria-label="Your pieces">
    <section class="flex flex-col gap-1.5" aria-labelledby="make-progress">
      <h2 id="make-progress" class="text-heading font-semibold">In progress</h2>
      {#if pieces.length}
        <ul class="-mx-2.5 flex flex-col">
          {#each pieces as p (p.chat)}
            <li>
              <a
                href="/chats/{p.chat}"
                class="hover:bg-surface-card pressable flex flex-col gap-0.5 rounded-10 px-2.5 py-2"
              >
                <span class="text-body truncate font-semibold">{p.title}</span>
                {#if p.first}
                  <span class="text-content-secondary text-small truncate">{p.first}</span>
                {/if}
                <span class="text-content-muted text-caption">{pieceLine(p)} · {ago(p.at)}</span>
              </a>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-content-muted text-small">
          A piece you are still working on in a chat shows here.
        </p>
      {/if}
    </section>

    <section class="flex flex-col gap-1.5" aria-labelledby="make-kept">
      <h2 id="make-kept" class="text-heading font-semibold">Kept</h2>
      {#if kept.length}
        <ul class="-mx-2.5 flex flex-col">
          {#each kept as k (k.id)}
            <li>
              <a
                href="/make?draft={encodeURIComponent(k.id)}"
                class="text-content-secondary hover:text-content-primary hover:bg-surface-card pressable flex items-center gap-2 rounded-10 px-2.5 py-1.5"
              >
                <Icon name="file" size={15} class="text-content-muted shrink-0" />
                <span class="text-body truncate">{k.title}</span>
              </a>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="text-content-muted text-small">
          Ask Uuli in a chat to save a piece, and it is kept here.
        </p>
      {/if}
      {#if where}<p class="text-content-muted text-caption mt-1.5">{where}</p>{/if}
    </section>
  </aside>
</div>
