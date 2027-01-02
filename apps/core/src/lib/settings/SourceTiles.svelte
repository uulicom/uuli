<script lang="ts">
  import type { SourceKind } from '@uuli/contract';
  import type { SourceInfo } from '#lib/api.ts';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';

  let {
    options,
    selected,
    onchange,
    disabled = false
  }: {
    options: SourceInfo[];
    selected: Partial<Record<SourceKind, boolean>>;
    onchange: (source: SourceKind, on: boolean) => void;
    disabled?: boolean;
  } = $props();
  /** From the dashboard's one icon set, so the first run and the app draw things the same way. */
  const ICONS: Record<string, IconName> = {
    apps: 'app',
    system: 'command',
    tools: 'box',
    git: 'layers',
    agents: 'sparkle',
    browser: 'globe',
    files: 'file',
    screenshots: 'image',
    music: 'speaker'
  };
</script>

<div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
  {#each options as s (s.kind)}
    {const on = $derived(selected[s.kind])}
    {const works = $derived(platform.can(s.kind))}
    <button
      id="source-{s.kind}"
      type="button"
      aria-pressed={on}
      disabled={disabled || !works}
      onclick={() => onchange(s.kind, !on)}
      title={platform.why(s.kind) ?? s.reads}
      class="pressable flex min-h-10 items-center gap-2 rounded-10 border px-2.5 text-start disabled:opacity-45 {on
        ? 'bg-surface-inset border-border-control text-content-primary'
        : 'border-border-subtle text-content-muted enabled:hover:text-content-secondary enabled:hover:border-border-control'}"
    >
      <Icon name={ICONS[s.kind] ?? 'file'} size={16} class={on ? 'text-content-secondary' : ''} />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class={['text-small font-medium', { truncate: platform.os !== 'linux' }]}>
          {s.label}
        </span>
        <Unavailable feature={s.kind} />
      </span>
      {#if on}
        <Icon name="check" size={14} stroke={2.6} class="text-accent-label pop-in" />
      {/if}
    </button>
  {/each}
</div>
