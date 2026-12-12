<script lang="ts">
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
    dismissReady,
    getReady,
    keepEdit,
    markCopied,
    outcome,
    refreshReady,
    undoSend,
    type Ready
  } from './ready.svelte.ts';
  import { listItems, shapeLabel } from './lines.ts';

  /**
   * One reply, ready for the person's yes. It says exactly what will happen: where, to whom and
   * which item it closes; then the words, which they can change; one line on why it is written that
   * way; and anything that wants a second look, which must be ticked before Send works. A Messages
   * reply sends on their yes after 10 seconds, counted down here with Undo. Anything else is copied
   * for them to send themselves. Nothing goes without that yes. A checklist shows with tick boxes;
   * an edit is kept on Done editing, so it survives the card closing.
   */
  let { r, closes }: { r: Ready; closes: string } = $props();

  // svelte-ignore state_referenced_locally -- the words start as the draft and are then theirs
  let text = $state(r.text);
  let editing = $state(false);
  let checked = $state(false);
  let busy = $state(false);
  let said = $state('');
  let now = $state(Date.now());
  /** The checklist lines ticked off here, by line. */
  let ticked = $state<Record<number, boolean>>({});

  const to = $derived(r.to_name ?? 'them');
  const sends = $derived(r.channel === 'messages');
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
    busy = true;
    said = '';
    const a = await approveSend(r.id, text, checked);
    busy = false;
    editing = false;
    if (!a.ok)
      said =
        a.why === 'unchecked'
          ? 'Tick "I checked this" first.'
          : a.why === 'empty'
            ? 'There is nothing to send.'
            : a.why === 'said-already'
              ? `You already sent ${to} these words. Nothing went out.`
              : 'That did not work. Nothing went out.';
  }

  /** Edit, or Done editing: the edit is kept with Uuli, so it is there when the card opens again. */
  async function toggleEdit() {
    if (!editing) {
      editing = true;
      return;
    }
    editing = false;
    said = '';
    if (text.trim() && text.trim() !== r.text.trim() && !(await keepEdit(r.id, text)))
      said = 'Uuli could not keep your edit. Copy it before you leave this page.';
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      said = 'Uuli could not copy it. Select the words and copy them yourself.';
      return;
    }
    await markCopied(r, text);
  }
</script>

<div
  class="border-accent-line bg-surface-card flex flex-col gap-2.5 rounded-12 border px-3.5 py-3"
  role="group"
  aria-label={`${shapeLabel(r.shape, sends, r.app)}, ready`}
  transition:slide={{ duration: ms(200) }}
>
  <!-- Exactly what will happen: where, to whom, and what it closes. -->
  <p class="text-small flex flex-wrap items-center gap-x-1.5 gap-y-1">
    <span class="text-accent-label font-semibold">{shapeLabel(r.shape, sends, r.app)}</span>
    <span class="text-content-muted" aria-hidden="true">·</span>
    <span class="text-content-secondary">{r.shape === 'reply' ? 'to' : 'with'} {to}</span>
    <span class="text-content-muted" aria-hidden="true">·</span>
    <span class="text-content-secondary min-w-0 truncate">closes: {closes}</span>
  </p>

  {#if editing && !holding && !over}
    <!-- svelte-ignore a11y_autofocus -- the box opens because the person asked to change the words -->
    <textarea
      bind:value={text}
      autofocus
      rows="3"
      aria-label="The words"
      class="field text-body w-full resize-y px-3 py-2"></textarea>
  {:else if items.length}
    {@const Tag = r.shape === 'plan' ? 'ol' : 'ul'}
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
      class="copyable bg-accent-surface text-body ms-auto w-fit max-w-full rounded-12 rounded-se-4 px-3 py-1.5 whitespace-pre-wrap"
    >
      {text}
    </p>
  {/if}

  {#if r.note && !over && !edited}
    <p class="text-content-muted text-caption">{r.note}</p>
  {/if}
  {#if r.stale && r.status === 'ready'}
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <p class="text-status-caution-label text-small min-w-0 flex-1 basis-56">
        {edited
          ? 'You changed this item after Uuli wrote this. Your edit is kept: check it still fits.'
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
    {#if r.checks.length}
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
      <!-- Words written before the item changed are not offered to send: Get it ready again, or edit. -->
      {#if sends && !outdated}
        <Button
          size="sm"
          variant={lead}
          {busy}
          disabled={!text.trim() || (r.checks.length > 0 && !checked)}
          onclick={send}
        >
          Send in Messages
        </Button>
      {:else if !outdated}
        <Button size="sm" variant={lead} disabled={!text.trim()} onclick={copy}>
          <Icon name="copy" size={14} /> Copy
        </Button>
      {/if}
      <Button size="sm" variant="secondary" onclick={toggleEdit}>
        {editing ? 'Done editing' : 'Edit'}
      </Button>
      {#if sends && !outdated}
        <Button size="sm" variant="quiet" disabled={!text.trim()} onclick={copy}>Copy</Button>
      {/if}
      <Button size="sm" variant="quiet" onclick={() => dismissReady(r.id)}>Not now</Button>
    </div>
    {#if said}<p class="text-content-secondary text-small" role="alert">{said}</p>{/if}
  {/if}
</div>
