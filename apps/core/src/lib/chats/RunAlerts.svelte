<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { alerts } from '#lib/settings/alerts.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  let { ticket }: { ticket: { id: string; parent: string } } = $props();
  let muted = $state<boolean>();
  let saving = $state(false);
  $effect(() => {
    const id = ticket.id;
    let stopped = false;
    function check() {
      void alerts({ type: 'runs' })
        .then(({ runs }) => {
          if (!stopped && !saving) muted = runs?.find((r) => r.runId === id)?.muted;
        })
        .catch(() => {});
    }
    check();
    window.addEventListener('focus', check);
    return () => {
      stopped = true;
      window.removeEventListener('focus', check);
    };
  });
  async function toggle() {
    const id = ticket.id;
    saving = true;
    try {
      const { runs } = await alerts({
        type: 'alerts.mute',
        chatId: ticket.parent,
        runId: id,
        muted: !muted
      });
      if (ticket.id === id) muted = runs?.find((r) => r.runId === id)?.muted;
    } catch {
      toast('Couldn’t change alerts. Check that the run is still active.');
    } finally {
      saving = false;
    }
  }
</script>

{#if muted !== undefined}
  {const label = $derived(muted ? 'Unmute this run' : 'Mute this run')}
  <button
    type="button"
    class="pressable flex shrink-0 gap-1 items-center rounded-8 px-2 py-1.5 text-small text-content-secondary hover:bg-surface-card-hover aria-pressed:bg-accent-surface aria-pressed:text-accent-label"
    title={label}
    aria-label={label}
    disabled={saving}
    aria-pressed={muted}
    onclick={toggle}
  >
    <Icon name="bell" size={16} />{#if muted}Muted{/if}
  </button>
{/if}
