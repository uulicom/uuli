<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  let { privateMode, refresh }: { privateMode: boolean; refresh: () => Promise<void> } = $props();
  type Profile = { id: string; label: string; level: 'pending' | 'read' | 'changes' };
  let profiles = $state<Profile[]>([]);
  let busy = $state(false);
  let failed = $state(false);
  async function update(id?: string, level?: string) {
    busy = true;
    failed = false;
    try {
      const response = await fetch(
        '/api/mcp-profiles',
        id
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id, level })
            }
          : {}
      );
      if (!response.ok) throw new Error();
      profiles = await response.json();
      if (level === 'revoke') await refresh();
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void update();
  });
</script>

{#if profiles.length || failed}
  <section class="grid gap-3">
    <h2 class="text-heading font-semibold">Access from your AI apps</h2>
    <p class="text-content-secondary">
      Choose which profiles can ask Uuli about you or make changes. Your sharing limits still apply.
      Disconnect stops requests from that profile. You can still use it to answer chats in Uuli.
    </p>
    {#each profiles as profile (profile.id)}
      <div class="card flex flex-wrap items-center gap-3 p-4">
        <span class="me-auto">{profile.label}</span>
        {#if !privateMode}
          {#if profile.level === 'pending'}
            <Button variant="secondary" disabled={busy} onclick={() => update(profile.id, 'read')}>
              Allow reading
            </Button>
          {:else}
            <span>Allow changes</span>
            <Toggle
              label={'Allow changes from ' + profile.label}
              disabled={busy}
              checked={profile.level === 'changes'}
              onchange={(v) => update(profile.id, v ? 'changes' : 'read')}
            />
          {/if}
        {/if}
        <Button variant="secondary" disabled={busy} onclick={() => update(profile.id, 'revoke')}>
          Disconnect
        </Button>
      </div>
    {/each}
    {#if failed}<p role="alert">
        Couldn’t confirm profile access. <button class="underline" onclick={() => update()}>
          Retry
        </button>
      </p>{/if}
  </section>
{/if}
