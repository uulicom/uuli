<script lang="ts">
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  // "Let Uuli read <folder>?" under an answer whose read tool could not open that folder. One press
  // adds it the way Settings would (a folder not picked joins the picked folders; a titles-only
  // folder is read in full) and asks the question again. Not now leaves everything as it was.
  // Decision: docs/decisions/2026-12-10_a-chat-offers-the-folder-it-could-not-read.md.
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import type { ReadAsk } from './read-asks.ts';
  import { readFolder } from './store.svelte.ts';

  let {
    asks,
    chat,
    answer,
    latest = false
  }: { asks: ReadAsk[]; chat: string; answer: string; latest?: boolean } = $props();

  let pending = $state<string>();
  const busy = $derived(pending !== undefined);
  /** Answers given on this page, by path, until the chat's next read shows them. */
  let said = $state<Record<string, 'yes' | 'no'>>({});

  const answerOf = (a: ReadAsk) => said[a.path] ?? a.answer;

  async function reply(a: ReadAsk, yes: boolean, proceed = false) {
    if (busy) return;
    pending = a.path;
    try {
      if (await readFolder(chat, answer, a.path, yes, proceed)) said[a.path] = yes ? 'yes' : 'no';
    } finally {
      pending = undefined;
    }
  }
</script>

{#each asks as a (a.path)}
  {const done = $derived(answerOf(a))}
  {#if done}
    <p class="text-small text-content-secondary flex items-start gap-2">
      <Icon name="check" size={15} />
      {done === 'yes' ? 'You let Uuli read ' : 'You declined read access to '}{a.shown}.
    </p>
  {:else}
    <ActionCard
      busy={pending === a.path}
      approval
      icon="folder-plus"
      label="Folder access"
      title={a.shown}
      tone="review"
    >
      <div class="flex flex-col gap-0.5">
        <p class="text-small font-semibold">
          {#if a.kind === 'titles'}
            Let Uuli read the files in <span class="font-medium">{a.shown}</span>?
          {:else}
            Let Uuli read <span class="font-medium">{a.shown}</span>?
          {/if}
        </p>
        <p class="text-small text-content-muted">
          {#if a.kind === 'titles'}
            Access now covers titles and dates only. This lets Uuli read file contents for this and
            future requests.
          {:else}
            It joins your picked folders, so Uuli reads it like the others.
          {/if}
        </p>
      </div>
      <div class="action-footer">
        {#if latest}
          <Button size="sm" disabled={busy} onclick={() => void reply(a, true, true)}>
            {scopeLabels.continue}
          </Button>
        {/if}
        <Button
          variant={latest ? 'secondary' : 'primary'}
          size="sm"
          disabled={busy}
          onclick={() => void reply(a, true)}
        >
          <Icon name="folder-plus" size={16} />
          {latest ? 'Allow only' : a.kind === 'titles' ? 'Read its files' : 'Add folder'}
        </Button>
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(a, false)}>
          {scopeLabels.no}
        </Button>
      </div>
    </ActionCard>
  {/if}
{/each}
