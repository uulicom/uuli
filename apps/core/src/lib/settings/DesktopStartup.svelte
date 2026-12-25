<script lang="ts">
  import { onMount } from 'svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { platform } from '#lib/platform.svelte.ts';

  type Setting = 'login' | 'background';
  type Preferences = { installed: boolean; login: boolean | null; background?: boolean | null };
  type Shell = {
    invoke(
      command: 'desktop_startup',
      args: { change: [Setting, boolean] | null }
    ): Promise<Preferences>;
  };
  const shell = (globalThis as { __TAURI_INTERNALS__?: Shell }).__TAURI_INTERNALS__;
  let prefs = $state<Preferences>();
  let busy = $state(false);
  let failed = $state(false);
  let login = $state(false);
  let background = $state(false);

  function report(action: Setting | 'read', outcome: 'saved' | 'cancelled' | 'failed') {
    void fetch('/api/diagnostics/startup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, outcome })
    }).catch(() => {});
  }

  async function refresh(change: [Setting, boolean] | null = null) {
    if (busy || !shell) return;
    busy = true;
    failed = false;
    try {
      prefs = await shell.invoke('desktop_startup', { change });
      if (change) report(change[0], prefs[change[0]] === change[1] ? 'saved' : 'cancelled');
    } catch {
      failed = true;
      report(change?.[0] ?? 'read', 'failed');
    } finally {
      login = prefs?.login === true;
      background = prefs?.background === true;
      busy = false;
    }
  }
  onMount(() => {
    void refresh();
  });
</script>

<svelte:window onfocus={() => refresh()} />
<section class="card divide-border-subtle divide-y">
  <div id="open-at-login" tabindex="-1" class="flex items-center gap-4 px-4 py-4">
    <div class="min-w-0 flex-1">
      <h2 class="text-body font-semibold">Open Uuli when I log in</h2>
      <p id="login-hint" class="text-small text-content-secondary mt-1">
        {#if !shell || prefs?.installed === false}
          Available in the installed app.
        {:else if prefs?.login === null}
          Check your system’s startup settings. Uuli couldn’t verify its entry.
        {:else}
          {platform.os === 'win32'
            ? 'Add Uuli to your Windows startup apps. Windows can disable it separately.'
            : 'Start Uuli when you sign in to this desktop.'}
        {/if}
      </p>
    </div>
    <Toggle
      bind:checked={login}
      label="Open Uuli when I log in"
      describedBy="login-hint"
      disabled={busy || prefs?.login == null}
      onchange={(on) => refresh(['login', on])}
    />
  </div>
  {#if platform.os === 'linux'}
    <div id="on-close" tabindex="-1" class="flex items-center gap-4 px-4 py-4">
      <div class="min-w-0 flex-1">
        <h2 class="text-body font-semibold">Keep Uuli running on close</h2>
        <p id="close-hint" class="text-small text-content-secondary mt-1">
          {#if prefs?.background === null}Uuli will ask the first time you close the window.{/if}
          When on, closing minimizes Uuli. Return with Alt+Tab or press Ctrl+Q in Uuli to quit.
        </p>
      </div>
      <Toggle
        bind:checked={background}
        label="Keep Uuli running on close"
        describedBy="close-hint"
        disabled={busy || !prefs}
        onchange={(on) => refresh(['background', on])}
      />
    </div>
  {/if}
  {#if failed}
    <p role="alert" class="text-small px-4 py-3">
      Uuli couldn’t verify the change. <button class="underline" onclick={() => refresh()}>
        Check again
      </button>
    </p>
  {/if}
</section>
