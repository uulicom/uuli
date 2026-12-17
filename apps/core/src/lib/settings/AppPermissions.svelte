<script lang="ts">
  import { onMount } from 'svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  let grants = $state<{ id: string; app: string; path: string; always: boolean }[]>([]);
  async function load() {
    const r = await fetch('/api/permits?apps=1');
    if (!r.ok) throw new Error();
    grants = (await r.json()).grants;
  }
  onMount(() => {
    void load().catch(() => toast('Couldn’t load app permissions.'));
  });
  async function forget(app: string) {
    try {
      await send('/api/permits', 'POST', { forget: app });
      await load();
    } catch {
      toast('Couldn’t update app permissions. Try again.');
    }
  }
</script>

{#if grants.length}
  <div class="flex flex-col gap-2 px-4 py-3">
    <h3 class="text-body font-medium">Applications</h3>
    {#each grants as grant (grant.id)}
      <div class="flex items-center justify-between gap-2 text-small">
        <span class="min-w-0 wrap-anywhere">
          {grant.app} · {grant.always ? 'All chats' : 'Approved chats until restart'}<span
            class="block text-caption text-content-muted"
          >
            {grant.path}
          </span>
        </span>
        <Button variant="quiet" size="sm" onclick={() => void forget(grant.id)}>
          Forget permission
        </Button>
      </div>
    {/each}
  </div>
{/if}
