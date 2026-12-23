<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  // The developer's switch for "What this turn saw" under each chat answer, and the button that
  // removes every trace kept. Decision: docs/decisions/2026-12-09_a-chat-turn-shows-what-it-saw.md.
  import { api, get } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import SwitchCard from './SwitchCard.svelte';

  let checked = $state<boolean | null>(null);
  // Development only: the built app has no debug switch, so the row is not shown there.
  let available = $state(false);
  let failed = $state(false);
  let clearing = $state(false);

  $effect(() => {
    void get<{ on: boolean; available?: boolean }>('/api/chat-debug')
      .then((j) => {
        checked = j.on;
        available = j.available === true;
      })
      .catch(() => (failed = true));
  });

  async function clear() {
    clearing = true;
    const done = await runSave(api.clearChatDebug, toast);
    clearing = false;
    if (done) toast('Debug traces cleared.');
  }
</script>

{#if available}
  <SwitchCard
    label="Show what each chat turn saw (debug)"
    bind:checked
    {failed}
    save={api.setChatDebug}
  >
    For developers. While on, each chat answer keeps, on this {platform.words.computer}, what was
    sent to your AI word for word, what was held back or cut from it, and the tools it called, and
    shows them under "What this turn saw". Traces stay until you clear them, delete their chat or
    forget anything.
    {#snippet below()}
      <div class="mt-2">
        <Button variant="quiet" size="sm" busy={clearing} onclick={() => void clear()}>
          Clear debug traces
        </Button>
      </div>
    {/snippet}
  </SwitchCard>
{/if}
