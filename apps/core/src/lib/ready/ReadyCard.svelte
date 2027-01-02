<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { missingLink, fillLink } from './release-link.ts';
  import { slide } from 'svelte/transition';
  import { filledOnHome } from '#lib/keepers/home-page.svelte.ts';
  import { refreshKept } from '#lib/keepers/store.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runUndo } from '#lib/ui/undo.ts';
  import {
    approveSend,
    versions,
    rememberVersion,
    dismissReady,
    getReady,
    keepEdit,
    markCopied,
    outcome,
    refreshReady,
    undoSend,
    type Ready
  } from './ready.svelte.ts';
  import { listItems, replyActions, shapeLabel } from './lines.ts';

  /**
   * One reply, ready for the person's yes. It says exactly what will happen: where, to whom and
   * which item it closes; then the words, which they can change; one line on why it is written that
   * way; and anything that wants a second look, which must be ticked before Send works. A Messages
   * reply sends on their yes after 10 seconds, counted down here with Undo. Anything else is copied
   * for them to send themselves. Nothing goes without that yes. A checklist shows with tick boxes;
   * a reply can be edited in place until it is approved.
   */
  let { r, closes, inList = false }: { r: Ready; closes: string; inList?: boolean } = $props();

  const local = $derived(unfinished('ready:' + r.id));
  const text = $derived(r.status === 'ready' ? (local.entry?.body ?? r.text) : r.text);
  const dirty = $derived(text !== r.text);
  const actions = $derived(replyActions(inList, dirty));
  let reviewing = $state(false);
  let editingSteps = $state(false);
  const editing = $derived(dirty || editingSteps);
  function type(words: string) {
    checked = false;
    reviewing = false;
    said = '';
    local.edit(words, r.text);
  }
  const instruction = $derived(unfinished('revise:' + r.id));
  const alternatives = $derived([...new Set([...(versions[r.id] ?? []), r.text])]);
  async function changeWords(words: string) {
    if (busy || !words.trim() || words === text) return;
    busy = true;
    checked = false;
    const before = text;
    if (await keepEdit(r.id, words, r.text)) {
      rememberVersion(r.id, before);
      rememberVersion(r.id, words);
      local.clear();
      ticked = {};
      said = '';
    } else said = 'Uuli could not save that version.';
    busy = false;
  }
  async function revise(change?: string) {
    const field = instruction;
    const request = change ?? field.text;
    if (!request.trim() || busy || holding || over || editing) return;
    const ok = await getReady(r.item_id, false, {
      revision: { id: r.id, instruction: request.trim() }
    });
    if (ok && change === undefined && field.text === request) field.clear();
  }
  let checked = $state(false);
  let busy = $state(false);
  let said = $state('');
  let now = $state(Date.now());
  /** The checklist lines ticked off here, by line. */
  let ticked = $state<Record<number, boolean>>({});

  const to = $derived(r.to_name ?? 'them');
  const needsLink = $derived(missingLink(text));
  const sends = $derived(r.channel === 'messages' && platform.can('send-message'));
  const holding = $derived(r.status === 'sending' || r.status === 'going');
  const over = $derived(r.status === 'sent' || r.status === 'failed');
  /** The person changed the AI's words, so its note about them no longer fits. */
  const edited = $derived(text.trim() !== r.draft.trim());
  /** The item changed after Uuli wrote this and the words are still Uuli's: it may say the old thing. */
  const outdated = $derived(!!r.stale && r.status === 'ready' && !edited);
  const items = $derived(r.shape === 'checklist' || r.shape === 'plan' ? listItems(text) : []);
  /** Send or Copy is filled, except on Home when the page's one filled button is elsewhere. */
  const lead = $derived((filledOnHome('ready', r.item_id) ?? true) ? 'primary' : 'secondary');
  /** Seconds until it goes. */
  const left = $derived(
    r.send_at ? Math.max(0, Math.ceil((new Date(r.send_at).getTime() - now) / 1000)) : 0
  );

  // While a send is held: the clock for the countdown, then asking how it went until it is known.
  $effect(() => {
    if (!holding) return;
    const tick = setInterval(() => (now = Date.now()), 250);
    const ask = setInterval(() => {
      if (!r.send_at || Date.now() >= new Date(r.send_at).getTime()) void refreshReady();
    }, 1500);
    return () => {
      clearInterval(tick);
      clearInterval(ask);
    };
  });
  // Once it has gone, the item it answers may have closed.
  $effect(() => {
    if (r.status === 'sent') void refreshKept();
  });

  async function send() {
    if (busy || dirty || !text.trim() || needsLink || outdated || r.status !== 'ready') return;
    busy = true;
    said = '';
    reviewing = false;
    const a = await approveSend(r.id, text, checked);
    busy = false;
    if (a.ok && local.entry) local.clear();
    if (!a.ok)
      said =
        a.why === 'missing-link'
          ? 'Replace the missing link before sending.'
          : a.why === 'unchecked'
            ? 'Tick "I checked this" first.'
            : a.why === 'empty'
              ? 'There is nothing to send.'
              : a.why === 'said-already'
                ? `You already sent ${to} these words. Nothing went out.`
                : 'That did not work. Nothing went out.';
  }

  async function save() {
    if (busy || !text.trim()) return false;
    checked = false;
    if (dirty) {
      const previous = local.entry?.original ?? r.text;
      const words = text;
      const version = local.entry;
      busy = true;
      const ok = await keepEdit(r.id, words, previous);
      busy = false;
      if (!ok || local.entry !== version || r.text !== words.trim()) {
        said =
          'Uuli couldn’t save this edit. Your words are still here. Check the draft and try again.';
        return false;
      }
      rememberVersion(r.id, previous);
      rememberVersion(r.id, words.trim());
      local.clear();
      ticked = {};
    }
    editingSteps = false;
    said = '';
    return true;
  }

  async function requestSend() {
    if (busy || !text.trim() || needsLink || outdated || r.status !== 'ready') return;
    const { review } = actions;
    if (dirty && !(await save())) return;
    if (review) reviewing = true;
    else await send();
  }

  async function copy() {
    const copied = text;
    try {
      await navigator.clipboard.writeText(copied);
    } catch {
      said = 'Uuli could not copy it. Select the words and copy them yourself.';
      return;
    }
    if (copied !== text || (dirty && !(await save()))) return;
    await markCopied(r, copied);
  }
