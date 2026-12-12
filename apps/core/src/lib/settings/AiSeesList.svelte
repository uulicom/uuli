<script lang="ts">
  import { api, get } from '#lib/api.ts';
  import SwitchCard from './SwitchCard.svelte';

  // Their words reach the AI fenced and marked as not instructions; the fence lowers the risk, it
  // does not remove it.
  const MORE =
    'Their words go to your AI marked as what other people wrote, to use only as context. A message that looks written to steer an AI stays on this computer. Your AI can close an item or set its date only when you ask, and every change shows on Your list with Undo.';

  let checked = $state<boolean | null>(null);
  let failed = $state(false);

  $effect(() => {
    void get<{ on: boolean }>('/api/ai-list')
      .then((j) => (checked = j.on))
      .catch(() => (failed = true));
  });
</script>

<SwitchCard label="Let my AI see my list" more={MORE} bind:checked {failed} save={api.setAiList}>
  The AI you connected sees what people asked of you, in their words, so it can help close them. It
  can mark items done and set dates. You see every change on Your list, with Undo.
</SwitchCard>
