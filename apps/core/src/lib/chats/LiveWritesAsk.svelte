<script lang="ts">
  import { readAgain } from './store.svelte.ts';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * Asks an older setup once whether a chat may change files (2026-12-07,
   * docs/decisions/2026-12-07_uuli-writes-on-the-mac.md). Shown only once reads are on. Either
   * answer is saved, so it is never asked again; Settings, Your AI changes it later.
   */
  let { chat, line }: { chat: string; line: string } = $props();
  let show = $state(false);
  let busy = $state(false);

  $effect(() => {
    void fetch('/api/live-writes')
      .then((r) =>
        r.ok ? (r.json() as Promise<{ asked: boolean; picked: boolean; reads: boolean }>) : null
      )
      .then((j) => (show = !!j && !j.asked && j.picked && j.reads))
      .catch(() => {});
  });

  async function answer(on: boolean) {
    busy = true;
    const target = chat;
    const saved = await runSave(
      () =>
        send<{ recorded: boolean }>('/api/settings/permissions', 'POST', {
          chat: target,
          line,
          id: 'liveWrites',
          allow: on,
          setup: true
        }),
      toast
    );
    if (saved) {
      show = false;
      if (!saved.value.recorded)
        toast('Choice saved. Uuli couldn’t add the confirmation to this chat.');
      else if (!(await readAgain(target))) toast('Choice saved. Reopen the chat to see it.');
    }
    busy = false;
  }
</script>

{#if show}
  <ActionCard
    {busy}
    icon="pencil"
    label="Permission requested"
    title="Let Uuli change files when you ask?"
    class="mx-auto mb-2 w-full max-w-[44rem]"
  >
    <p class="text-small min-w-0 flex-1">
      This lets Uuli change files in folders you allow. When a change needs your approval, you can
      review it here first. You can undo changes.
    </p>
    <div class="action-footer">
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void answer(false)}>
        Not now
      </Button>
      <Button variant="primary" size="sm" disabled={busy} onclick={() => void answer(true)}>
        Let Uuli change files
      </Button>
    </div>
  </ActionCard>
{/if}
