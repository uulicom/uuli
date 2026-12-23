<script lang="ts">
  import { get, send } from '#lib/api.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * "Titles and dates only" for each picked folder: Uuli lists its files by name and date and never
   * opens them. Turning it on drops what was kept of their text at once.
   */
  type Folder = { path: string; titlesOnly: boolean };
  let folders = $state<Folder[] | null>(null);
  let failed = $state(false);

  $effect(() => {
    void get<{ folders: Folder[] }>('/api/folder-modes')
      .then((j) => (folders = j.folders))
      .catch(() => (failed = true));
  });

  const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

  async function flip(f: Folder, on: boolean) {
    try {
      const r = await send<{ dropped: { passages: number; writing: number } }>(
        '/api/folder-modes',
        'POST',
        { path: f.path, titlesOnly: on }
      );
      const gone = r.dropped.passages + r.dropped.writing;
      toast(
        on
          ? `${nameOf(f.path)}: titles and dates only.${gone ? ` Uuli let go of ${gone} kept ${gone === 1 ? 'passage' : 'passages'} of its text.` : ''}`
          : `${nameOf(f.path)}: Uuli reads its documents again at the next read.`
      );
    } catch {
      f.titlesOnly = !on;
      toast('That did not save. Try again.');
    }
  }
</script>

{#if failed}
  <p class="text-content-muted text-small">Uuli could not read your folders just now.</p>
{:else if folders && folders.length}
  <div class="card divide-border-subtle divide-y">
    {#each folders as f (f.path)}
      <div class="flex items-center gap-4 px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-body truncate font-medium" title={f.path}>{nameOf(f.path)}</div>
          <div class="text-content-muted text-small mt-0.5">
            {f.titlesOnly
              ? 'Uuli lists these files without opening them.'
              : 'Uuli can read the contents when Documents is on.'}
          </div>
        </div>
        <span class="text-small text-content-secondary max-w-24 text-right">
          Titles and dates only
        </span>
        <Toggle
          bind:checked={f.titlesOnly}
          label="Titles and dates only for {nameOf(f.path)}"
          onchange={(v) => flip(f, v)}
        />
      </div>
    {/each}
  </div>
{/if}
