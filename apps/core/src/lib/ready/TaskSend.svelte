<script lang="ts">
  import { ready, refreshReady, undoSend } from '#lib/ready/ready.svelte.ts';
  import { runUndo } from '#lib/ui/undo.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  const pending = $derived(
    ready.list.filter(
      (r) => r.id.startsWith('task:') && (r.status === 'sending' || r.status === 'going')
    )
  );
  let now = $state(Date.now());
  $effect(() => {
    if (!pending.length) return;
    now = Date.now();
    const timer = setInterval(() => {
      now = Date.now();
      void refreshReady();
    }, 1000);
    return () => clearInterval(timer);
  });
</script>

{#if pending.length}
  <div class="fixed inset-be-5 inset-x-0 z-50 flex flex-col gap-2 items-center pointer-events-none">
    {#each pending as r (r.id)}
      <div
        class="pointer-events-auto text-small shadow-3 bg-surface-inset border border-border-control rounded-12 flex items-center gap-3 py-2 ps-4 pe-2"
        role="status"
      >
        Sending to {r.to_handle} in Messages
        {#if r.status === 'sending'}
          <span aria-hidden="true" class="tabular-nums">
            {Math.max(0, Math.ceil((Date.parse(r.send_at ?? '') - now) / 1000))}s
          </span>
          <Button
            size="sm"
            variant="secondary"
            onclick={() => void runUndo(() => undoSend(r.id), toast)}
          >
            Undo
          </Button>
        {/if}
      </div>
    {/each}
  </div>
{/if}
