<script lang="ts">
  import { untrack } from 'svelte';
  import QuestionDetail from '#lib/chats/QuestionDetail.svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import WorkerIdentity from '#lib/chats/WorkerIdentity.svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { answer } from './permits.svelte.ts';
  import type { PermitAsk, ProviderQuestion } from './types.ts';

  let { ask, questions }: { ask: PermitAsk; questions: ProviderQuestion[] } = $props();
  let selections = $state<string[][]>(untrack(() => questions.map(() => [])));
  let custom = $state<string[]>(untrack(() => questions.map(() => '')));
  let busy = $state(false);
  let problem = $state('');
  const input = $derived(ask.local?.workflowInput);
  let selected = $state<string[]>(
    untrack(() => input?.builders?.filter((b) => b.suggested).map((b) => b.id) ?? [])
  );
  let note = $state('');
  let showReply = $state(false);
  const replying = $derived(!input?.builders || showReply);
  const replies = $derived(selections.map((s, i) => (custom[i].trim() ? [custom[i].trim()] : s)));
  const instant = $derived(
    !ask.recovered &&
      questions.length === 1 &&
      !questions[0].multiple &&
      !!questions[0].choices.length
  );
  const ready = $derived(replies.every((r) => r.length > 0));

  function choose(i: number, value: string) {
    if (busy) return;
    custom[i] = '';
    const before = selections[i];
    selections[i] = questions[i].multiple
      ? before.includes(value)
        ? before.filter((v) => v !== value)
        : [...before, value]
      : [value];
    if (instant) void reply(true);
  }
  async function retryFromFiles() {
    if (!input || busy) return;
    custom[0] =
      'Recheck the current files and any teammate replies. Verify what has already been applied and retry the affected checks in this checkout. If a check needs another workstream, identify the missing dependency and hand that check to the integration step. Respect all permission limits and report any remaining failures.';
    await reply(true);
  }
  async function reply(send: boolean, handBack = false) {
    if (busy || (send && (handBack ? !selected.length : !ready))) return;
    busy = true;
    problem = '';
    try {
      await answer(
        ask,
        send,
        false,
        undefined,
        undefined,
        handBack ? { builders: selected, note } : send ? replies : undefined
      );
    } catch {
      problem = input
        ? 'Couldn’t update this run. Check the latest question and try again.'
        : ask.recovered
          ? 'Check that this chat is idle and its AI can read text, then try again.'
          : send
            ? 'Couldn’t send this answer. Check for sensitive text or a cancelled request.'
            : 'Couldn’t stop the turn. Check whether it has already ended.';
    } finally {
      busy = false;
    }
  }
</script>

