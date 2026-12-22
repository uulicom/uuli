<script lang="ts">
  import { clock } from '@uuli/contract';
  import { tick, untrack } from 'svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Segmented from '../ui/Segmented.svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import { filterLogLines, serverLogLines, type LogLevel } from './server-log-lines.ts';

  let {
    name,
    text,
    offset,
    exit,
    port,
    busy,
    restart,
    stop,
    open,
    restarted,
    active,
    error
  }: {
    name: string;
    text: string;
    offset: number;
    exit?: string;
    port?: number;
    busy?: boolean;
    restart?: () => void;
    stop?: () => void;
    open?: (path?: string) => void;
    restarted?: number;
    active: boolean;
    error?: string;
  } = $props();

  let pane = $state<HTMLElement>();
  let query = $state('');
  let level = $state<LogLevel>('All');
  let wrap = $state(true);
  let cleared = $state(0);
  let pausedAt = $state<number>();
  const code = $derived(exit?.match(/with code (\d+)/i)?.[1]);
  const stopped = $derived(exit === 'Stopped' || code === '0');
  const status = $derived(
    exit
      ? stopped
        ? 'Stopped'
        : code
          ? 'Exited · code ' + code
          : 'Exited'
      : port
        ? 'Running · :' + port
        : 'Starting…'
  );
  const lines = $derived(serverLogLines(text, offset, port));
  const end = $derived(offset + lines.length);
  const shown = $derived(filterLogLines(lines, level, query, cleared));
  const unread = $derived(
    pausedAt === undefined ? 0 : shown.filter((line) => line.number > pausedAt!).length
  );
  const filters: { id: LogLevel; label: string }[] = [
    { id: 'All', label: 'All' },
    { id: 'Errors', label: 'Errors' },
    { id: 'Warnings', label: 'Warnings' }
  ];

  async function copy() {
    try {
      await navigator.clipboard.writeText(shown.map((line) => line.text).join('\n'));
      toast('Logs copied.');
    } catch {
      toast('Couldn’t copy to the clipboard.');
    }
  }
  function clear() {
    cleared = end;
    pausedAt = undefined;
  }
  function latest() {
    pausedAt = undefined;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }
  function scroll() {
    if (!active || !pane || !pane.clientHeight) return;
    if (pane.scrollHeight - pane.clientHeight - pane.scrollTop < 8) pausedAt = undefined;
    else pausedAt ??= end;
  }
  $effect.pre(() => {
    restarted;
    cleared = 0;
    pausedAt = undefined;
  });
  // Keep the same lines in view when a full buffer drops older entries above the reader.
  $effect.pre(() => {
    const first = shown[0];
    const region = pane;
    if (!active || !region || !first || !offset || untrack(() => pausedAt === undefined)) return;
    const anchor = region.querySelector<HTMLElement>('[data-line="' + first.number + '"]');
    if (!anchor) return;
    const top = anchor.getBoundingClientRect().top;
    void tick().then(() => {
      if (pausedAt !== undefined && active && region.contains(anchor))
        region.scrollTop += anchor.getBoundingClientRect().top - top;
    });
  });
  $effect(() => {
    if (!active || !pane) return;
    shown;
    wrap;
    if (untrack(() => pausedAt === undefined)) latest();
  });
  $effect(() => {
    if (!active || !pane) return;
    const observer = new ResizeObserver(() => {
      if (pausedAt === undefined) latest();
    });
    observer.observe(pane);
    return () => observer.disconnect();
  });
</script>

<section
  aria-label={name + ' logs'}
  class="@container flex min-h-0 min-w-0 flex-1 flex-col bg-surface-page text-content-primary"
