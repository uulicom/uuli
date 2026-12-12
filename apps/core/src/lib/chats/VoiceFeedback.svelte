<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  let open = $state(false),
    busy = $state(false),
    what = $state(''),
    error = $state('');
  async function save() {
    busy = true;
    error = '';
    try {
      const r = await fetch('/api/writing', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'not-like-me', what })
      });
      if (!r.ok) {
        error = (await r.json()).error ?? 'Uuli could not save your correction.';
        return;
      }
      what = '';
      open = false;
      toast('Writing correction saved.');
    } catch {
      error = 'Uuli could not save your correction.';
    } finally {
      busy = false;
    }
  }
</script>

{#if open}
  <div class="flex w-full flex-col items-start gap-2">
    <label class="text-small w-full">
      What should sound different next time?
      <textarea maxlength={600} rows="2" class="field mt-1 w-full p-2" bind:value={what}></textarea>
    </label>
    <div class="flex gap-2">
      <Button size="sm" disabled={busy || !what.trim()} onclick={save}>
        Save writing correction
      </Button>
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => (open = false)}>
        Cancel
      </Button>
    </div>
    {#if error}<p role="alert" class="text-status-danger-label text-small">{error}</p>{/if}
  </div>
{:else}
  <Button size="sm" variant="quiet" onclick={() => (open = true)}>Not like me</Button>
{/if}
