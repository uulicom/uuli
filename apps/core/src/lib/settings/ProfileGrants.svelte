<script lang="ts">
  import { onMount } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { refreshWatch } from '#lib/shell/watch.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  let {
    privateMode,
    refresh,
    fullText
  }: { fullText: boolean; privateMode: boolean; refresh: () => Promise<void> } = $props();
  type Profile = {
    id: string;
    label: string;
    level: 'pending' | 'read' | 'changes' | 'local';
    fullText: boolean;
    primary: boolean;
  };
  let profiles = $state<Profile[]>([]);
  let busy = $state(false);
  let failed = $state(false);
  let revision = $state(0);
  async function update(id?: string, level?: string, limit?: boolean) {
    busy = true;
    failed = false;
    try {
      const response = await fetch(
        '/api/mcp-profiles',
        id
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id, level, fullText: limit })
            }
          : {}
      );
      if (!response.ok) throw new Error();
      profiles = await response.json();
      if (id && platform.os === 'linux') await refreshWatch();
      if (level === 'revoke') await refresh();
    } catch {
      failed = true;
      revision++;
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void update();
  });
</script>

{#if profiles.length || failed}
  <section id="profile-access" tabindex="-1" class="grid gap-3">
    <h2 class="text-heading font-semibold">Profile access</h2>
    <p class="text-content-secondary">
      Full text applies to chats in Uuli and requests from each AI app. Turning it off limits that
      profile to your question and counts. Disconnect stops incoming requests only.
      {#if !fullText && !privateMode}Full text is off for everyone under Sharing & tools.{/if}
    </p>
    {#each profiles as profile (profile.id + revision)}
      <div class="card flex flex-wrap items-center gap-3 p-4">
        <span class="me-auto min-w-0 break-all">
          {profile.label}
          {#if profile.primary}<span class="text-content-muted text-small ms-1">
              Answers in Uuli
            </span>{/if}
        </span>
        {#if !privateMode}
          <span>Full text</span>
          <Toggle
            label={'Full text for ' + profile.label}
            disabled={busy || !fullText}
            checked={fullText && profile.fullText}
            onchange={(v) => update(profile.id, undefined, v)}
          />
          {#if profile.level === 'pending'}
            <Button variant="secondary" disabled={busy} onclick={() => update(profile.id, 'read')}>
              Allow reading
            </Button>
          {:else if profile.level !== 'local'}
            <span>Allow changes</span>
            <Toggle
              label={'Allow changes from ' + profile.label}
              disabled={busy}
              checked={profile.level === 'changes'}
              onchange={(v) => update(profile.id, v ? 'changes' : 'read')}
            />
          {/if}
        {/if}
        {#if profile.level !== 'local'}<Button
            variant="secondary"
            disabled={busy}
            onclick={() => update(profile.id, 'revoke')}
          >
            Disconnect
          </Button>{/if}
      </div>
    {/each}
    {#if failed}<p role="alert">
        Couldn’t confirm profile access. <button class="underline" onclick={() => update()}>
          Retry
        </button>
      </p>{/if}
  </section>
{/if}
