<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { watch } from '#lib/shell/watch.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import { onMount, tick, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import { get, send } from '#lib/api.ts';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import type { taskSpace } from '#lib/server/tasks.ts';
  import type { FindAnswer, FindHit } from '#lib/shell/find.ts';
  import { ago, type KeeperView } from './types.ts';
  import ListHelp from './ListHelp.svelte';
  import TaskAccess from './TaskAccess.svelte';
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
  const initial = untrack(() => {
    const from = new URLSearchParams(page.url.hash.slice(1));
    const tab = from.get('view');
    return from.get('item') === k.id && (tab === 'Chats' || tab === 'Work') ? tab : 'Notes';
  });
  let part = $state<(typeof sections)[number]>(initial);
  // Keep the return address on the Tasks entry. The task ID and tab never
  // go into a settings or draft request, and native Back works too.
  function taskLinks(node: HTMLElement) {
    if (platform.os !== 'linux') return;
    async function follow(e: MouseEvent) {
      if (
        e.defaultPrevented ||
        e.button ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        !(e.target instanceof Element) ||
        (part !== 'Work' && part !== 'Chats')
      )
        return;
      const link = e.target.closest<HTMLAnchorElement>('a[href^="/drafts/"],a[href^="/settings#"]');
      if (!link || link.target || link.hasAttribute('download')) return;
      e.preventDefault();
      const url = link.href;
      try {
        // Shallow navigation updates the address bar alone. The draft and
        // Settings read from.url, so commit the fragment to the route too.
        await goto('/list#item=' + encodeURIComponent(k.id) + '&view=' + part, {
          replace: true,
          reset: false,
          state: page.state
        });
        await goto(url);
      } catch {
        toast('Couldn’t open that page. Try again.');
      }
    }
    node.addEventListener('click', follow);
    return { destroy: () => node.removeEventListener('click', follow) };
  }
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
  let instructions = $state<HTMLTextAreaElement>();
  let draftProblem = $state<{ error: string; preview?: { title: string; body: string } }>();
  const limited = $derived(!!(watch.view?.chatSetup || watch.view?.taskLimit));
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
  async function beginDraft() {
    creating = true;
    await tick();
    instructions?.focus();
    instructions?.scrollIntoView({ block: 'nearest' });
  }
  async function create() {
    if (limited || !draft.ask.trim()) return;
    draftProblem = undefined;
    let id: string;
    try {
      const response = await fetch('/api/draft', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'outline', ask: draft.ask })
      });
      const result = await response.json();
      if (response.status === 409 && typeof result?.error === 'string') {
        draftProblem = { error: result.error, preview: result.preview };
        return;
      }
      if (!response.ok || typeof result?.draft?.batchId !== 'string') throw new Error();
      id = result.draft.batchId;
    } catch {
      draftProblem = {
        error: 'Uuli couldn’t confirm the save. Check your drafts before trying again.'
      };
      return;
    }
    draft.ask = '';
    creating = false;
    try {
      await save('attach', 'draft:' + id);
    } catch {
      toast('The draft was saved. Search for it here to attach it.');
    }
  }
  async function show(file: string) {
    try {
      const result = await send<{ ok: boolean; said?: string }>('/api/find/finder', 'POST', {
        file
      });
      if (!result.ok) toast(result.said ?? 'File unavailable.');
    } catch {
      toast(`Couldn’t show this file in ${platform.words.fileManager}.`);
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

<section
  class="text-small mt-4"
  bind:this={workspace}
  {@attach fromAction(taskLinks)}
  aria-label="Task workspace"
>
  <div
    class="flex gap-3 flex-wrap border-b border-border-subtle"
    role="group"
    aria-label="Task details"
  >
    {#each sections.filter((name) => name !== 'Messages' || platform.can('send-message') || data?.messages) as name}
      {const count = $derived(
        name === 'Notes'
          ? data?.notes.length
          : name === 'Chats'
            ? data?.chats.length
            : name === 'Work'
              ? data?.work.length
              : data?.messages
      )}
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
        {#if !archived && !watch.view?.chatSetup}<Button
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
          {#if limited}<TaskAccess />{/if}
          {#if creating || draft.ask}
            <textarea
              rows="3"
              maxlength="4000"
              class="field p-2 scroll-mb-16"
              aria-label="Draft instructions"
              placeholder="What should your AI draft?"
              bind:this={instructions}
              bind:value={draft.ask}
              disabled={busy}></textarea>
            {#if draftProblem}
              <p role="alert" class="text-small text-content-secondary">{draftProblem.error}</p>
              {#if draftProblem.preview}
                <div class="whitespace-pre-wrap break-words select-text">
                  <strong>{draftProblem.preview.title}</strong>
                  <p>{draftProblem.preview.body}</p>
                </div>
              {/if}
            {/if}
            <div class="flex flex-wrap gap-1">
              <Button
                variant="secondary"
                size="sm"
                {busy}
                disabled={limited || !draft.ask.trim()}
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
                  draftProblem = undefined;
                  draft.ask = '';
                }}
              >
                Discard
              </Button>
            </div>
          {:else if !limited}<Button
              size="sm"
              class="justify-self-start"
              variant="secondary"
              onclick={beginDraft}
            >
              Create a draft with AI
            </Button>{/if}
        {/if}
        {#each data?.work ?? [] as entry}
          {const link = $derived(entry.link)}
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
