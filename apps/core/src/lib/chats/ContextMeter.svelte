<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { onDestroy, tick } from 'svelte';
  import { Portal } from 'bits-ui';
  import { Refused } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import UsageRing from './UsageRing.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { AI_NAME } from './progress.ts';
  import { contextLabels, remaining, type ContextReport } from './context.ts';
  import type { Line } from './thread.ts';

  let {
    lines,
    live,
    thinking,
    oncompact
  }: {
    lines: Line[];
    live?: ContextReport;
    thinking: boolean;
    oncompact: (answer: string, focus: string, signal: AbortSignal) => Promise<void>;
  } = $props();

  const uid = $props.id();
  const last = $derived(lines.findLast((m) => m.role === 'uuli'));
  const report = $derived((thinking ? live : undefined) ?? last?.trail?.contextReport);
  const percent = $derived(report?.window ? remaining(report.window) : undefined);
  const rows = $derived.by(() => {
    const counts = report?.window?.categories;
    if (!counts) return [];
    return (Object.keys(contextLabels) as (keyof typeof contextLabels)[])
      .flatMap((key) => {
        const tokens = counts[key];
        return tokens ? [{ label: contextLabels[key], tokens }] : [];
      })
      .sort((a, b) => b.tokens - a.tokens);
  });
  let explain = $state(false);
  const short = $derived(report && !report.limited && report.included < report.earlier);
  const pending = $derived(!thinking && last?.trail?.carry !== undefined);
  const low = $derived(percent !== undefined && percent <= 25);
  const available = $derived(last && !thinking && !report?.limited && !pending);
  const title = $derived(
    pending
      ? 'Ready for your next message'
      : [
          report && AI_NAME[report.provider],
          thinking && live ? 'This reply' : last ? 'Last reply' : 'No context report yet',
          !pending && short && 'History shortened',
          available && 'Compact context'
        ]
          .filter(Boolean)
          .join(' · ')
  );

  let dialog: HTMLDialogElement;
  let field = $state<HTMLTextAreaElement>();
  let trigger = $state<HTMLButtonElement>();
  let keyboardOpen = false;
  let request = $state<AbortController>();
  const busy = $derived(!!request);
  onDestroy(() => request?.abort());
  // WebKit otherwise tabs through the window and the dialog itself.
  function cycle(event: KeyboardEvent) {
    if (event.key !== 'Tab') return;
    const controls = dialog.querySelectorAll<HTMLElement>('button:enabled, textarea');
    const first = controls[0],
      last = controls[controls.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && event.target === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function cancel() {
    request?.abort();
    dialog.close();
  }
  let focus = $state('');
  let answer = $state('');
  let failure = $state('');
  function show(event: MouseEvent) {
    if (busy) return;
    keyboardOpen = event.detail === 0;
    explain = false;
    answer = available ? (last?.id ?? '') : '';
    failure = focus = '';
    dialog.showModal();
    if (answer) void tick().then(() => field?.focus());
  }

  async function compact() {
    if (busy || !answer) return;
    if (!available || last?.id !== answer) {
      failure = 'The chat changed. Reopen this dialog to compact the latest messages.';
      return;
    }
    const controller = new AbortController();
    request = controller;
    failure = '';
    try {
      await oncompact(answer, focus.trim(), controller.signal);
      dialog.close();
    } catch (e) {
      if (controller.signal.aborted) return;
      failure =
        e instanceof Refused && e.status === 413
          ? 'A message is too large for this model. Try one with a larger context window.'
          : e instanceof Refused && e.status === 403
            ? 'Compaction needs an AI with access to this conversation.'
            : e instanceof Refused && e.status === 409
              ? 'The chat changed. Reopen this dialog and try again.'
              : 'Couldn’t compact this chat. Try again.';
    } finally {
      request = undefined;
      await tick();
      if (dialog?.open) field?.focus();
    }
  }
</script>

<button
  bind:this={trigger}
  type="button"
  class="text-caption hover:bg-surface-card-hover hover:text-content-primary inline-flex items-center gap-1 rounded-6 px-1 py-0.5 tabular-nums {!pending &&
  (low || short)
    ? 'text-status-caution-label'
    : 'text-content-muted'}"
  aria-haspopup="dialog"
  {title}
  onclick={show}
>
  {#if pending}
    Context compacted
  {:else}
    <UsageRing left={percent} />
    {#if percent !== undefined}{report?.provider === 'claude' ? '≈' : ''}{percent}% context{:else}Context{/if}
    {#if low && available}
      <span class="@max-[380px]:sr-only">· Compact</span><span
        class="hidden @max-[380px]:inline-flex"
      >
        <Icon name="compact" size={14} />
      </span>{:else if short}
      · Shortened{:else if report?.compacted}
      · Compacted{/if}
  {/if}
</button>

<Portal>
  <dialog
    bind:this={dialog}
    onkeydown={cycle}
    aria-labelledby={uid}
    class="bg-surface-card text-content-primary text-body border-border-control m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-16 border p-5 text-start shadow-3 backdrop:bg-surface-window/70"
    oncancel={(event) => {
      event.preventDefault();
      cancel();
    }}
    onclose={() => {
      focus = failure = answer = '';
      if (keyboardOpen) trigger?.focus();
      else trigger?.blur();
    }}
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-heading font-semibold" id={uid}>{answer ? 'Compact context' : 'Context'}</h2>
      {#if report?.window && percent !== undefined}
        <div class="flex items-center gap-2.5 text-end tabular-nums">
          <div>
            <p class="text-small font-medium">
              {report.provider === 'claude' ? '≈' : ''}{percent}% left
            </p>
            <p class="text-caption text-content-secondary">
              {report.provider === 'claude' ? '≈' : ''}{report.window.used.toLocaleString()} of {report.window.limit.toLocaleString()}
              tokens
            </p>
          </div>
          <span class={low ? 'text-status-caution-label' : 'text-accent-label'}>
            <UsageRing left={percent} size={44} />
          </span>
        </div>
      {/if}
    </div>
    {#if report?.window}
      <section
        class="border-border-subtle mt-4 border-t pt-3 text-small"
        aria-label="Context usage"
      >
        {#if rows.length}
          <div class="flex items-center justify-between gap-2">
            <h3 class="font-medium">What's using context</h3>
            <button
              type="button"
              class="text-caption text-accent-label hover:bg-surface-card-hover rounded-6 inline-flex items-center gap-1 px-1.5 py-1"
              aria-expanded={explain}
              aria-label={report.provider === 'codex'
                ? 'About Uuli’s Codex estimates'
                : report.provider === 'agy'
                  ? 'About Antigravity’s estimates'
                  : 'About Claude’s estimates'}
              onclick={() => (explain = !explain)}
            >
              {report.provider === 'codex'
                ? 'Estimate'
                : report.provider === 'agy'
                  ? 'Antigravity estimate'
                  : 'Claude estimate'}
              <Icon name="info" size={15} />
            </button>
          </div>
          {#if explain}
            <p class="text-caption text-content-secondary bg-surface-card-hover rounded-8 mt-1 p-2">
              {#if report.provider === 'codex'}
                Codex gives us the total, but we wish it shared the breakdown too. 😉 Uuli estimates
                each category from the text it sends and the reply size. Unattributed context is
                what remains after those estimates. It can include provider instructions, tools,
                images and estimation error.
              {:else}
                Claude estimates these categories locally. Tool results and Uuli background can
                count toward the conversation. The estimates may not add up to the total.
              {/if}
            </p>
          {/if}
          <dl class="mt-2 grid gap-1.5">
            {#each rows as row}
              <div class="flex items-center justify-between gap-3">
                <dt class="text-content-secondary">{row.label}</dt>
                <dd class="tabular-nums">{row.tokens.toLocaleString()}</dd>
              </div>
            {/each}
          </dl>
        {:else}
          <p class="text-caption text-content-secondary">
            No breakdown was recorded for this reply.
          </p>
        {/if}
        {#if report.window.reserve}
          <p class="text-caption text-content-secondary mt-2">
            Claude reserves about {report.window.reserve.toLocaleString()} tokens for compaction.
          </p>
        {/if}
      </section>
    {/if}
    <div class="bg-accent-surface rounded-8 mt-4 px-3 py-2.5">
      <div class="flex flex-wrap items-center justify-between gap-1 text-small font-medium">
        <span class="inline-flex items-center gap-1.5">
          <Icon name="memory" size={16} /> Uuli memory
        </span>
        <span class="text-accent-label text-caption">Outside context</span>
      </div>
      <p class="text-caption text-content-secondary mt-1">
        Memory stored on your {platform.words.computer} uses no context. Only the details Uuli includes
        in a prompt or returns from a lookup count.
      </p>
    </div>
    {#if answer}
      <form
        class="mt-4 grid gap-4"
        onsubmit={(event) => {
          event.preventDefault();
          void compact();
        }}
      >
        <label class="grid gap-2">
          <span class="flex items-baseline gap-2 font-medium">
            What to keep <span class="text-caption text-content-secondary font-normal">
              Optional
            </span>
          </span>
          <textarea
            bind:this={field}
            bind:value={focus}
            readonly={busy}
            rows="3"
            maxlength="4000"
            class="field min-h-20 w-full resize-y px-3 py-2"
            placeholder="Decisions, open questions and next steps"></textarea>
        </label>
        {#if failure}<p role="alert" class="text-small text-status-danger-label">{failure}</p>{/if}
        <div class="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onclick={cancel}>Cancel</Button>
          <Button type="submit" {busy}>
            {#if !busy}<Icon name="compact" size={16} stroke={2} />{/if}{busy
              ? 'Compacting…'
              : 'Compact'}
          </Button>
        </div>
      </form>
    {:else}
      <p class="text-content-secondary text-small mt-4">
        {#if pending}Context compacted. Ready for your next message.
        {:else if thinking}You can compact context after the reply.
        {:else if report?.limited}This reply did not include earlier messages.
        {:else}Context usage appears here when your AI reports it.{/if}
      </p>
      <div class="flex justify-end mt-4">
        <Button variant="secondary" onclick={cancel}>Done</Button>
      </div>
    {/if}
  </dialog>
</Portal>
