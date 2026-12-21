<script lang="ts">
  import { readAgain } from './store.svelte.ts';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import { send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * Asks an older setup once whether a chat may open files (2026-12-07,
   * docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md). Either answer is saved, so it is
   * never asked again; Settings, Your AI changes it later. A new setup was asked on its access
   * screen, so this never shows there.
   */
  let { chat, line }: { chat: string; line: string } = $props();
  let show = $state(false);
  let busy = $state(false);
  const w = $derived(platform.words);

  $effect(() => {
    void fetch('/api/live-reads')
      .then((r) => (r.ok ? (r.json() as Promise<{ asked: boolean; picked: boolean }>) : null))
      .then((j) => (show = !!j && !j.asked && j.picked))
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
          id: 'liveReads',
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
    icon="eye"
    label="Permission requested"
    title="Let Uuli open files when you ask?"
    class="mx-auto mb-2 w-full max-w-[44rem]"
  >
    <p class="text-small min-w-0 flex-1">
      This lets Uuli open files when you ask: a file, a folder, a repo's history, your calendar,
      messages and mail, on this {w.computer}, for that one question. Never keys or passwords, and
      nothing it opens is kept.
    </p>
    <div class="action-footer">
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void answer(false)}>
        Not now
      </Button>
      <Button variant="primary" size="sm" disabled={busy} onclick={() => void answer(true)}>
        Let Uuli open files
      </Button>
    </div>
  </ActionCard>
{/if}
