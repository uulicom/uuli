<script lang="ts">
  import type { SourceKind } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { refreshWatch } from '#lib/shell/watch.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import type { SourceInfo } from '#lib/api.ts';
  import SourceTiles from './SourceTiles.svelte';
  import DeepRead from './DeepRead.svelte';

  const details = ['documents', 'searches'] as const;
  type Choices = {
    options: SourceInfo[];
    selected: Partial<Record<SourceKind, boolean>>;
    documents: boolean;
    searches: boolean;
  };
  let choices = $state<Choices | null>(null);
  let error = $state('');
  let busy = $state(false);
  async function load() {
    error = '';
    try {
      const r = await fetch('/api/sources?choices');
      if (!r.ok) throw new Error();
      choices = await r.json();
    } catch {
      error = 'Uuli could not load your source choices.';
    }
  }
  onMount(load);
  async function save(
    change: { source: SourceKind; on: boolean } | { detail: 'documents' | 'searches'; on: boolean }
  ) {
    if (busy || !choices) return;
    busy = true;
    error = '';
    try {
      const r = await fetch('/api/sources', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(change)
      });
      if (!r.ok) throw new Error();
      choices = await r.json();
      if ('source' in change && platform.os === 'linux') await refreshWatch();
    } catch {
      await load();
      error = 'Uuli could not confirm this change. Check the switch and try again.';
    } finally {
      busy = false;
    }
  }
</script>

<details class="card px-4 py-3">
  <summary class="cursor-pointer font-semibold">What Uuli reads</summary>
  <p class="text-small text-content-secondary my-2">
    Choose what Uuli reads next. Use Forget below to remove what it already kept.
  </p>
  {#if choices}
    <SourceTiles
      options={choices.options}
      selected={choices.selected}
      disabled={busy}
      onchange={(source, on) => save({ source, on })}
    />
    <div class="mt-2 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
      {#each details as detail}
        <div id={detail} tabindex="-1">
          <DeepRead
            field={detail}
            checked={choices[detail]}
            disabled={busy}
            onchange={(on) => save({ detail, on })}
          />
        </div>
      {/each}
    </div>
  {/if}
  {#if error}<p role="alert" class="text-small text-status-danger-label">{error}</p>{/if}
</details>