>
  <div class="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
    <div class="flex min-w-0 flex-1 items-center gap-3 @max-xl:basis-full">
      <h2 class="truncate text-body font-semibold" title={name}>{name}</h2>
      <span
        role="status"
        class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-caption font-medium tabular-nums {exit
          ? stopped
            ? 'bg-surface-inset text-content-secondary'
            : 'bg-status-danger-surface text-status-danger-label'
          : port
            ? 'bg-status-success-surface text-status-success-label'
            : 'bg-status-caution-surface text-status-caution-label'}"
      >
        <span class="size-1.5 rounded-full bg-current"></span>{status}
      </span>
    </div>
    <div class="flex flex-wrap items-center gap-1">
      {#if port && open && !exit}
        <Button
          size="sm"
          variant="secondary"
          title="Open preview"
          aria-label="Open preview"
          disabled={busy}
          onclick={() => open?.()}
        >
          <Icon name="external" size={15} /><span class="hidden @3xl:inline">Open preview</span>
        </Button>
      {/if}
      {#if restart}
        <Button
          size="sm"
          variant="quiet"
          title="Restart"
          aria-label="Restart"
          disabled={busy}
          onclick={() => restart?.()}
        >
          <Icon name="refresh" size={15} /><span class="hidden @3xl:inline">Restart</span>
        </Button>
      {/if}
      {#if stop && !exit}
        <Button
          size="sm"
          variant="danger"
          title="Stop"
          aria-label="Stop"
          disabled={busy}
          onclick={() => stop?.()}
        >
          <Icon name="stop" size={15} /><span class="hidden @3xl:inline">Stop</span>
        </Button>
      {/if}
      {#if restart || stop || open}<span class="mx-1 h-4 border-s border-border-subtle"></span>{/if}
      <Button
        size="sm"
        variant="quiet"
        title="Copy visible lines"
        aria-label="Copy"
        disabled={!shown.length}
        onclick={copy}
      >
        <Icon name="copy" size={15} /><span class="hidden @3xl:inline">Copy</span>
      </Button>
      <Button
        size="sm"
        variant="quiet"
        title="Clear this view only"
        aria-label="Clear"
        disabled={end <= cleared}
        onclick={clear}
      >
        <Icon name="trash" size={15} /><span class="hidden @3xl:inline">Clear</span>
      </Button>
    </div>
  </div>
  <div class="flex flex-wrap items-center gap-3 border-b border-border-subtle px-4 pt-1 pb-3">
    <div class="relative min-w-36 flex-1 @2xl:max-w-sm">
      <span
        class="pointer-events-none absolute inset-y-0 start-3 flex items-center text-content-muted"
      >
        <Icon name="search" size={16} />
      </span>
      <input
        class="field h-8.5 w-full ps-9 pe-2 text-small"
        type="search"
        placeholder="Filter logs…"
        aria-label="Filter logs"
        bind:value={query}
      />
    </div>
    <span class="text-caption whitespace-nowrap text-content-muted tabular-nums">
      {shown.length.toLocaleString()}
      {query.trim() || level !== 'All'
        ? shown.length === 1
          ? 'match'
          : 'matches'
        : shown.length === 1
          ? 'line'
          : 'lines'}
    </span>
    <Segmented label="Log level" bind:value={level} options={filters} />
    <button
      type="button"
      class="pressable ms-auto inline-flex h-7 items-center gap-1.5 rounded-8 px-2 text-small font-medium {wrap
        ? 'bg-accent-surface text-accent-label'
        : 'text-content-secondary hover:bg-surface-inset'}"
      aria-pressed={wrap}
      onclick={() => (wrap = !wrap)}
    >
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        aria-hidden="true"
        stroke="currentColor"
        fill="none"
        stroke-width="1.3"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M2 3h12M2 7h9a2.5 2.5 0 0 1 0 5H8m2-2-2 2 2 2M2 12h3" />
      </svg>Wrap
    </button>
  </div>
  {#if error || (exit && !stopped)}
    <p
      role="status"
      class="copyable break-words bg-status-caution-surface px-4 py-2 text-small text-status-caution-label"
    >
      {error || exit}
    </p>
  {/if}
  <div class="relative min-h-0 flex-1">
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (give the scrollable output a keyboard stop for Page Up and Page Down) -->
    <div
      bind:this={pane}
      role="region"
      aria-label="Server output"
      tabindex="0"
      onscroll={scroll}
      class="absolute inset-0 overflow-auto overscroll-contain py-3 outline-offset-[-3px]"
    >
      {#if restarted}
        <div class="mx-4 mb-3 flex items-center gap-3 text-caption text-content-muted">
          <span class="flex-1 border-t border-border-subtle"></span>Restarted · {clock(
            new Date(restarted)
          )}<span class="flex-1 border-t border-border-subtle"></span>
        </div>
      {/if}
      {#if shown.length}
        <div
          class="copyable font-mono text-small leading-5 {wrap
            ? 'whitespace-pre-wrap [overflow-wrap:anywhere]'
            : 'w-max min-w-full whitespace-pre'}"
          dir="ltr"
        >
          {#each shown as line (line.number)}
            <div
              data-line={line.number}
              class="flex items-start gap-3 pe-4 hover:bg-surface-window"
            >
              <span
                aria-hidden="true"
                class="w-14 shrink-0 border-e border-border-subtle pe-3 text-end text-caption leading-5 text-content-muted select-none"
              >
                {line.number}
              </span>
              <span class="min-w-0">
                {#each line.parts as part}{#if part.path && open}<button
                      type="button"
                      class="text-start text-content-link underline decoration-accent-line underline-offset-2 hover:decoration-current"
                      onclick={() => open?.(part.path)}
                    >
                      {part.text}
                    </button>{:else}<span class={part.style}>{part.text}</span>{/if}{/each}
              </span>
            </div>
          {/each}
        </div>
      {:else}
        <p class="px-4 py-6 text-center text-small text-content-muted">
          {end > cleared
            ? 'No lines match these filters.'
            : cleared
              ? 'View cleared.'
              : exit
                ? 'No output recorded.'
                : 'Waiting for output…'}
        </p>
      {/if}
    </div>
    {#if pausedAt !== undefined}
      <div
        class="pointer-events-none absolute [inset-inline:0] [inset-block-end:1rem] flex justify-center"
      >
        <button
          type="button"
          class="pressable pointer-events-auto inline-flex items-center gap-2 rounded-full border border-border-subtle bg-surface-card px-3 py-2 text-small font-medium text-content-primary shadow-2 hover:bg-surface-card-hover"
          onclick={latest}
        >
          <Icon name="chevron-down" size={15} /> Jump to latest
          {#if unread}<span
              class="rounded-full bg-accent-surface px-1.5 text-caption text-accent-label tabular-nums"
            >
              {unread} new
            </span>{/if}
        </button>
      </div>
    {/if}
  </div>
</section>
