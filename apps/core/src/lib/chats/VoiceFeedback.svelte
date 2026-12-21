<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  let { slot, onsaved }: { slot: string; onsaved?: () => void } = $props();
  const draft = $derived(unfinished(slot));
  let open = $state(false),
    busy = $state(false),
    error = $state('');
  async function save() {
    busy = true;
    error = '';
    try {
      const r = await fetch('/api/writing', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'not-like-me', what: draft.text })
      });
      if (!r.ok) {
        error = (await r.json()).error ?? 'Uuli could not save your correction.';
        return;
      }
      draft.clear();
      open = false;
      onsaved?.();
      toast('Writing correction saved.');
    } catch {
      error = 'Uuli could not save your correction.';
    } finally {
      busy = false;
    }
  }
</script>

{#if open}
  <ActionCard
    {busy}
    icon="sparkle"
    label="Writing feedback"
    title="Help Uuli match your voice"
    class="w-full"
  >
    <label class="text-small w-full">
      What should sound different next time?
      <textarea
        maxlength={600}
        rows="2"
        class="field mt-1 w-full p-2"
        disabled={busy}
        bind:value={draft.text}></textarea>
    </label>
    <div class="action-footer">
      <Button size="sm" disabled={busy || !draft.text.trim()} onclick={save}>
        Save writing correction
      </Button>
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => (open = false)}>
        Cancel
      </Button>
    </div>
    {#if error}<p role="alert" class="text-status-danger-label text-small">{error}</p>{/if}
  </ActionCard>
{:else}
  <Button size="sm" variant="quiet" onclick={() => (open = true)}>Not like me</Button>
{/if}
