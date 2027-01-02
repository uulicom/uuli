<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { onMount, tick } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { approveSend, ready } from '#lib/ready/ready.svelte.ts';
  import { dismiss } from '#lib/ready/requests.ts';
  import type { taskMessages, contacts } from '#lib/server/tasks.ts';
  import { ago } from '#lib/keepers/types.ts';

  let {
    id,
    archived,
    reveal,
    draft
  }: { id: string; archived: boolean; reveal: () => void; draft: { to: string; message: string } } =
    $props();
  type Thread = Awaited<ReturnType<typeof taskMessages>>;
  let data = $state<Thread>();
  const canSend = $derived(platform.can('send-message'));
  async function copyDraft(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Draft copied. Paste it into your messaging app.');
    } catch {
      toast(
        'Select the draft text and copy it with ' +
          (platform.os === 'darwin' ? 'Command+C.' : 'Ctrl+C.')
      );
    }
  }
  let people = $state<Awaited<ReturnType<typeof contacts>>>([]);
  let composing = $state(false);
  let recipient = $state<HTMLInputElement>();
  let words = $state<HTMLTextAreaElement>();
  const reviewing = $derived(data?.messages.some((m) => m.status === 'ready'));
  async function compose(to = '', text = '') {
    draft.to = to;
    draft.message = text;
    composing = true;
    await tick();
    (to ? words : recipient)?.focus();
  }
  let busy = $state(false);
  let failed = $state(false);
  let checked = $state<Record<string, boolean>>({});
  let epoch = 0;
  async function load() {
    const stamp = ++epoch;
    try {
      const next = await get<Thread>('/api/tasks?messages&id=' + encodeURIComponent(id));
      if (epoch === stamp) {
        data = next;
        failed = false;
      }
    } catch {
      if (epoch === stamp) failed = true;
    }
  }
  onMount(() => {
    void load().then(tick).then(reveal);
    const timer = setInterval(() => {
      if (!document.hidden && !busy) void load();
    }, 5000);
    return () => clearInterval(timer);
  });
  $effect(() => {
    const held = ready.list.some((r) => r.item_id === id && r.id.startsWith('task:'));
    if (held || data?.messages.some((m) => m.status === 'sending' || m.status === 'going')) {
      const timer = setTimeout(() => void load(), 1000);
      return () => clearTimeout(timer);
    }
  });
  $effect(() => {
    const term = draft.to.trim();
    people = [];
    if (!canSend || term.length < 2 || !data?.reading || term.includes('@') || !/\p{L}/u.test(term))
      return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await get<Awaited<ReturnType<typeof contacts>>>(
          '/api/tasks?contact=' + encodeURIComponent(term)
        );
        if (active) people = result;
      } catch {
        if (active) people = [];
      }
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  });
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch {
      toast('Couldn’t complete that action. Check the message status.');
    } finally {
      await load();
      busy = false;
    }
  }
  async function review() {
    try {
      await send('/api/tasks', 'POST', { id, action: 'review', to: draft.to, text: draft.message });
      composing = false;
      draft.to = '';
      draft.message = '';
    } catch {
      toast('Check the phone number or email.');
    }
  }
  async function replace(m: Thread['messages'][number]) {
    const to = unfinished('to:' + m.id);
    const words = unfinished('words:' + m.id);
    try {
      await send('/api/tasks', 'POST', {
        id,
        action: 'review',
        replace: m.id,
        to: to.entry?.body ?? m.to_handle,
        text: words.entry?.body ?? m.text
      });
      to.clear();
      words.clear();
      toast(
        canSend ? 'Draft saved. Check the recipient and message before sending.' : 'Draft saved.'
      );
    } catch {
      toast('Couldn’t save the draft. Check the recipient.');
    }
  }
  async function approve(m: Thread['messages'][number]) {
    const result = await approveSend(m.id, m.text, !!checked[m.id]);
    checked[m.id] = false;
    if (!result.ok)
      toast(
        result.why === 'said-already'
          ? 'You already sent this message.'
          : result.why === 'missing-link'
            ? 'Add the missing link before sending.'
            : 'Check the message status before trying again.'
      );
  }
</script>