{#snippet avatar()}
  {#if input?.worker?.spec}
    <WorkerIdentity spec={input.worker.spec} size={40} iconOnly />
  {:else if input?.worker}
    <AgentFace agent={input.worker} size={40} />
  {/if}
{/snippet}

<ActionCard
  {busy}
  icon="chat"
  avatar={input?.worker ? avatar : undefined}
  label={input?.workerName ?? ask.server + ' · Your input'}
  badge={input?.stageName}
  title={questions.length === 1 ? questions[0].question : 'A few questions before continuing'}
>
  {#if ask.recovered}
    <p class="text-small text-content-secondary">
      The earlier turn ended. Your reply starts a new turn in Plan mode with this chat’s current AI.
      Any action needs fresh approval.
    </p>
  {/if}
  {#each questions as question, i (question.id)}
    <fieldset disabled={busy} class="flex min-w-0 flex-col gap-2 text-small">
      <legend class={questions.length === 1 ? 'sr-only' : 'mb-2 font-semibold'}>
        {question.question}
      </legend>
      {#if question.detail && question.detail !== question.question}
        <QuestionDetail detail={question.detail} />
      {/if}
      {#if input?.builders}
        {#if !replying}
          <div class="flex flex-col gap-2">
            <p class="font-semibold">Send back for changes</p>
            <p class="text-caption text-content-secondary">
              Choose who should fix this. Each builder uses their original working copy and
              permissions. The team will combine the changes and {input.workerName} will review again.
            </p>
            <div
              class="flex flex-col divide-y divide-border-control rounded-8 border border-border-control bg-surface-page"
            >
              {#each input.builders as builder (builder.id)}
                <label
                  class="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-surface-card-hover has-checked:bg-accent-surface"
                >
                  <input
                    type="checkbox"
                    class="mt-1 shrink-0 accent-accent-label"
                    bind:group={selected}
                    value={builder.id}
                  />
                  <span class="min-w-0 wrap-anywhere">
                    <span class="font-semibold">{builder.worker}</span> · {builder.name}
                    {#if builder.suggested}<span class="ms-1 text-caption text-accent-label">
                        Suggested
                      </span>{/if}
                    {#if builder.files.length}<span
                        class="block text-caption text-content-secondary"
                      >
                        {builder.files.join(' · ')}
                      </span>{/if}
                  </span>
                </label>
              {/each}
            </div>
            <textarea
              rows="1"
              maxlength="2000"
              class="focus-visible:outline-none focus:border-accent-label rounded-8 min-w-0 border border-border-control bg-surface-page px-3 py-2"
              aria-label="Instructions for builders"
              placeholder="Add instructions for the selected builders (optional)"
              bind:value={note}></textarea>
          </div>
        {:else}
          <p class="text-caption text-content-secondary">
            Replies go to {input.workerName}. Use Send back for changes to start a revision.
          </p>
        {/if}
      {/if}
      {#if replying}
        {#if question.multiple}<p class="text-content-secondary text-caption">
            Choose all that apply or write your own answer.
          </p>{/if}
        {#each question.choices as choice (choice.label)}
          <button
            type="button"
            aria-pressed={selections[i].includes(choice.label) && !custom[i].trim()}
            class="pressable flex items-center gap-3 rounded-8 border border-border-control bg-surface-page hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:border-accent-label px-3 py-2 text-start wrap-anywhere"
            onclick={() => choose(i, choice.label)}
          >
            <span class="min-w-0 flex-1">
              <span class="font-semibold">{choice.label}</span>
              {#if choice.recommended}
                <span
                  class="ms-1 inline-block rounded-6 bg-accent-surface px-1.5 py-0.5 text-caption font-semibold text-accent-label"
                >
                  Recommended
                </span>
              {/if}
              {#if choice.description}<span class="block text-caption text-content-secondary">
                  {choice.description}
                </span>{/if}
            </span>
            {#if instant}<Icon
                name="arrow-right"
                size={16}
              />{:else if selections[i].includes(choice.label) && !custom[i].trim()}<Icon
                name="check"
                size={16}
              />{/if}
          </button>
        {/each}
        <textarea
          rows="1"
          title="Enter to send, Shift+Enter for a new line"
          class="focus-visible:outline-none focus:border-accent-label rounded-8 min-w-0 border border-border-control bg-surface-page px-3 py-2"
          maxlength={input ? 40000 : 2000}
          placeholder={question.choices.length ? 'Or type a custom reply…' : 'Type your answer'}
          aria-label={'Your answer to ' + question.question}
          bind:value={custom[i]}
          onkeydown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              if (!event.repeat) void reply(true);
            }
          }}></textarea>
      {/if}
    </fieldset>
  {/each}
  {#if problem}<p role="alert" class="text-status-danger-label text-small">{problem}</p>{/if}
  <div class="flex flex-wrap items-center gap-2">
    {#if !replying}
      <Button size="sm" disabled={busy || !selected.length} onclick={() => reply(true, true)}>
        {selected.length === 1
          ? 'Send to ' + input?.builders?.find((b) => b.id === selected[0])?.worker
          : selected.length
            ? 'Send to ' + selected.length + ' builders'
            : 'Send back for changes'}
      </Button>
    {:else}
      <Button size="sm" disabled={busy || !ready} onclick={() => reply(true)}>
        {ask.recovered
          ? 'Send in new turn'
          : questions.length === 1
            ? 'Send answer'
            : 'Send answers'}
      </Button>
    {/if}
    {#if input?.builders}
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onclick={() => (showReply = !showReply)}
      >
        {replying ? 'Send back for changes' : 'Reply to ' + input.workerName}
      </Button>
    {/if}
    {#if input?.retryFiles}
      <Button size="sm" variant="secondary" disabled={busy} onclick={retryFromFiles}>
        Recheck files and retry
      </Button>
    {/if}
    <Button size="sm" variant="quiet" disabled={busy} onclick={() => reply(false)}>
      {input ? 'Cancel run' : ask.recovered ? 'Dismiss' : 'Cancel and stop'}
    </Button>
  </div>
</ActionCard>
