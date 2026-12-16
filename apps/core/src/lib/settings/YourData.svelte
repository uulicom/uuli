<script lang="ts">
  import Retention from './Retention.svelte';
  import Button from '#lib/ui/Button.svelte';

  /**
   * Bring your Open Brain, and export or restore with a password. Files are
   * read in this page and sent only to Uuli on this computer. A lost password cannot be recovered.
   */
  let imported = $state(0);
  let importSaid = $state('');
  let importing = $state(false);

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

  // A read that fails leaves the defaults: no count, and the folder field empty to fill in.
  $effect(() => {
    void fetch('/api/import')
      .then((r) => r.json())
      .then((j: { imported: number }) => (imported = j.imported))
      .catch(() => {});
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

  async function importFile(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    importing = true;
    importSaid = 'Reading your Open Brain…';
    const r = (await post('/api/import', { content: await file.text() })) as {
      ok: boolean;
      why?: string;
      imported?: number;
      already?: number;
      held?: Record<string, number>;
    };
    importing = false;
    if (!r.ok) {
      importSaid = r.why ?? 'Uuli could not read that file.';
      return;
    }
    const held = Object.values(r.held ?? {}).reduce((a, b) => a + b, 0);
    importSaid = `Brought in ${r.imported} thoughts${r.already ? `, ${r.already} were here already` : ''}${held ? `, ${held} kept out by your rules` : ''}.`;
    imported += r.imported ?? 0;
  }

  async function removeImported() {
    const r = (await fetch('/api/import', { method: 'DELETE' })
      .then((x) => (x.ok ? x.json() : null))
      .catch(() => null)) as { removed: number } | null;
    if (!r) {
      importSaid = 'That did not save. Try again.';
      return;
    }
    importSaid = `Removed ${r.removed} imported thoughts.`;
    imported = 0;
  }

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
    const r = (await post('/api/restore', {
      content: await restoreFile.text(),
      password: restorePassword
    })) as { ok: boolean; why?: string; restored?: Record<string, number> };
    restoring = false;
    if (!r.ok) {
      restoreSaid = r.why ?? 'Uuli could not restore that file.';
      return;
    }
    const n = Object.values(r.restored ?? {}).reduce((a, b) => a + b, 0);
    restoreSaid = n ? `Brought back ${n} things.` : 'Everything in it was here already.';
    restorePassword = '';
  }
</script>

<Retention />

<div id="open-brain" tabindex="-1" class="card flex flex-col gap-2 px-4 py-3">
  <div class="text-body font-medium">Bring your Open Brain</div>
  <div class="text-content-muted text-small max-w-[34rem]">
    Pick the thoughts file Open Brain's backup made (thoughts-date.json). Each thought comes in as
    something you told Uuli, with its date, and is read on this computer.
    {#if imported}You have {imported} imported thoughts.{/if}
  </div>
  <div class="flex flex-wrap items-center gap-2">
    <input
      type="file"
      accept=".json,.jsonl,application/json"
      class="text-small"
      disabled={importing}
      onchange={importFile}
      aria-label="Open Brain thoughts file"
    />
    {#if imported}
      <Button variant="quiet" size="sm" onclick={removeImported}>Remove what was imported</Button>
    {/if}
  </div>
  {#if importSaid}<div class="text-small text-content-secondary">{importSaid}</div>{/if}
</div>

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
  {#if exportSaid}<div class="text-small text-content-secondary">{exportSaid}</div>{/if}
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
      class="text-small"
      onchange={(e) => (restoreFile = (e.currentTarget as HTMLInputElement).files?.[0] ?? null)}
      aria-label="Export file to restore"
    />
    <input
      type="password"
      class="field text-small h-8 min-w-0 flex-1 px-2"
      placeholder="Its password"
      autocomplete="current-password"
      bind:value={restorePassword}
      aria-label="The export's password"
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
  {#if restoreSaid}<div class="text-small text-content-secondary">{restoreSaid}</div>{/if}
</div>
