<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import { platform } from '../platform.svelte.ts';
  import Icon, { type IconName } from '../ui/Icon.svelte';
  import { palette } from '../shell/palette.svelte.ts';
  import { getPreviewTabs } from './preview-tabs.svelte.ts';
  import { controlPreview, pulls, resources } from './pulls.svelte.ts';
  import { logId, serviceLabel } from './resources.ts';
  import { pullLabels } from './pull-status.ts';
  import { dimension, dockKey, readDock, splitHeight, type Tool } from './workbench.ts';

  let {
    chat,
    owners,
    project,
    enabled,
    local,
    width,
    height,
    expanded = $bindable(false),
    covered = $bindable(false),
    onTerminal,
    count,
    outputs = [],
    children
  }: {
    chat: string;
    owners?: Map<string, string>;
    project: string;
    enabled: boolean;
    local: boolean;
    width: number;
    height: number;
    expanded?: boolean;
    covered?: boolean;
    onTerminal: () => void;
    count?: number;
    outputs?: { id: string; label: string; activate: () => void }[];
    children: Snippet;
  } = $props();
  const previews = getPreviewTabs()!;
  const mac = $derived(platform.os === 'darwin');
  const allTools = $derived<{ id: Tool; label: string; icon: IconName; keys?: string }[]>([
    { id: 'preview', label: 'Preview', icon: 'eye', keys: mac ? '⌘⇧P' : 'Ctrl+Shift+P' },
    { id: 'terminal', label: 'Terminal', icon: 'terminal', keys: mac ? '⌘J' : 'Ctrl+J' },
    { id: 'changes', label: 'Changes', icon: 'layers', keys: mac ? '⌘⇧D' : 'Ctrl+Shift+D' },
    { id: 'checks', label: 'Checks & logs', icon: 'activity' }
  ]);
  const tools = $derived(
    allTools.filter((t) => local || t.id === 'changes' || t.id === 'terminal')
  );
  const selected = $derived(previews.tool);
  const storage = $derived(enabled && project ? 'uuli.workbench.' + project : '');
  const dock = $derived(previews.dock);
  let last = $state<Tool>('preview');
  // Store layout only. Never persist filenames, commands or terminal content, or
  // launch a shell merely because we reopened a project.
  $effect.pre(() => {
    const key = storage;
    chat;
    let raw: string | null = null;
    try {
      if (key) raw = localStorage.getItem(key);
    } catch {
      /* This window only. */
    }
    const layout = readDock(raw);
    if (!local && layout.open !== 'changes') layout.open = '';
    previews.dock = layout;
    last = layout.open || (local ? 'preview' : 'changes');
    if (!enabled) {
      untrack(() => {
        if (!previews.current && !previews.reviewing) previews.active = '';
      });
      return;
    }
    untrack(() => {
      if (!previews.active && layout.open && layout.open !== 'terminal')
        previews.active = layout.open;
    });
  });
  $effect(() => {
    if (selected) last = selected;
    else expanded = false;
    if (!storage) return;
    try {
      localStorage.setItem(storage, JSON.stringify({ ...dock, open: selected }));
    } catch {
      /* This window only. */
    }
  });
  const right = $derived(dock.side === 'right' && width >= 700);
  const full = $derived(!enabled || expanded || (!right && height < splitHeight));
  $effect.pre(() => {
    covered = !!selected && full;
  });
  const size = $derived(dimension(right ? dock.width : dock.height, right ? width : height, right));
  const tabs = $derived(previews.tabs.filter((t) => (selected === 'checks' ? t.log : !t.log)));
  const includes = (s: { chat: string }) => s.chat === chat || !!owners?.has(s.chat);
  const services = $derived(resources.servers.filter(includes));
  const logs = $derived([
    ...new Map(
      [...services, ...(resources.activity ?? []).filter(includes)].map((s) => [logId(s), s])
    ).values()
  ]);
  const pull = $derived(pulls.rows[chat]);
  const button =
    'pressable grid size-8 shrink-0 place-items-center rounded-8 text-content-secondary hover:text-content-primary hover:bg-surface-card-hover';
  function close() {
    previews.active = '';
  }
  export function fullTabs() {
    return tools.filter((tool) => tool.id !== 'changes');
  }
  export function canSplit() {
    return width >= 700 || height >= splitHeight;
  }
  export function split() {
    if (height < splitHeight) dock.side = 'right';
    expanded = false;
  }
  export function show(tool: Tool, fullTab = false) {
    if (!enabled || !tools.some((t) => t.id === tool)) return;
    expanded = fullTab;
    if (tool === 'terminal') return onTerminal();
    if (selected === tool) return;
    previews.active =
      tool === 'preview' || tool === 'checks'
        ? (previews.tabs.findLast((t) => !!t.log === (tool === 'checks'))?.id ?? tool)
        : tool;
  }
  export function toggle(tool?: Tool) {
    if (selected && (!tool || tool === selected)) close();
    else show(tool ?? last);
  }
  function resize(value: number) {
    const next = dimension(value, right ? width : height, right);
    if (right) dock.width = next;
    else dock.height = next;
  }
  let drag: { id: number; from: number; initial: number; rtl: boolean } | undefined;
  function begin(e: PointerEvent & { currentTarget: HTMLButtonElement }) {
    if (!e.isPrimary || e.button !== 0) return;
    drag = {
      id: e.pointerId,
      from: right ? e.clientX : e.clientY,
      initial: size,
      rtl: getComputedStyle(e.currentTarget).direction === 'rtl'
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const delta = drag.from - (right ? e.clientX : e.clientY);
    resize(drag.initial + (right && drag.rtl ? -delta : delta));
  }
  function adjust(e: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
    const keys = right ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const direction = right && getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1;
    resize(size + (e.key === keys[0] ? 24 : -24) * direction);
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (!enabled || e.repeat || palette.open || !e.isTrusted) return;
    const tool = dockKey(e, mac);
    // TerminalDrawer handles J and the user's external terminal preference.
    if (
      !tool ||
      !tools.some((t) => t.id === tool) ||
      tool === 'terminal' ||
      document.querySelector('dialog[open],[aria-modal="true"]')
    )
      return;
    e.preventDefault();
    toggle(tool);
  }}
