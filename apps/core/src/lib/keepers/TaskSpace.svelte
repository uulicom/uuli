<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import { onMount, tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { get, send } from '#lib/api.ts';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import type { taskSpace } from '#lib/server/tasks.ts';
  import type { FindAnswer, FindHit } from '#lib/shell/find.ts';
  import { ago, type KeeperView } from './types.ts';
  import ListHelp from './ListHelp.svelte';
  import ReadyFor from '#lib/ready/ReadyFor.svelte';
  import TaskMessages from '#lib/ready/TaskMessages.svelte';
  let {
    k,
    archived,
    draft
  }: {
    k: KeeperView;
    archived: boolean;
    draft: { note: string; to: string; message: string; ask: string };
  } = $props();
  const sections = ['Notes', 'Chats', 'Work', 'Messages'] as const;
  let part = $state<(typeof sections)[number]>('Notes');
  let workspace = $state<HTMLElement>();
  async function open(name: (typeof sections)[number]) {
    if (part === 'Messages') void load();
    part = name;
    await tick();
    reveal();
  }
  function reveal() {
    workspace?.scrollIntoView({ block: 'start', behavior: ms(1) ? 'smooth' : 'instant' });
  }
  let data = $state<Awaited<ReturnType<typeof taskSpace>>>(null);
  let busy = $state(false);
  let failed = $state(false);
  let query = $state('');
  let hits = $state<FindHit[]>([]);
  let creating = $state(false);
  let removing = $state('');
  let searched = $state(false);
  async function load() {
    try {
      data = await get('/api/tasks?id=' + encodeURIComponent(k.id));
      failed = false;
    } catch {
      failed = true;
    }
  }
  onMount(() => {
    void load();
  });
  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try {
      await action();
    } catch {
      toast('Couldn’t save. Check for sensitive text and try again.');
    } finally {
      busy = false;
    }
  }
  async function save(action: string, entry?: string) {
    await send('/api/tasks', 'POST', {
      id: k.id,
      action,
      entry,
      text: action === 'note' ? draft.note : undefined
    });
    if (action === 'note') draft.note = '';
    if (action === 'attach') query = '';
    removing = '';
    await load();
  }
  async function chat() {
    await startChat('', 'task:' + k.id);
  }
  async function create() {
    const { draft: doc } = await send<{ draft: { batchId: string } }>('/api/draft', 'POST', {
      mode: 'outline',
      ask: draft.ask
    });
    draft.ask = '';
    creating = false;
    try {
      await save('attach', 'draft:' + doc.batchId);
    } catch {
      toast('The draft is in Make. Search for it here to attach it.');
    }
  }
  async function show(file: string) {
    try {
      const result = await send<{ ok: boolean; said?: string }>('/api/find/finder', 'POST', {
        file
      });
      if (!result.ok) toast(result.said ?? 'File unavailable.');
    } catch {
      toast(platform.words.fileManager + ' couldn’t show this file.');
    }
  }
  $effect(() => {
    const term = query.trim();
    hits = [];
    searched = false;
    if (!term || part !== 'Work') return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const found = await get<FindAnswer>('/api/find?q=' + encodeURIComponent(term));
        if (active) {
          hits =
            found.groups.find((g) => g.kind === 'file')?.hits.filter((h) => h.href || h.file) ?? [];
          searched = true;
        }
      } catch {
        if (active) toast('Couldn’t search files.');
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  });
</script>

