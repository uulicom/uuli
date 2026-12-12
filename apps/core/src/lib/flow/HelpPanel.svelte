<script lang="ts">
  import { dateWords, dayOf, type HelpKind } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { fade, fly } from 'svelte/transition';
  import { READ_FAILED } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { ms } from '#lib/ui/motion.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  let { onclose }: { onclose: () => void } = $props();

  interface Row {
    id: string;
    name: string;
    folder: string;
    bytes: number;
    modified: string;
  }
  let kind = $state<HelpKind>('other');
  let text = $state('');
  let rows = $state<Row[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  let shown = $state<Record<string, boolean>>({});
  let dialog = $state<HTMLElement | undefined>();
  // The keyboard starts inside the panel it just opened.
  $effect(() => dialog?.focus());

  onMount(async () => {
    try {
      const r = await fetch('/api/help');
      if (!r.ok) throw new Error(`help: ${r.status}`);
      const j = (await r.json()) as { kind: HelpKind; text: string; rows: Row[] };
      kind = j.kind;
      text = j.text;
      rows = j.rows;
    } catch {
      failed = true;
    }
    loading = false;
  });

  const total = $derived(rows.reduce((s, r) => s + r.bytes, 0));

  function size(b: number): string {
    if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
    if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
    return `${Math.max(1, Math.round(b / 1e3))} KB`;
  }

  async function finder(id: string) {
    const r = await fetch('/api/help/finder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id })
    });
    if ((await r.json()).ok) shown[id] = true;
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && onclose()} />

<div class="fixed inset-0 z-[60] flex items-center justify-center p-6">
  <button
    type="button"
    class="bg-surface-window/70 absolute inset-0 cursor-default backdrop-blur-sm"
    aria-label="Close"
    tabindex="-1"
    onclick={onclose}
    transition:fade={{ duration: ms(140) }}
  ></button>
  <div
    bind:this={dialog}
    tabindex="-1"
    class="bg-surface-card border-border-control shadow-3 relative flex max-h-[80vh] w-full max-w-[40rem] flex-col rounded-16 border outline-none"
    in:fly={{ y: 12, duration: ms(220) }}
    out:fade={{ duration: ms(120) }}
    role="dialog"
    aria-modal="true"
    aria-labelledby="help-title"
  >
    <header class="border-border-subtle border-b p-5">
      <h2 id="help-title" class="text-heading font-semibold">
        {kind === 'large-files'
          ? 'Your biggest files'
          : kind === 'credential-file'
            ? 'Keys and secrets in your folders'
            : 'One small thing'}
      </h2>
      <p class="text-content-secondary text-body mt-1">{text}</p>
      {#if kind !== 'other'}
        <p class="text-content-muted text-small mt-2">
          {kind === 'large-files'
            ? 'Uuli can sort these into groups and move what you approve, with Undo.'
            : `Uuli only lists and shows. Nothing is moved or deleted; you decide in ${w.fileManager}.`}
        </p>
      {/if}
      <Unavailable feature="show-in-folder" named />
    </header>
    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      {#if loading}
        <p class="text-content-muted text-body flex items-center gap-2 p-3" role="status">
          <span class="flex gap-0.5" aria-hidden="true">
            {#each [0, 1, 2] as d (d)}
              <span
                class="think-dot bg-accent size-1.5 rounded-full"
                style:animation-delay="{d * 160}ms"
              ></span>
            {/each}
          </span>
          Looking
        </p>
      {:else if failed}
        <p class="text-content-secondary text-body p-3">{READ_FAILED}</p>
      {:else if kind === 'other'}
        <p class="text-content-secondary text-body p-3">
          This one is advice, not a file. Ask Uuli about it on the Memory page.
        </p>
      {:else if rows.length === 0}
        <p class="text-content-secondary text-body p-3">
          Nothing matches in the folders you picked.
        </p>
      {:else}
        {#if kind === 'large-files'}
          <p class="text-content-muted text-caption px-3 pb-2">
            {rows.length} files, {size(total)} together
          </p>
        {/if}
        <ul class="flex flex-col">
          {#each rows as r, i (r.id)}
            <li class="row in-turn flex items-center gap-3 px-3 py-2" style:--i={Math.min(i, 8)}>
              <div class="min-w-0 flex-1">
                <div class="copyable text-body truncate font-medium">{r.name}</div>
                <div class="text-content-muted text-caption">
                  {r.folder} · {dateWords(dayOf(new Date(r.modified)))}
                </div>
              </div>
              <span class="text-content-secondary text-small shrink-0 tabular-nums">
                {size(r.bytes)}
              </span>
              <Button
                size="sm"
                variant={shown[r.id] ? 'quiet' : 'secondary'}
                disabled={!platform.can('show-in-folder')}
                title={platform.why('show-in-folder')}
                onclick={() => finder(r.id)}
              >
                {#if shown[r.id]}
                  <Icon name="check" size={14} stroke={2.4} class="pop-in" /> Shown
                {:else}
                  Show in {w.fileManager}
                {/if}
              </Button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <footer class="border-border-subtle flex justify-end gap-2 border-t p-4">
      {#if kind === 'large-files'}
        <Button variant="secondary" onclick={onclose}>Back to the reveal</Button>
        <Button onclick={() => goto('/organize')}>Help me clean this up</Button>
      {:else}
        <Button onclick={onclose}>Back to the reveal</Button>
      {/if}
    </footer>
  </div>
</div>