</script>

<div
  class={[
    'border-accent-line bg-surface-card flex flex-col gap-2.5 rounded-12 border px-3.5 py-3',
    { assistant: inList }
  ]}
  role="group"
  aria-label={`${shapeLabel(r.shape, sends, r.app)}, ready`}
  transition:slide={{ duration: ms(200) }}
>
  {#if inList}
    <div class="text-small flex items-center gap-2 font-semibold">
      <Icon name="sparkle" class="text-status-busy" size={17} />{r.shape === 'reply'
        ? 'Draft for ' + to
        : shapeLabel(r.shape, sends, r.app)}
      {#if alternatives.length > 1 && !reviewing && !editing && !holding && !over}
        <Dropdown
          label="Draft version"
          size="sm"
          class="ms-auto max-w-28"
          disabled={busy}
          value={text}
          onchange={changeWords}
          options={alternatives.map((words, i) => ({ value: words, label: 'Version ' + (i + 1) }))}
        />
      {/if}
    </div>
  {/if}
  <!-- Exactly what will happen: where, to whom, and what it closes. -->
  {#if inList}
    {#if sends}<p class="text-caption text-content-secondary">
        Messages · {r.to_handle ?? to} · Sending closes this task.
      </p>{/if}
  {:else}
    <p class="text-small flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <span class="text-accent-label font-semibold">{shapeLabel(r.shape, sends, r.app)}</span>
      <span class="text-content-muted" aria-hidden="true">·</span>
      <span class="text-content-secondary">{r.shape === 'reply' ? 'to' : 'with'} {to}</span>
      <span class="text-content-muted" aria-hidden="true">·</span>
      <span class="text-content-secondary min-w-0 truncate">closes: {closes}</span>
    </p>
  {/if}
  {#if r.status === 'ready' && (r.shape === 'reply' || editing)}
    <textarea
      maxlength="4000"
      disabled={busy}
      value={text}
      oninput={(event) => type(event.currentTarget.value)}
      rows="3"
      aria-label="Draft text"
      class="field copyable text-body w-full resize-y px-3 py-2 [field-sizing:content] max-h-72 min-h-20"
    ></textarea>
  {:else if items.length}
    {const Tag = $derived(r.shape === 'plan' ? 'ol' : 'ul')}
    <svelte:element this={Tag} class="copyable text-body flex flex-col gap-1">
      {#each items as line, i (i)}
        <li class="flex items-start gap-2">
          {#if r.shape === 'checklist'}
            <label class="flex items-start gap-2">
              <input
                type="checkbox"
                bind:checked={ticked[i]}
                class="accent-(--color-accent) mt-1 size-3.5 shrink-0"
              />
              <span class={ticked[i] ? 'text-content-muted line-through' : ''}>{line}</span>
            </label>
          {:else}
            <span class="text-content-muted tabular-nums">{i + 1}.</span>
            <span>{line}</span>
          {/if}
        </li>
      {/each}
    </svelte:element>
  {:else if r.shape !== 'reply'}
    <p class="copyable text-body whitespace-pre-wrap">{text}</p>
  {:else}
    <p
      class="copyable text-body whitespace-pre-wrap {inList
        ? 'bg-surface-page border-border-control rounded-10 border p-3'
        : 'bg-accent-surface ms-auto w-fit max-w-full rounded-12 rounded-se-4 px-3 py-1.5'}"
    >
      {text}
    </p>
  {/if}

  {#if inList && r.status === 'ready' && !editing && !reviewing && !outdated}
    <div class="flex flex-wrap gap-1.5">
      {#each r.shape === 'reply' ? ['Shorter', 'Warmer', 'More direct'] : ['Fewer steps', 'More detail'] as change}
        <button
          type="button"
          class="border-border-control text-caption hover:bg-surface-inset rounded-full border px-2.5 py-1"
          disabled={busy}
          onclick={() => revise(change)}
        >
          {change}
        </button>
      {/each}
    </div>
    <form
      class="field flex h-10 items-center gap-2 ps-3 pe-1"
      onsubmit={(e) => {
        e.preventDefault();
        void revise();
      }}
    >
      <input
        class="text-small min-w-0 flex-1 bg-transparent outline-none"
        maxlength="500"
        aria-label="Ask Uuli for a change"
        placeholder="Ask Uuli for a change…"
        bind:value={instruction.text}
      />
      <button
        type="submit"
        class="bg-status-busy text-content-inverted grid size-7 place-content-center rounded-8 disabled:opacity-50"
        aria-label="Revise draft"
        disabled={busy || !instruction.text.trim()}
      >
        <Icon name="send" size={15} />
      </button>
    </form>
  {/if}
  {#if needsLink && r.status === 'ready' && !outdated}
    <div
      class="bg-status-caution-surface text-small flex flex-col items-start gap-2 rounded-10 p-3"
    >
      {#if r.releasePages?.length}
        <p class="font-semibold">
          {r.releasePages.length === 1
            ? 'Found the GitHub releases page'
            : 'Choose a GitHub releases page'}
        </p>
        <p class="text-content-secondary">
          Check that the build is published and {to === 'them' ? 'the recipient' : to} has access before
          sending.
        </p>
        {#each r.releasePages as url (url)}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => {
              checked = false;
              reviewing = false;
              type(fillLink(text, url));
              said = '';
            }}
          >
            Insert {url.split('/').slice(3, 5).join('/')} releases link
          </Button>
        {/each}
      {:else}
        <p>Replace the missing link before sending.</p>
      {/if}
    </div>
  {/if}
  {#if r.note && !over && !edited && !(needsLink && r.releasePages?.length)}
    <p class="text-content-muted text-caption">{r.note}</p>
  {/if}
  {#if r.stale && r.status === 'ready'}
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <p class="text-status-caution-label text-small min-w-0 flex-1 basis-56">
        {edited
          ? 'You changed this item after Uuli wrote this. Check that your reply still fits.'
          : 'You changed this item after Uuli wrote this, so it may not fit now.'}
      </p>
      {#if !edited}
        <Button size="sm" variant={lead} onclick={() => getReady(r.item_id, r.shape === 'reply')}>
          Get it ready again
        </Button>
      {/if}
    </div>
  {/if}

  {#if holding}
    <div class="flex items-center gap-3" role="status">
      <span class="text-small min-w-0 flex-1">
        {#if r.status === 'going' || left === 0}
          Sending to {to} in Messages…
        {:else}
          Sending to {to} in Messages in <span class="tabular-nums">{left}</span> s.
        {/if}
      </span>
      {#if r.status === 'sending' && left > 0}
        <Button
          size="sm"
          variant="secondary"
          onclick={() => void runUndo(() => undoSend(r.id), toast)}
        >
          Undo
        </Button>
      {/if}
    </div>
  {:else if over}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2" role="status">
      <p class="text-small flex min-w-0 flex-1 basis-56 items-start gap-1.5">
        {#if r.status === 'sent'}
          <Icon name="check" size={14} stroke={2.2} class="text-status-success-label mt-0.5" />
        {/if}
        {outcome(r)}
      </p>
      {#if r.status === 'failed'}
        <Button
          size="sm"
          variant="secondary"
          onclick={() => getReady(r.item_id, r.shape === 'reply')}
        >
          Get it ready again
        </Button>
        <Button size="sm" variant="quiet" onclick={copy}>Copy</Button>
      {/if}
    </div>
  {:else}
    {#if r.checks.length && !dirty}
      <div class="bg-status-caution-surface flex flex-col gap-1.5 rounded-10 px-3 py-2">
        {#each r.checks as c (c)}
          <p class="text-status-caution-label text-small">{c}</p>
        {/each}
        <label class="text-small flex w-fit items-center gap-2">
          <input type="checkbox" bind:checked class="accent-(--color-accent) size-3.5" />
          I checked this
        </label>
      </div>
    {/if}
    <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
      {#if reviewing && sends && !dirty && !outdated}
        <p class="text-small w-full font-semibold">
          Send this message to {to}
          {r.to_handle ? '(' + r.to_handle + ')' : ''}?
        </p>
        <p class="text-caption text-content-secondary w-full">
          You’ll have 10 seconds to undo. Sending marks “{closes}” done.
        </p>
        <Button
          size="sm"
          variant={lead}
          disabled={busy || needsLink || !text.trim() || (r.checks.length > 0 && !checked)}
          onclick={send}
        >
          Approve send
        </Button>
        <Button size="sm" variant="secondary" onclick={() => (reviewing = false)}>Cancel</Button>
      {:else}
        <!-- Words written before the item changed are not offered to send: Get it ready again, or edit. -->
        {#if sends && !outdated}
          <Button
            size="sm"
            variant={lead}
            {busy}
            disabled={needsLink ||
              busy ||
              !text.trim() ||
              (!dirty && r.checks.length > 0 && !checked)}
            onclick={requestSend}
          >
            {actions.sendLabel}
          </Button>
        {:else if !outdated}
          <Button size="sm" variant={lead} disabled={busy || !text.trim()} onclick={copy}>
            <Icon name="copy" size={14} />
            {actions.copyLabel}
          </Button>
        {/if}
        {#if r.shape === 'reply' || editing}
          {#if dirty}
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !text.trim()}
              onclick={async () => {
                if (await save()) toast('Draft saved.');
              }}
            >
              Save draft
            </Button>
          {/if}
          {#if editing}
            <Button
              size="sm"
              variant="quiet"
              disabled={busy}
              onclick={() => {
                local.clear();
                editingSteps = false;
                checked = false;
                said = '';
              }}
            >
              {dirty ? 'Discard edits' : 'Cancel'}
            </Button>
          {/if}
        {:else}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => (editingSteps = true)}
          >
            Edit
          </Button>
        {/if}
        {#if sends && !outdated}
          <Button size="sm" variant="quiet" disabled={busy || !text.trim()} onclick={copy}>
            {actions.copyLabel}
          </Button>
        {/if}
        {#if !editing}<Button
            size="sm"
            variant="quiet"
            disabled={busy}
            onclick={() => dismissReady(r.id)}
          >
            Not now
          </Button>{/if}
      {/if}
    </div>
    {#if said}<p class="text-content-secondary text-small" role="alert">{said}</p>{/if}
  {/if}
</div>

<style>
  .assistant {
    background: color-mix(in srgb, var(--color-status-busy) 8%, var(--color-surface-card));
    border-color: color-mix(in srgb, var(--color-status-busy) 28%, transparent);
  }
</style>
