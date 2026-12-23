<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { AgentCli } from '@uuli/contract';
  import { ProviderConnection } from '#lib/flow/provider-connection.svelte.ts';
  import SignInProgress from '#lib/flow/SignInProgress.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { watch, refreshWatch } from '#lib/shell/watch.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { AI_NAME } from './progress.ts';

  let {
    chat,
    cli,
    current,
    notice,
    retry
  }: {
    chat: string;
    cli: AgentCli;
    current?: AgentCli;
    notice?: string;
    retry?: () => void;
  } = $props();
  const connection = new ProviderConnection();
  onDestroy(connection.cancel);
  let busy = $state(false);
  let verified = $state<string>();
  let message = $state('');
  const pending = $derived(notice && notice !== verified);

  // The shell still owns unrelated notices, and resumes when this reply leaves view.
  $effect(() => {
    const id = notice;
    if (!id) return;
    watch.inlineSignIn = id;
    return () => {
      if (watch.inlineSignIn === id) watch.inlineSignIn = undefined;
    };
  });

  async function reconnect() {
    if (busy || !notice) return;
    const id = notice;
    busy = true;
    message = '';
    try {
      const result = await connection.reconnect(id, chat);
      if (result.ok) verified = id;
      message = result.ok ? 'Sign-in verified.' : result.message;
    } catch {
      message = 'Couldn’t finish signing in. Check AI providers in Settings.';
    } finally {
      busy = false;
      await refreshWatch();
    }
  }
</script>

<div class="flex flex-wrap items-center gap-2">
  {#if connection.waiting}
    <SignInProgress {connection} />
  {:else}
    {#if message}
      <span class="text-small text-content-secondary" role="status">{message}</span>
    {/if}
    {#if pending}
      {#if platform.interactiveSignIn}
        <Button {busy} onclick={reconnect}>Sign in to {AI_NAME[cli]}</Button>
      {:else}
        <a class="text-content-link underline underline-offset-2" href="/settings#primary">
          Check AI providers
        </a>
      {/if}
    {/if}
    {#if retry}
      <Button variant={pending ? 'quiet' : 'primary'} disabled={busy} onclick={retry}>
        {current && current !== cli ? 'Try again with ' + AI_NAME[current] : 'Try again'}
      </Button>
    {/if}
  {/if}
</div>