<section class="text-small mt-4" bind:this={workspace} aria-label="Task workspace">
  <div
    class="flex gap-3 flex-wrap border-b border-border-subtle"
    role="group"
    aria-label="Task details"
  >
    {#each sections.filter((name) => name !== 'Messages' || platform.can('send-message') || data?.messages) as name}
      {@const count =
        name === 'Notes'
          ? data?.notes.length
          : name === 'Chats'
            ? data?.chats.length
            : name === 'Work'
              ? data?.work.length
              : data?.messages}
      <button
        type="button"
        class="pressable border-b-2 border-transparent py-2 text-content-secondary font-medium hover:text-content-primary aria-pressed:text-content-primary aria-pressed:border-accent-label"
        aria-pressed={part === name}
        onclick={() => open(name)}
      >
        {name}{#if count}<span class="text-caption ms-1 text-content-muted">{count}</span>{/if}
      </button>
    {/each}
  </div>
  {#if failed}<button type="button" onclick={load}>Details unavailable. Try again</button>{/if}
  {#key part}
    <div in:fade={{ duration: ms(130) }} class="mt-3 grid gap-3 min-w-0">
      {#if part === 'Notes'}
        {#if !archived}
          <textarea
            class="field w-full p-3"
            aria-label="Task note"
            placeholder="Add a note…"
            rows="2"
            maxlength="8000"
            bind:value={draft.note}
            disabled={busy}></textarea>
          {#if draft.note.trim()}<Button
              size="sm"
              variant="secondary"
              class="justify-self-end"
              {busy}
              onclick={() => run(() => save('note'))}
            >
              Save note
            </Button>{/if}
        {/if}
        {#each data?.notes ?? [] as n (n.id)}
          <div class="bg-surface-inset rounded-10 px-3 py-2">
            <p class="copyable whitespace-pre-wrap">{n.note}</p>
            <div class="flex items-center text-caption text-content-muted mt-1">
              <span class="me-auto">{ago(n.created)}</span>
              {#if removing === n.id}
                <Button size="sm" variant="quiet" onclick={() => (removing = '')}>Cancel</Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onclick={() => run(() => save('remove', n.id))}
                >
                  Delete note
                </Button>
              {:else}<Button size="sm" variant="quiet" onclick={() => (removing = n.id)}>
                  Remove
                </Button>{/if}
            </div>
          </div>
        {:else}{#if archived && data}<p>No notes.</p>{/if}{/each}
      {:else if part === 'Chats'}
        {#if !archived}<Button
            variant="secondary"
            size="sm"
            class="justify-self-start"
            {busy}
            onclick={() => run(chat)}
          >
            New chat about this task
          </Button>
          <p class="text-caption text-content-muted">
            With full text on, your AI gets the task title when you ask a question.
          </p>{/if}
        {#each data?.chats ?? [] as c}<a
            class="text-accent-label font-medium"
            href={'/chats/' + encodeURIComponent(c.id)}
          >
            {c.title || 'New chat'}
          </a>{/each}
        {#if !archived}<ListHelp {k} />{/if}
      {:else if part === 'Work'}
        {#if !archived}
          <input
            class="field w-full p-2"
            type="search"
            aria-label="Find a file or draft"
            placeholder="Find a file or draft to attach…"
            bind:value={query}
          />
          {#each hits as h}
            <button
              type="button"
              disabled={busy}
              class="text-start rounded-8 hover:bg-surface-inset p-2"
              onclick={() => run(() => save('attach', h.file ?? h.id))}
            >
              Attach {h.title}<span class="block text-caption text-content-secondary">
                {h.hint ?? ''}
              </span>
            </button>
          {:else}{#if searched}<p class="text-content-secondary">
                No matching files in Uuli’s memory.
              </p>{/if}{/each}
          {#if creating || draft.ask}
            <textarea
              rows="3"
              maxlength="4000"
              class="field p-2"
              aria-label="Draft instructions"
              placeholder="What should your AI draft?"
              bind:value={draft.ask}
              disabled={busy}></textarea>
            <div class="flex gap-1">
              <Button
                variant="secondary"
                size="sm"
                {busy}
                disabled={!draft.ask.trim()}
                onclick={() => run(create)}
              >
                Create and attach draft
              </Button>
              <Button
                variant="quiet"
                size="sm"
                disabled={busy}
                onclick={() => {
                  creating = false;
                  draft.ask = '';
                }}
              >
                Discard
              </Button>
            </div>
          {:else}<Button
              size="sm"
              class="justify-self-start"
              variant="secondary"
              onclick={() => (creating = true)}
            >
              Create a draft with AI
            </Button>{/if}
        {/if}
        {#each data?.work ?? [] as entry}
          {@const link = entry.link}
          <div class="flex gap-2 items-center">
            {#if link?.href}<a class="me-auto text-accent-label" href={link.href}>{link.title}</a>
            {:else if link?.file}<button
                type="button"
                class="text-start me-auto text-accent-label"
                onclick={() => show(link.file)}
              >
                {link.title} · Show in {platform.words.fileManager}
              </button>
            {:else}<span class="me-auto">File unavailable</span>{/if}
            <Button
              size="sm"
              variant="quiet"
              disabled={busy}
              onclick={() => run(() => save('remove', entry.id))}
            >
              Detach
            </Button>
          </div>
        {:else}{#if archived && data}<p>No files attached.</p>{/if}{/each}
      {:else}
        <TaskMessages
          id={k.id}
          archived={archived || !platform.can('send-message')}
          {draft}
          {reveal}
        />
      {/if}
    </div>
  {/key}
  {#if part !== 'Chats' && !archived}<ReadyFor {k} inList />{/if}
</section>
