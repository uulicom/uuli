<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  type Profile = { encrypted: boolean; enabled: boolean };
  let profile = $state<Profile | null>(null);
  let busy = $state(false);
  let failed = $state(false);
  async function load(next?: Profile) {
    busy = true;
    failed = false;
    try {
      const r = await fetch(
        '/api/vault',
        next
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(next)
            }
          : {}
      );
      if (!r.ok) throw Error();
      profile = await r.json();
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
  $effect(() => {
    void load();
  });
</script>

{#if profile}
  {const { encrypted, enabled } = $derived(profile)}
  <div id="vault" tabindex="-1" class="card flex flex-col gap-2 px-4 py-3">
    <div class="text-body font-medium">
      {encrypted ? 'Memory is encrypted' : 'Encrypt your memory'}
    </div>
    <p class="text-content-muted text-small max-w-[34rem]">
      {#if encrypted}
        Your login Keychain opens memory. Keep the key and your backups safe. {enabled
          ? 'Uuli asks for Touch ID or your Mac password when you open the app.'
          : 'For extra privacy, ask for Touch ID or your Mac password at launch.'}
      {:else}
        {enabled
          ? 'Quit and reopen Uuli to choose your backup password. You can still cancel.'
          : 'Your existing profile uses your Mac’s disk protection. Choose when to add encryption.'}
        On restart, Uuli will create a password-protected backup in ~/Library/Application Support/Uuli
        Backups and verify both encrypted copies before replacing the original. Allow space for two copies.
        Keep the password somewhere safe.
      {/if}
    </p>
    <Button
      variant="secondary"
      size="sm"
      disabled={busy}
      onclick={() => load({ encrypted, enabled: !enabled })}
    >
      {encrypted
        ? enabled
          ? 'Stop asking at launch'
          : 'Require unlock at launch'
        : enabled
          ? 'Cancel encryption'
          : 'Back up and encrypt on next start'}
    </Button>
  </div>
{/if}
{#if failed}<p role="alert">
    Could not check memory protection. Reopen Settings to try again.
  </p>{/if}
