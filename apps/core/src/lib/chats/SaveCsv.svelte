<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { csvBlocks } from './csv.ts';
  let { chat, line, text }: { chat: string; line: string; text: string } = $props();
  const blocks = $derived(csvBlocks(text));
  let pending = $state<number>();
  const busy = $derived(pending !== undefined);
  let saved = $state<Record<number, string>>({});
  let failed = $state<number>();
  async function save(index: number) {
    if (busy) return;
    pending = index;
    failed = undefined;
    try {
      const result = await send<{ name: string }>(
        '/api/chats/' + encodeURIComponent(chat),
        'POST',
        { saveCsv: { line, index } },
        { 'x-uuli-save': 'csv' }
      );
      saved[index] = result.name;
    } catch {
      failed = index;
    } finally {
      pending = undefined;
    }
  }
</script>

{#each blocks as _, index}
  <div class="text-caption text-content-secondary flex flex-wrap items-center gap-2" role="status">
    {#if saved[index]}
      Saved {saved[index]} in Uuli Drafts. Undo in Settings, under What Uuli changed.
    {:else}
      <Button
        variant="secondary"
        size="sm"
        busy={pending === index}
        disabled={busy}
        onclick={() => save(index)}
      >
        Save CSV{blocks.length > 1 ? ' ' + (index + 1) : ''}
      </Button>
      {failed === index
        ? 'Couldn’t save. Check file permissions or copy the CSV.'
        : 'To Uuli Drafts'}
    {/if}
  </div>
{/each}
