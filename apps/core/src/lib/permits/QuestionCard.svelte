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
  const replies = $derived(
    selections.map((s, i) => {
      const note = custom[i].trim();
      if (!note) return s;
      return questions[i].multiple ? [...new Set([...s, note])] : [note];
    })
  );
  const instant = $derived(
    !ask.recovered &&
      questions.length === 1 &&
      !questions[0].multiple &&
      !!questions[0].choices.length
  );
  const ready = $derived(replies.every((r) => r.length > 0));

  function choose(i: number, value: string) {
    if (busy) return;
    if (!questions[i].multiple) custom[i] = '';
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
  async function reply(send: boolean) {
    if (busy || (send && !ready)) return;
    busy = true;
    problem = '';
    try {
      await answer(ask, send, false, undefined, undefined, send ? replies : undefined);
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
      {#if instant && !custom[0].trim()}<p class="text-content-secondary text-caption">
          Choose an option to reply, or type your own below.
        </p>{/if}
      {#if question.multiple}<p class="text-content-secondary text-caption">
          Choose all that apply or write your own answer.
        </p>{/if}
      {#each question.choices as choice (choice.label)}
        <button
          type="button"
          aria-pressed={selections[i].includes(choice.label) &&
            (question.multiple || !custom[i].trim())}
          class="group pressable flex items-center gap-3 rounded-8 border border-border-control bg-surface-page hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:border-accent-label px-3 py-2 text-start wrap-anywhere"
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
          {#if instant}<span
              class="text-content-secondary group-hover:text-accent-label group-focus-visible:text-accent-label"
            >
              <Icon name="arrow-right" size={16} />
            </span>{:else if selections[i].includes(choice.label) && (question.multiple || !custom[i].trim())}<Icon
              name="check"
              size={16}
            />{/if}
        </button>
      {/each}
      <textarea
        rows="1"
        title="Enter to send, Shift+Enter for a new line"
        class="peer focus-visible:outline-none focus:border-accent-label rounded-8 min-w-0 border border-border-control bg-surface-page px-3 py-2"
        maxlength={input ? 40000 : 2000}
        placeholder={question.multiple
          ? 'Add a note or type your answer'
          : question.choices.length
            ? 'Or type a custom reply…'
            : 'Type your answer'}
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
      <span class="invisible peer-focus:visible text-caption text-content-secondary">
        Enter to send · Shift+Enter for new line
      </span>
    </fieldset>
  {/each}
  {#if problem}<p role="alert" class="text-status-danger-label text-small">{problem}</p>{/if}
  <div class="flex flex-wrap items-center gap-2">
    {#if !instant || custom[0].trim()}<Button
        size="sm"
        disabled={busy || !ready}
        onclick={() => reply(true)}
      >
        {ask.recovered
          ? 'Send in new turn'
          : questions.length === 1
            ? 'Send answer'
            : 'Send answers'}
      </Button>{/if}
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