{#if failed}<p role="alert">
    Messages couldn’t load. <button type="button" onclick={load}>Try again</button>
  </p>{/if}
{#if data}
  {#if !archived && !reviewing}
    {#if data.messages.length && !composing && !draft.message && !draft.to}
      <Button
        size="sm"
        variant="secondary"
        class="justify-self-start"
        onclick={() => void compose()}
      >
        New message
      </Button>
    {:else}
      <div class="grid gap-2">
        <input
          class="field w-full p-2"
          aria-label="Message recipient"
          bind:this={recipient}
          placeholder={data.reading ? 'Name, phone number or email' : 'Phone number or email'}
          bind:value={draft.to}
          maxlength="254"
          disabled={busy}
        />
        {#each people as p}<button
            type="button"
            class="rounded-8 text-start hover:bg-surface-inset p-2"
            onclick={() => (draft.to = p.handle)}
          >
            {p.name} · {p.handle}
          </button>{/each}
        <textarea
          class="field w-full p-2"
          rows="3"
          aria-label="Message text"
          bind:this={words}
          placeholder="Ask someone for help…"
          bind:value={draft.message}
          maxlength="4000"
          disabled={busy}></textarea>
        <Button
          size="sm"
          variant="secondary"
          class="justify-self-end"
          disabled={!draft.message.trim() || !draft.to.trim()}
          {busy}
          onclick={() => run(review)}
        >
          Save draft for review
        </Button>
      </div>
    {/if}
  {/if}
  {#if !canSend}
    <p class="text-caption text-content-secondary">
      Save a draft and copy it into your messaging app. Uuli can’t send messages or read replies on {platform
        .words.system}.
    </p>
  {:else if !data.reading}<p class="text-caption text-content-secondary">
      Replies appear here when Uuli can read Messages. You can change access in Settings.
    </p>{/if}
  {#each data.messages as m (m.id)}
    <div class="rounded-12 bg-surface-inset p-3 grid gap-2">
      <strong>
        {m.status === 'ready' && !archived ? 'Message draft' : 'To ' + m.to_handle}{#if canSend}
          · Messages{/if}
      </strong>
      {#if m.status !== 'ready' || archived}<p class="copyable whitespace-pre-wrap">
          {m.text}
        </p>{/if}
      {#if m.status === 'ready' && !archived}
        {const to = $derived(unfinished('to:' + m.id))}
        {const words = $derived(unfinished('words:' + m.id))}
        {const dirty = $derived(!!to.entry || !!words.entry)}
        <input
          class="field w-full p-2"
          aria-label="Message recipient"
          maxlength="254"
          value={to.entry?.body ?? m.to_handle}
          disabled={busy}
          oninput={(e) => {
            checked[m.id] = false;
            to.edit(e.currentTarget.value, m.to_handle);
          }}
        />
        <textarea
          class="field copyable w-full p-2"
          rows="3"
          maxlength="4000"
          aria-label="Message text"
          value={words.entry?.body ?? m.text}
          disabled={busy}
          oninput={(e) => {
            checked[m.id] = false;
            words.edit(e.currentTarget.value, m.text);
          }}></textarea>
        {#if dirty}
          <div class="flex flex-wrap gap-2">
            <Button
              size="sm"
              {busy}
              disabled={!(words.entry?.body ?? m.text).trim() ||
                !(to.entry?.body ?? m.to_handle).trim()}
              onclick={() => run(() => replace(m))}
            >
              Save draft for review
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={busy}
              onclick={() => {
                words.clear();
                to.clear();
                checked[m.id] = false;
              }}
            >
              Discard edits
            </Button>
          </div>
        {:else if !canSend}
          <div class="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onclick={() => void copyDraft(m.text)}>
              Copy draft
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={busy}
              onclick={() => run(() => dismiss(m.id))}
            >
              Discard
            </Button>
          </div>
        {:else}
          <p class="text-caption text-content-secondary">
            Keep Messages open. You’ll have 10 seconds to undo. The task stays open.
          </p>
          {#if m.checks.length}
            <label class="flex gap-2 items-start">
              <input type="checkbox" bind:checked={checked[m.id]} /><span>
                {m.checks
                  .map((line) =>
                    !data?.reading && line === "You haven't messaged them before."
                      ? 'Message history is off.'
                      : line
                  )
                  .join(' ')} I checked the recipient and message.
              </span>
            </label>
          {/if}
          <div class="flex gap-2">
            <Button
              size="sm"
              disabled={busy || (!!m.checks.length && !checked[m.id])}
              onclick={() => run(() => approve(m))}
            >
              Send in Messages
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={busy}
              onclick={() => run(() => dismiss(m.id))}
            >
              Discard
            </Button>
          </div>
        {/if}
      {:else if m.status === 'ready'}Draft
      {:else if m.status === 'sent'}
        <p class="text-caption text-content-secondary">Sent · {ago(m.sent_at ?? m.created)}</p>
        {#if m.replies.length}<p class="text-caption text-content-secondary">
            Later in this conversation
          </p>{/if}
        {#each m.replies as reply}
          <div class="rounded-10 p-2 bg-surface-card">
            <p class="text-caption text-content-secondary">
              {reply.who ?? m.to_handle} · {ago(reply.at)}
            </p>
            <p class="copyable whitespace-pre-wrap">{reply.text}</p>
          </div>
        {/each}
        {#if !archived && !reviewing && !draft.to && !draft.message}
          <Button
            size="sm"
            variant="quiet"
            class="justify-self-start"
            onclick={() => void compose(m.to_handle)}
          >
            Reply
          </Button>
        {/if}
      {:else if m.status === 'failed'}
        <p role="status">
          {m.result === 'not-running'
            ? canSend
              ? 'Not sent. Open Messages and try again.'
              : 'Not sent. Copy the draft to your messaging app.'
            : canSend
              ? 'Send unconfirmed. Check Messages before trying again.'
              : 'Check your messaging app to see whether this was sent.'}
        </p>
        {#if !archived && !reviewing}<Button
            size="sm"
            variant="secondary"
            disabled={busy || !!draft.message || !!draft.to}
            onclick={() => {
              void compose(m.to_handle, m.text);
            }}
          >
            Use this message again
          </Button>{/if}
      {:else if m.status === 'sending' || m.status === 'going'}<p role="status">Sending…</p>
      {:else}{m.status}{/if}
    </div>
  {/each}
{/if}
