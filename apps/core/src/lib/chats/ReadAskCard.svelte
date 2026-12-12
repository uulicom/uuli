<script lang="ts">
  import ActionCard from '#lib/chats/ActionCard.svelte';
  // "Let Uuli read <folder>?" under an answer whose read tool could not open that folder. One press
  // adds it the way Settings would (a folder not picked joins the picked folders; a titles-only
  // folder is read in full) and asks the question again. Not now leaves everything as it was.
  // Decision: docs/decisions/2026-12-10_a-chat-offers-the-folder-it-could-not-read.md.
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import type { ReadAsk } from './read-asks.ts';
  import { readFolder } from './store.svelte.ts';

  let { asks, chat, answer }: { asks: ReadAsk[]; chat: string; answer: string } = $props();

  let busy = $state(false);
  /** Answers given on this page, by path, until the chat's next read shows them. */
  let said = $state<Record<string, 'yes' | 'no'>>({});

  const answerOf = (a: ReadAsk) => said[a.path] ?? a.answer;

  async function reply(a: ReadAsk, yes: boolean) {
    busy = true;
    said[a.path] = yes ? 'yes' : 'no';
    if (!(await readFolder(chat, answer, a.path, yes))) delete said[a.path];
    busy = false;
  }
</script>

{#each asks as a (a.path)}
  {@const done = answerOf(a)}
  <ActionCard
    icon="folder-plus"
    label={done === 'yes' ? 'Access allowed' : done === 'no' ? 'No changes' : 'Folder access'}
    title={a.shown}
    tone={done === 'yes' ? 'done' : done === 'no' ? 'neutral' : 'review'}
  >
    {#if done === 'yes'}
      <p class="text-small flex items-center gap-1.5">
        <Icon name="check" size={16} />
        Uuli reads <span class="font-medium">{a.shown}</span> now.
      </p>
    {:else if done === 'no'}
      <p class="text-small text-content-muted">
        Left <span class="font-medium">{a.shown}</span> as it was.
      </p>
    {:else}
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
            It joins your picked folders, so Uuli reads it like the others, then asks again.
          {/if}
        </p>
      </div>
      <div class="action-footer">
        <Button size="sm" disabled={busy} onclick={() => void reply(a, true)}>
          <Icon name="folder-plus" size={16} />
          {a.kind === 'titles' ? 'Read its files' : 'Add folder'}
        </Button>
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(a, false)}>
          Not now
        </Button>
      </div>
    {/if}
  </ActionCard>
{/each}
