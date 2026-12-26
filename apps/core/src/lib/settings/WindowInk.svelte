<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import { platform } from '#lib/platform.svelte.ts';

  const bridge = (
    globalThis as {
      __TAURI_INTERNALS__?: {
        invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
      };
    }
  ).__TAURI_INTERNALS__;
  let status = $state('');
  let busy = $state(false);
  async function check(install = false) {
    if (busy || !bridge || platform.sample || platform.os !== 'linux') return;
    busy = true;
    try {
      status = String(
        await bridge.invoke('hud_settings', {
          enabled: false,
          keys: false,
          setup: false,
          ink: install ? 'install' : 'check'
        })
      );
    } catch {
      status = 'failed';
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void check();
  });
</script>

{#if status}
  <div
    class="flex flex-wrap items-center gap-3 rounded-xl bg-surface-inset p-3 text-start text-small"
  >
    <div class="min-w-48 flex-1" role="status">
      <strong class="text-content-primary">Draw on windows</strong>
      {#if status === 'ready'}
        <p>Window Ink is ready. Ask Uuli can mark answers directly on your windows.</p>
      {:else if status === 'updating'}
        <p>Window Ink is running. Log out and back in when convenient to finish updating it.</p>
      {:else if status === 'restart'}
        <p>
          Save your work, then log out and back in to load Window Ink. You can keep using Uuli in
          the meantime.
        </p>
      {:else if status === 'blocked'}
        <p>
          GNOME extensions are disabled. Enable them in Extensions or use the HUD window picker for
          X11 apps.
        </p>
      {:else if status === 'unsupported'}
        <p>
          On this desktop, use Window in the HUD to share a visible X11 app, or ask by text. Drawing
          requires GNOME 46 or 51.
        </p>
      {:else if status === 'failed'}
        <p>Uuli couldn’t verify Window Ink. Check GNOME Extensions or use Window for X11 apps.</p>
      {:else}
        <p>
          Window Ink runs inside GNOME Shell and can see your desktop. When you ask from the HUD,
          Uuli can share the full front window or windows you mark with your AI. Without a focused
          app, it shares visible apps on the current screen. You can skip this and set it up later
          in Voice &amp; desktop.
        </p>
      {/if}
    </div>
    {#if ['missing', 'disabled', 'repair'].includes(status)}
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => check(true)}>
        {busy
          ? 'Setting up…'
          : status === 'repair'
            ? 'Repair Window Ink'
            : status === 'disabled'
              ? 'Enable Window Ink'
              : 'Install & enable'}
      </Button>
    {:else if ['blocked', 'failed', 'restart'].includes(status)}
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => check()}>Check again</Button>
    {/if}
  </div>
{/if}
