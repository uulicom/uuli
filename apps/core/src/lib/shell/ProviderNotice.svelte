<script lang="ts">
  import { AI_NAME } from '../chats/progress.ts';
  import { onDestroy } from 'svelte';
  import { ProviderConnection } from '#lib/flow/provider-connection.svelte.ts';
  import SignInProgress from '#lib/flow/SignInProgress.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { watch, refreshWatch } from './watch.svelte.ts';

  const connection = new ProviderConnection();
  const notice = $derived(watch.view?.provider);
  const name = $derived(notice && AI_NAME[notice.cli]);
  const dismissKey = $derived(
    notice ? `${notice.id}:${notice.stalled ? 'stalled' : 'paused'}` : ''
  );
  let busy = $state(false);
  let dismissed = $state('');
  onDestroy(connection.cancel);

  async function reconnect(id: string) {
    if (busy) return;
    busy = true;
    try {
      const result = await connection.reconnect(id);
      toast(result.ok ? 'Sign-in checked. You can retry your request.' : result.message);
    } catch {
      toast('Uuli couldn’t finish signing in. Check AI providers in Settings.');
    } finally {
      busy = false;
      await refreshWatch();
    }
  }
</script>

{#if notice && dismissKey !== dismissed && notice.id !== watch.inlineSignIn}
  <div
    class="text-small mx-2 mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-8 border px-4 py-3 max-sm:ps-11 {notice.stalled
      ? 'bg-status-caution-surface border-status-caution/40'
      : 'bg-surface-card border-border-subtle'}"
  >
    <p role={notice.stalled ? 'alert' : 'status'} class="min-w-44 flex-1">
      {#if notice.issue === 'sign-in'}
        <strong>Sign in to {name} again.</strong>
        {notice.stalled
          ? ' Background sorting has been stopped for over an hour.'
          : ' Uuli paused background sorting.'}
      {:else if notice.issue === 'limit'}
        <strong>{name} reported a usage limit.</strong>
        {notice.stalled
          ? ' Background sorting has been stopped for over an hour.'
          : ' Uuli will retry background sorting later.'}
      {:else if notice.accessFailed}
        <strong>Permission denied while running {name}.</strong>
        {notice.stalled
          ? ' Background sorting has been stopped for over an hour.'
          : ' Uuli will retry background sorting later.'}
      {:else if notice.stalled}
        <strong>Background sorting has been stopped for over an hour.</strong>
        Uuli will keep trying {name}, or you can choose another AI.
      {:else}
        <strong>Background sorting paused.</strong> Uuli will try {name} again later.
      {/if}
    </p>
    {#if connection.waiting}
      <SignInProgress {connection} />
    {:else}
      {#if notice.issue === 'sign-in' && platform.interactiveSignIn}
        <Button size="sm" {busy} onclick={() => notice && reconnect(notice.id)}>
          Sign in to {name}
        </Button>
      {/if}
      <a class="text-content-link underline underline-offset-2" href="/settings#primary">
        Choose AI
      </a>
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => (dismissed = dismissKey)}>
        Dismiss
      </Button>
    {/if}
  </div>
{/if}
