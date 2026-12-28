<script lang="ts">
  import Storage from './Storage.svelte';
  import Retention from './Retention.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { refreshWatch } from '#lib/shell/watch.svelte.ts';

  import OpenBrain from './OpenBrain.svelte';

  let folder = $state('');
  let minPassword = $state(8);
  let password = $state('');
  let again = $state('');
  let exportSaid = $state('');
  let exporting = $state(false);

  let restorePassword = $state('');
  let restoreFile = $state<File | null>(null);
  let restoreSaid = $state('');
  let restoring = $state(false);

  // A read that fails leaves the folder field empty to fill in.
  $effect(() => {
    void fetch('/api/export')
      .then((r) => r.json())
      .then((j: { folder: string; minPassword: number }) => {
        folder = j.folder;
        minPassword = j.minPassword;
      })
      .catch(() => {});
  });

  /** The core's answer, or `{ ok: false }` when it did not answer, so a button never stays busy. */
  const post = (url: string, body: unknown, method = 'POST'): Promise<unknown> =>
    fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then((r) => r.json())
      .catch(() => ({ ok: false }));

  async function doExport() {
    if (password.length < minPassword) {
      exportSaid = `Use a password of at least ${minPassword} characters.`;
      return;
    }
    if (password !== again) {
      exportSaid = 'The two passwords are not the same.';
      return;
    }
    exporting = true;
    exportSaid = '';
    const r = (await post('/api/export', { password, folder })) as {
      ok: boolean;
      why?: string;
      file?: string;
    };
    exporting = false;
    exportSaid = r.ok ? `Saved to ${r.file}` : (r.why ?? 'Uuli could not write the export.');
    if (r.ok) password = again = '';
  }

  async function doRestore() {
    if (!restoreFile) return;
    restoring = true;
    restoreSaid = '';
    try {
      const r = (await post('/api/restore', {
        content: await restoreFile.text(),
        password: restorePassword
      })) as { ok: boolean; why?: string; restored?: Record<string, number> };
      if (!r.ok) {
        restoreSaid = r.why ?? 'Uuli could not restore that file.';
        return;
      }
      const n = Object.values(r.restored ?? {}).reduce((a, b) => a + b, 0);
      restoreSaid = n ? `Brought back ${n} ${n === 1 ? 'item' : 'items'}.` : 'No new items to add.';
      restorePassword = '';
      void refreshWatch();
    } catch {
      restoreSaid = 'Uuli could not read the export. Choose the file again and retry.';
    } finally {
      restoring = false;
    }
  }
</script>

<Storage />

<Retention />

<OpenBrain />

<div id="export" tabindex="-1" class="card flex flex-col gap-2 px-4 py-3">
  <div class="text-body font-medium">Export with a password</div>
  <div class="text-content-muted text-small max-w-[34rem]">
    Saves what you told Uuli, your list, what matters to you, your rules and your settings to one
    file, locked with your password. Nobody can open it without the password, and Uuli cannot get it
    back for you if you lose it.
  </div>
  <div class="flex flex-wrap items-center gap-2">
    <input
      type="password"
      class="field text-small h-8 min-w-0 flex-1 px-2"
      placeholder="Password"
      autocomplete="new-password"
      bind:value={password}
      aria-label="Export password"
    />
    <input
      type="password"
      class="field text-small h-8 min-w-0 flex-1 px-2"
      placeholder="The same again"
      autocomplete="new-password"
      bind:value={again}
      aria-label="Export password again"
    />
  </div>
  <div class="flex flex-wrap items-center gap-2">
    <input
      class="field copyable text-small h-8 min-w-0 flex-1 px-2"
      bind:value={folder}
      aria-label="Folder to save the export in"
    />
    <Button variant="secondary" size="sm" disabled={exporting} onclick={doExport}>Export</Button>
  </div>
  {#if exportSaid}<div role="status" class="text-small text-content-secondary wrap-anywhere">
      {exportSaid}
    </div>{/if}
</div>

<div id="restore" tabindex="-1" class="card flex flex-col gap-2 px-4 py-3">
  <div class="text-body font-medium">Restore an export</div>
  <div class="text-content-muted text-small max-w-[34rem]">
    Brings back everything in an export that is not here already.
  </div>
  <div class="flex flex-wrap items-center gap-2">
    <input
      type="file"
      accept=".uuli"
      class="text-small min-w-0 max-w-full"
      disabled={restoring}
      onchange={(e) => {
        restoreFile = e.currentTarget.files?.[0] ?? null;
        restoreSaid = '';
      }}
      aria-label="Export file to restore"
    />
    <input
      type="password"
      class="field text-small h-8 min-w-0 flex-1 px-2"
      placeholder="Its password"
      autocomplete="current-password"
      bind:value={restorePassword}
      aria-label="The export's password"
      disabled={restoring}
    />
    <Button
      variant="secondary"
      size="sm"
      disabled={restoring || !restoreFile || !restorePassword}
      onclick={doRestore}
    >
      Restore
    </Button>
  </div>
  {#if restoreSaid}<div role="status" class="text-small text-content-secondary wrap-anywhere">
      {restoreSaid}
    </div>{/if}
</div>