/>

{#if !enabled}
  {@render children()}
{:else}
  <section
    aria-label="Workbench"
    class:split-right={right}
    class="bg-surface-page min-w-0 min-h-0 flex-col shrink-0"
    class:flex={!!selected}
    class:hidden={!selected}
    class:absolute={full}
    class:inset-0={full}
    class:z-20={full}
    class:relative={!full}
    class:border-t={!full && !right}
    class:border-s={!full && right}
    class:border-border-subtle={!full}
    style:inline-size={!full && right ? size + 'px' : undefined}
    style:block-size={!full && !right ? size + 'px' : undefined}
    style:min-block-size={!full && !right ? 'min(14rem, 50%)' : undefined}
  >
    {#if !full}
      <button
        class="handle"
        class:vertical={right}
        aria-label="Resize workbench"
        title="Drag or use arrow keys to resize. Double-click to reset."
        onpointerdown={begin}
        onpointermove={move}
        onlostpointercapture={() => (drag = undefined)}
        onkeydown={adjust}
        ondblclick={() => resize(right ? readDock().width : readDock().height)}
      ></button>
      <nav
        aria-label="Workbench panels"
        class="@container flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto p-1.5 border-b border-border-subtle text-small bg-surface-card"
      >
        {#each tools as tool}
          {@const active = tool.id === selected}
          <button
            type="button"
            class="pressable min-h-8 min-w-8 px-1.5 flex items-center justify-center gap-1.5 rounded-8 font-medium {active
              ? 'text-accent-label bg-surface-page shadow-[inset_0_0_0_1px_var(--color-accent-line)]'
              : 'text-content-secondary hover:bg-surface-card-hover'}"
            aria-label={tool.label}
            title={tool.label + (tool.keys ? ' (' + tool.keys + ')' : '')}
            aria-pressed={active}
            onclick={() => show(tool.id)}
          >
            <Icon name={tool.icon} size={16} />
            <span class="truncate hidden {active ? '@min-[360px]:block' : '@min-[580px]:block'}">
              {tool.label}
            </span>
            {#if tool.id === 'changes' && count}
              <span class="rounded-6 bg-surface-inset px-1 text-caption tabular-nums">{count}</span>
            {/if}
          </button>
        {/each}
        <div class="ms-auto"></div>
        {#if width >= 700 && height >= splitHeight}
          {@const position = right ? 'Dock at bottom' : 'Dock on right'}
          <button
            class={button}
            title={position}
            aria-label={position}
            onclick={() => {
              dock.side = right ? 'bottom' : 'right';
              expanded = false;
            }}
          >
            <Icon name={right ? 'dock-bottom' : 'dock-right'} size={17} />
          </button>
        {/if}
        <button
          class={button}
          title="Expand workbench"
          aria-label="Expand workbench"
          onclick={() => (expanded = true)}
        >
          <Icon name="dock-full" size={17} />
        </button>
        <button
          class={button}
          title={selected === 'terminal'
            ? 'Hide workbench and keep terminals running'
            : 'Close workbench'}
          aria-label="Close workbench"
          onclick={close}
        >
          <Icon name="x" size={17} />
        </button>
      </nav>
    {/if}
    {#if selected === 'preview' || selected === 'checks'}
      {#if tabs.length}
        <div
          class="flex min-w-0 shrink-0 gap-1 items-center overflow-x-auto border-b border-border-subtle text-caption p-1"
        >
          <button
            class={button}
            aria-label={selected === 'checks' ? 'All checks and logs' : 'All previews'}
            title={selected === 'checks' ? 'All checks and logs' : 'All previews'}
            onclick={() => (previews.active = selected)}
          >
            <Icon name="list" size={16} />
          </button>
          {#each tabs as tab (tab.id)}
            <div
              class="flex shrink-0 rounded-8 items-center"
              class:bg-accent-surface={tab.id === previews.active}
            >
              <button
                class="px-2 h-8 max-w-52 truncate"
                title={tab.name}
                aria-pressed={tab.id === previews.active}
                onclick={() => (previews.active = tab.id)}
              >
                {tab.name}
              </button>
              <button
                class={button}
                aria-label={'Close ' + tab.name}
                title={'Close ' + tab.name}
                onclick={() => {
                  const panel = selected;
                  previews.close(tab.id);
                  if (previews.tool !== panel) previews.active = local ? panel : '';
                }}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
    <div class="relative min-w-0 min-h-0 flex-1">
      {#if local && (previews.active === 'checks' || previews.active === 'preview')}
        <div class="h-full overflow-y-auto p-4 text-small text-content-secondary">
          {#if selected === 'checks'}
            {#if pull}<p class="mb-2 font-medium text-content-primary">
                #{pull.number} · {pullLabels[pull.state]}
              </p>{/if}
            {#each outputs as output (output.id)}
              <button
                class="flex items-center gap-2 w-full min-h-9 px-2 text-start rounded-8 hover:bg-surface-card-hover"
                onclick={output.activate}
              >
                <Icon name="terminal" size={16} /><span class="truncate">{output.label}</span><span
                  class="ms-auto"
                >
                  Output
                </span>
              </button>
            {/each}
            {#each logs as s}
              {@const name = [
                owners?.get(s.chat),
                serviceLabel(s) || 'Server' + (s.port ? ' :' + s.port : '')
              ]
                .filter(Boolean)
                .join(' · ')}
              <button
                class="flex items-center gap-2 w-full min-h-9 px-2 text-start rounded-8 hover:bg-surface-card-hover"
                onclick={() => previews.show({ id: logId(s), name: name + ' · Logs', log: true })}
              >
                <Icon name="server" size={16} /><span class="truncate" title={name}>
                  {name}
                </span><span class="ms-auto">Logs</span>
              </button>
            {:else}
              {#if !outputs.length && !pull}<p>
                  Action output, server logs and pull request checks appear here.
                </p>{/if}
            {/each}
          {:else}
            {#each services as s}
              {@const name = [owners?.get(s.chat), serviceLabel(s) || 'Local preview']
                .filter(Boolean)
                .join(' · ')}
              <button
                class="flex items-center gap-2 w-full min-h-9 px-2 rounded-8 hover:bg-surface-card-hover disabled:opacity-60"
                disabled={!s.ready}
                onclick={() => void controlPreview(s, 'openPreview')}
              >
                <Icon name="globe" size={16} /><span class="truncate" title={name}>
                  {name}
                </span><span>:{s.port}</span>
                <span class="ms-auto">{s.ready ? 'Open' : 'Starting…'}</span>
              </button>
            {:else}
              <p>Open a file from chat or start a project preview to see it here.</p>
            {/each}
          {/if}
        </div>
      {/if}
      {@render children()}
    </div>
  </section>
{/if}

<style>
  .handle {
    position: absolute;
    z-index: 25;
    touch-action: none;
    inset-inline: 0;
    inset-block-start: -5px;
    block-size: 10px;
    cursor: row-resize;
  }
  .handle.vertical {
    inset-inline-start: -5px;
    inset-inline-end: auto;
    inset-block: 0;
    block-size: 100%;
    inline-size: 10px;
    cursor: col-resize;
  }
  .handle::before {
    content: '';
    position: absolute;
    inset: 0;
    margin: auto;
    inline-size: 34px;
    block-size: 3px;
    border-radius: var(--radius-8);
    background: var(--color-border-strong);
  }
  .handle.vertical::before {
    inline-size: 3px;
    block-size: 34px;
  }
  .handle:hover::before,
  .handle:focus-visible::before,
  .handle:active::before {
    background: var(--color-accent-label);
  }
</style>
