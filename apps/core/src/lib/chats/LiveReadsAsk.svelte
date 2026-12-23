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
  let show = $state(true);
  let busy = $state(false);
  const w = $derived(platform.words);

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
    label="File access"
    title="Let Uuli open files when you ask?"
    class="mx-auto mb-2 w-full max-w-[44rem]"
  >
    <p class="text-small min-w-0 flex-1">
      {#if platform.os === 'win32'}
        On future questions, Uuli can open files and folders, read repository history, open past
        sessions in your other AI apps or check saved chat alerts when you ask. You can change this
        in Settings under Actions & permissions.
      {:else}
        This lets Uuli open files when you ask: a file, a folder, a repo's history, your calendar,
        messages and mail, or a past session in another AI app, on this {w.computer}, for that one
        question. It never opens key or password files. A session can show a key you or a command
        printed there. Nothing it opens is kept.
      {/if}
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
