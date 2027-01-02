<script lang="ts">
  import { tick } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import { agentsLink } from '#lib/chats/team.ts';
  import { goto } from '$app/navigation';
  import Icon from '#lib/ui/Icon.svelte';

  type Item = { name: string; description: string };
  type Command = Item & { prompt: string };
  type Workflow = { slug: string; name: string; id: string };
  type Choice = Item & { action: string; select: () => void };
  let {
    active = true,
    anchor,
    box,
    text,
    change,
    folder,
    profile,
    provider,
    workflows
  }: {
    active?: boolean;
    anchor: HTMLFormElement;
    box: HTMLTextAreaElement;
    text: string;
    change: (value: string) => void;
    folder: string;
    profile?: string;
    provider?: string;
    workflows: boolean;
  } = $props();

  let fullPane = $state(false);
  let panel = $state<HTMLDivElement>();
  let manual = $state(false);
  let dismissed = $state<string>();
  let page = $state<'menu' | 'edit' | 'manage'>('menu');
  const query = $derived(/^\/([\w-]*)$/.exec(text)?.[1]?.toLowerCase());
  const visible = $derived(active && (manual || (query !== undefined && text !== dismissed)));
  let index = $state(0);
  let commands = $state<Command[]>([]);
  let ready = $state(false);
  let failed = $state(false);
  let pendingFlows = $state(false);
  let flows = $state<Workflow[]>([]);
  let skills = $state<{ items?: Item[]; approval?: boolean } | null>();
  let previous = $state<Command>();
  let name = $state(''),
    description = $state(''),
    prompt = $state(''),
    problem = $state('');
  let busy = $state(false),
    confirming = $state(false);
  let input = $state<HTMLInputElement>();
  const recentKey = 'uuli-recent-commands';
  let recent = $state<string[]>([]);
  $effect(() => {
    if (!visible) return;
    let stale = false;
    ready = false;
    failed = false;
    get<Command[]>('/api/commands')
      .then((items) => {
        if (!stale) {
          commands = items;
          ready = true;
        }
      })
      .catch(() => {
        if (!stale) failed = true;
      });
    try {
      recent = JSON.parse(localStorage.getItem(recentKey) ?? '[]');
    } catch {
      recent = [];
    }
    return () => {
      stale = true;
    };
  });
  $effect(() => {
    const id = profile;
    skills = undefined;
    if (!visible || !id || !provider) return;
    let stale = false;
    get<typeof skills>('/api/agent-tools?commandSkills&profile=' + encodeURIComponent(id))
      .then((value) => {
        if (!stale) skills = value;
      })
      .catch(() => {
        if (!stale) skills = null;
      });
    return () => {
      stale = true;
    };
  });
  $effect(() => {
    flows = [];
    pendingFlows = false;
    if (!visible || !folder || !workflows) return;
    let stale = false;
    pendingFlows = true;
    get<{ workflows: Workflow[] }>('/api/agents?library&folder=' + encodeURIComponent(folder))
      .then((value) => {
        if (!stale) flows = value.workflows;
      })
      .catch(() => {})
      .finally(() => {
        if (!stale) pendingFlows = false;
      });
    return () => {
      stale = true;
    };
  });
  $effect(() => {
    if (!visible || !panel) return;
    const el = panel;
    const pane = anchor.closest('[data-chat-thread]') ?? anchor;
    const editing = page === 'edit';
    function position() {
      const composer = anchor.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      const full =
        editing &&
        (anchor.closest('[data-multi]') !== null ||
          composer.width < 480 ||
          composer.top - bounds.top < 460);
      const rect = full ? bounds : composer;
      const bottom = full ? Math.min(rect.bottom, innerHeight) : composer.top - 8;
      const height = Math.max(0, bottom - Math.max(0, bounds.top) - (full ? 0 : 8));
      el.style.inlineSize = rect.width + 'px';
      el.style.insetInlineStart =
        (getComputedStyle(anchor).direction === 'rtl' ? innerWidth - rect.right : rect.left) + 'px';
      el.style.insetBlockEnd = innerHeight - bottom + 'px';
      el.style.maxBlockSize = height + 'px';
      el.style.blockSize = full ? height + 'px' : 'auto';
      fullPane = full;
    }
    position();
    el.scrollTop = 0;
    if (!el.matches(':popover-open')) el.showPopover();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(pane);
    observer.observe(document.body);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', position, true);
    };
  });
  $effect(() => {
    const exact = query ? choices.findIndex((row) => row.name.toLowerCase() === query) : -1;
    index = Math.max(0, exact);
  });
  $effect(() => {
    if (text !== dismissed) dismissed = undefined;
  });
  function close(focus = true) {
    if (busy) return;
    manual = false;
    dismissed = text;
    page = 'menu';
    index = 0;
    if (focus) box.focus();
  }
  export function toggle() {
    if (visible) {
      close();
      return;
    }
    if (!text) {
      dismissed = undefined;
      change('/');
    } else manual = true;
    page = 'menu';
    box.focus();
  }
  export async function edit(body = '', original?: Command) {
    manual = true;
    previous = original;
    name = original?.name ?? '';
    description = original?.description ?? '';
    prompt = original?.prompt ?? body;
    problem = '';
    confirming = false;
    page = 'edit';
    await tick();
    input?.focus();
  }
  function menu() {
    page = 'menu';
    index = 0;
    box.focus();
  }
  function insert(body: string) {
    const draft = query === undefined ? text : '';
    const value = body + (draft ? '\n' + draft : '');
    close();
    dismissed = value;
    change(value);
    void tick().then(() => box.setSelectionRange(value.length, value.length));
  }
  async function save(remove = false) {
    if (busy || !ready) return;
    const slug = name.trim().replace(/^\//, '').toLowerCase();
    if (!remove) {
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(slug) || !prompt.trim()) {
        problem = 'Enter a name starting with a letter or number and some text to insert.';
        return;
      }
      if (commands.some((c) => c.name === slug && c.name !== previous?.name)) {
        problem = 'You already have a command with this name.';
        return;
      }
    }
    busy = true;
    try {
      commands = await send<Command[]>('/api/commands', 'PUT', {
        previous,
        next: remove ? undefined : { name: slug, description: description.trim(), prompt }
      });
      if (query !== undefined) change('/');
      recent = [];
      menu();
    } catch {
      problem = 'Could not save. Reopen Commands to check for changes and try again.';
    } finally {
      busy = false;
    }
  }
  function matches(row: Item) {
    return (
      !query ||
      row.name.toLowerCase().includes(query) ||
      row.description.toLowerCase().includes(query)
    );
  }
  function order(rows: Choice[]) {
    function score(r: Choice) {
      const n = r.name.toLowerCase();
      if (query) return n === query ? -3 : n.startsWith(query) ? -2 : n.includes(query) ? -1 : 0;
      const rank = recent.indexOf(r.action + '/' + r.name);
      return rank < 0 ? 100 : rank;
    }
    return rows.filter(matches).sort((a, b) => score(a) - score(b));
  }
  const groups = $derived([
    {
      title: 'My commands',
      rows: order(commands.map((c) => ({ ...c, action: 'Insert', select: () => insert(c.prompt) })))
    },
    {
      title: 'Skills · ' + provider,
      rows: order(
        (skills?.items ?? []).map((s) => ({
          ...s,
          action: 'Attach',
          select: () => insert('$' + s.name + ' ')
        }))
      )
    },
    {
      title: 'Workflows',
      rows: order(
        flows.map((w) => ({
          name: w.slug,
          description: w.name,
          action: 'Review →',
          select: () => {
            close();
            void goto(agentsLink(folder, 'workflows', w.id));
          }
        }))
      )
    }
  ]);
  const choices = $derived(groups.flatMap((g) => g.rows));
  function choose(row: Choice) {
    if (!ready && !failed) return;
    const key = row.action + '/' + row.name;
    try {
      localStorage.setItem(
        recentKey,
        JSON.stringify([key, ...recent.filter((k) => k !== key)].slice(0, 12))
      );
    } catch {}
    row.select();
  }
  export function keydown(e: KeyboardEvent) {
    if (!visible || e.isComposing || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return true;
    }
    if (page !== 'menu') {
      if (e.key === 'Enter') {
        e.preventDefault();
        return true;
      }
      return false;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      (
        panel?.querySelector<HTMLElement>('[aria-current=true]') ?? panel?.querySelector('button')
      )?.focus();
      return true;
    }
    if (
      e.key === 'Enter' &&
      (choices.length ||
        !query ||
        (!ready && !failed) ||
        (profile && provider && skills === undefined) ||
        pendingFlows)
    ) {
      e.preventDefault();
      if (!e.repeat && choices[index]) choose(choices[index]);
      return true;
    }
    if (!choices.length || !['ArrowUp', 'ArrowDown'].includes(e.key)) return false;
    e.preventDefault();
    index = (index + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
    void tick().then(() =>
      panel?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
    );
    return true;
  }
  function outside(e: PointerEvent) {
    if (
      visible &&
      page !== 'edit' &&
      e.target instanceof Node &&
      !panel?.contains(e.target) &&
      !anchor.contains(e.target)
    )
      close(false);
  }
  function drawerMotion(_node: HTMLElement) {
    if ((fullPane && page === 'edit') || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return { duration: 0 };
    return {
      duration: 280,
      easing: (t: number) => 1 - (1 - t) ** 3,
      css: (t: number) => {
        // Clip the top-layer popover at the composer edge, 8px below its resting position.
        const shift = `calc(${(1 - t) * 100}% + ${(1 - t) * 8}px)`;
        return (
          `transform: translateY(${shift});` + `clip-path: inset(-48px -48px calc(${shift} - 8px))`
        );
      }
    };
  }
</script>

<svelte:window
  onpointerdown={outside}
  onkeydown={(e) => {
    if (visible && e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
      e.preventDefault();
      if (busy) return;
      if (page === 'menu') close();
      else menu();
    }
  }}
/>
{#if visible}
  <div
    bind:this={panel}
    popover="manual"
    role="region"
    aria-label="Chat commands"
    transition:drawerMotion
    class={[
      'drawer text-small text-content-primary bg-surface-card border border-border-control rounded-14 shadow-2',
      { full: fullPane }
    ]}
  >
    {#key page}
      <div class="flex flex-col gap-2 p-3">
        {#if failed}<p role="alert">
            Could not load your commands. Close and reopen to retry.
          </p>{/if}
        {#if page === 'edit'}
          <form
            class="grid gap-3 p-1"
            onsubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div class="flex items-center justify-between">
              <strong class="text-reading">
                {previous ? 'Edit command' : 'New command'}
              </strong><button type="button" disabled={busy} onclick={menu}>Cancel</button>
            </div>
            <p class="text-content-muted">Available in all your chats on this computer.</p>
            <label>
              Command<input
                class="field"
                bind:this={input}
                bind:value={name}
                placeholder="/brief"
                maxlength="81"
                required
              />
            </label>
            <label>
              Menu description<input
                class="field"
                bind:value={description}
                placeholder="Turn this chat into a short handoff"
                maxlength="120"
              />
            </label>
            <label>
              Text to insert<textarea
                class="field resize-y"
                rows="4"
                bind:value={prompt}
                maxlength="32000"
                required></textarea>
            </label>
            {#if problem}<p role="alert">{problem}</p>{/if}
            <div class="flex flex-wrap gap-3 items-center">
              {#if previous}<button
                  type="button"
                  class="text-status-danger-label"
                  disabled={busy}
                  onclick={() => (confirming ? save(true) : (confirming = true))}
                >
                  {confirming ? 'Confirm delete' : 'Delete'}
                </button>{/if}
              <span class="text-content-muted text-caption">Edit before sending.</span>
              <button
                class="ms-auto bg-accent text-surface-window rounded-8 px-3 py-2 font-medium"
                disabled={busy || !ready}
              >
                Save command
              </button>
            </div>
          </form>
        {:else}
          <div class="flex flex-wrap items-center gap-3 border-b border-border-subtle pb-3 px-1">
            <strong class="text-reading me-auto">Commands</strong>
            <button class="text-accent-label" onclick={() => edit()}>＋ New command</button>
            <button onclick={() => (page === 'menu' ? (page = 'manage') : menu())}>
              {page === 'menu' ? 'Manage' : 'Done'}
            </button>
            <button aria-label="Close commands" onclick={() => close()}>×</button>
          </div>
          {#if page === 'manage'}
            {#each commands as c}<button class="entry" onclick={() => edit('', c)}>
                <strong>/{c.name}</strong><span class="truncate">{c.description}</span><span
                  class="ms-auto"
                >
                  Edit
                </span>
              </button>{:else}<p>Create a command to reuse a prompt in any chat.</p>{/each}
          {:else}
            {#each groups as group, i}
              {#if i === 0 || (i === 1 && provider && profile) || (i === 2 && workflows)}
                <h3 class="text-accent-label text-caption font-medium px-2 pt-1">{group.title}</h3>
                {#each group.rows as row}
                  <button
                    class="entry"
                    aria-current={choices[index] === row ? 'true' : undefined}
                    onclick={() => choose(row)}
                  >
                    <Icon name={i === 0 ? 'copy' : i === 1 ? 'rocket' : 'flow'} size={16} />
                    <strong class="truncate">/{row.name}</strong><span
                      class="truncate text-content-muted"
                    >
                      {row.description}
                    </span><span class="ms-auto whitespace-nowrap">{row.action}</span>
                  </button>
                {:else}
                  <div class="text-content-muted px-2">
                    {#if i === 1 && skills?.approval}
                      <button
                        class="text-accent-label"
                        onclick={() => insert('List my installed skills for this profile.')}
                      >
                        Find my skills →
                      </button> Ask in chat to allow access once or for this profile.
                    {:else if i === 1 && skills === null}Check full text and file access in
                      Settings.
                    {:else if i === 2}<a
                        class="text-content-link"
                        href={agentsLink(folder, 'workflows')}
                      >
                        View workflows →
                      </a>
                    {:else if query}No matches
                    {:else if i === 0 && ready}Save a prompt to use in any chat.
                    {:else if i === 1 && skills}No installed skills found.
                    {:else}Loading…{/if}
                  </div>
                {/each}
              {/if}
            {/each}
          {/if}
        {/if}
      </div>
    {/key}
  </div>
{/if}

<style>
  .drawer.full {
    border-radius: 0;
  }
  .drawer.full > div {
    min-block-size: 100%;
  }
  .full form {
    flex: 1;
    grid-template-rows: auto auto auto auto 1fr auto;
  }
  .full label:has(textarea) {
    grid-template-rows: auto 1fr;
  }
  .full textarea {
    block-size: 100%;
    min-block-size: 6rem;
    resize: none;
  }
  .full form {
    align-content: start;
  }
  .drawer {
    position: fixed;
    inset: auto;
    margin: 0;
    max-inline-size: 100%;
    overflow: auto;
    overscroll-behavior: contain;
  }
  .entry {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-inline-size: 0;
    text-align: start;
    padding: 0.65rem;
    border-radius: 0.6rem;
  }
  .entry:hover,
  .entry[aria-current='true'] {
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
  }
  label {
    display: grid;
    gap: 0.35rem;
  }
  .field {
    inline-size: 100%;
    padding: 0.55rem;
  }
  button:disabled {
    opacity: 0.55;
  }
</style>
