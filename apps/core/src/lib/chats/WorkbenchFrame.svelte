<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onPreviewActivate } from './web-preview.ts';
  import { innerWidth } from 'svelte/reactivity/window';
  import type { PreviewTabs, InspectorPane } from './preview-tabs.svelte.ts';
  import type { RightTab, BottomTab } from './workbench.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import WorkbenchGrip from './WorkbenchGrip.svelte';
  let {
    previews,
    multi,
    member = false,
    hasTeams,
    hasChanges,
    local,
    terminal,
    servers,
    count,
    covered = $bindable(false),
    teams,
    changes,
    preview,
    utilities,
    children,
    openTerminal
  }: {
    previews: PreviewTabs;
    multi: boolean;
    member?: boolean;
    hasTeams: boolean;
    hasChanges: boolean;
    local: boolean;
    terminal: boolean;
    servers: number;
    count?: number;
    covered?: boolean;
    teams: Snippet<[InspectorPane]>;
    changes: Snippet<[InspectorPane]>;
    preview: Snippet<[InspectorPane]>;
    utilities: Snippet;
    children: Snippet;
    openTerminal: () => void;
  } = $props();
  const r = $derived(previews.layout.right),
    b = $derived(previews.layout.bottom);
  let width = $state(0),
    height = $state(0);
  const screen = $derived(innerWidth.current ?? width);
  const split = $derived(previews.split);
  const choices = $derived(
    (['teams', 'changes', 'preview'] as RightTab[]).filter((t) =>
      t === 'teams'
        ? hasTeams
        : t === 'changes'
          ? hasChanges
          : local || previews.previewing || previews.tabs.some((t) => !t.log)
    )
  );
  const labels = { teams: 'Team', changes: 'Changes', preview: 'Preview' };
  const horizontal = $derived(split && r.split === 'horizontal' && screen >= 1680 && width >= 1110);
  const wide = $derived(screen >= 1680 && width >= 1110);
  const full = $derived(multi || r.expanded || width < 746 || screen < 1024);
  const maximized = $derived(!member && b.open && (multi || b.expanded));
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const minWidth = $derived(horizontal ? 700 : 340);
  const maxWidth = $derived(width - 400);
  const size = $derived(
    full
      ? width
      : clamp(horizontal ? r.width + (r.secondaryWidth ?? 420) : r.width, minWidth, maxWidth)
  );
  const second = $derived(clamp(r.secondaryWidth ?? 420, 340, size - 340));
  const limit = $derived(Math.min(height - 290, screen < 1024 ? height * 0.45 : height));
  const dock = $derived(maximized ? height : clamp(b.height, Math.min(180, height * 0.45), limit));
  const inspectorHeight = $derived(height - (b.open ? dock : 0) - 42);
  const tab =
    'pressable inline-flex h-7 min-w-0 items-center justify-center gap-1 rounded-8 px-1.5 text-small font-medium hover:bg-surface-card-hover hover:text-content-primary aria-pressed:bg-accent-surface aria-pressed:text-accent-label';
  const icon =
    'pressable grid size-7 shrink-0 place-items-center rounded-8 hover:bg-surface-card-hover hover:text-content-primary aria-pressed:text-accent-label';
  $effect.pre(() => {
    covered = !member && !!((r.open && full) || maximized);
  });

  function switchBottom(view: BottomTab) {
    if (view === 'terminal') openTerminal();
    else previews.showBottom(view);
  }
</script>

<div
  bind:clientWidth={width}
  bind:clientHeight={height}
  class="relative flex min-h-0 min-w-0 flex-1 flex-col"
>
  <div hidden={maximized} class="relative flex min-h-0 min-w-0 flex-1">
    <div hidden={covered} class="flex min-h-0 min-w-0 flex-1 flex-col">{@render children()}</div>
    {#if r.open && !full}
      <WorkbenchGrip
        label="Resize workbench"
        vertical
        resize={(delta) =>
          (r.width = clamp(size - delta, minWidth, maxWidth) - (horizontal ? second : 0))}
        reset={() => {
          r.width = 440;
          r.secondaryWidth = 420;
        }}
      />
    {/if}
    <section
      aria-label="Workbench"
      class="relative flex min-h-0 min-w-0 shrink-0 flex-col"
      hidden={!r.open || (member && full)}
      style:inline-size={full ? '100%' : size + 'px'}
    >
      <div class={['flex min-h-0 min-w-0 flex-1', { 'flex-col': !horizontal }]}>
        {#each previews.panes as pane, i (pane)}
          {const view = $derived(previews.view(pane))}
          {const secondary = $derived(i === 1)}
          {const controls = $derived(horizontal ? secondary : !secondary)}
          {#if secondary && split}
            <WorkbenchGrip
              label="Resize inspector panes"
              vertical={horizontal}
              resize={(d) => {
                if (horizontal) {
                  r.secondaryWidth = clamp(second - d, 340, size - 340);
                  r.width = size - r.secondaryWidth;
                } else
                  r.splitRatio = clamp(r.splitRatio + d / Math.max(1, inspectorHeight), 0.3, 0.7);
              }}
              reset={() => {
                r.splitRatio = 0.52;
                r.secondaryWidth = 420;
              }}
            />
          {/if}
          <div
            hidden={secondary && !split}
            data-inspector-active={previews.active === pane ? 'true' : 'false'}
            role="group"
            aria-label={secondary ? 'Second inspector pane' : 'First inspector pane'}
            {@attach (node) => onPreviewActivate(node, () => (previews.focused = pane))}
            onpointerdowncapture={() => (previews.focused = pane)}
            onfocusin={() => (previews.focused = pane)}
            class={[
              'relative flex min-h-0 min-w-0 flex-col overflow-hidden',
              { 'flex-1': !split || secondary }
            ]}
            style:flex-basis={split && !secondary
              ? horizontal
                ? size - second + 'px'
                : r.splitRatio * 100 + '%'
              : undefined}
          >
            {#if !multi && view}
              {const closeLabel = $derived(
                split ? (secondary ? 'Close second pane' : 'Close first pane') : 'Close workbench'
              )}
              <div
                class={[
                  'tools flex h-10 shrink-0 items-center gap-0.5 border-b px-1.5 text-content-secondary',
                  {
                    'border-border-subtle': !split || previews.active !== pane,
                    'border-accent-label': split && previews.active === pane
                  }
                ]}
              >
                {#if full && !secondary}
                  <button
                    class={icon}
                    title="Back to chat"
                    aria-label="Back to chat"
                    onclick={() => previews.closeRight()}
                  >
                    <Icon name="arrow-right" class="rotate-180" size={16} />
                  </button>
                {/if}
                <div class="flex min-w-0 flex-1 gap-0.5">
                  {#each choices as choice}
                    <button
                      class={tab}
                      title={labels[choice]}
                      aria-pressed={view === choice}
                      onclick={() => previews.showRight(choice, pane)}
                    >
                      <span class="truncate">{labels[choice]}</span>
                      {#if choice === 'changes' && count && !split}<span
                          class="text-caption tabular-nums"
                        >
                          {count}
                        </span>{/if}
                    </button>
                  {/each}
                </div>
                {#if controls}
                  <button
                    class={icon}
                    title={split ? 'Unsplit workbench' : 'Split workbench'}
                    aria-label={split ? 'Unsplit workbench' : 'Split workbench'}
                    aria-pressed={split}
                    onclick={() => previews.toggleRightSplit(wide ? screen : 0, choices)}
                  >
                    <Icon
                      name={split ? 'unsplit' : wide ? 'dock-right' : 'dock-bottom'}
                      size={16}
                    />
                  </button>
                  {#if wide && split}
                    <button
                      class={icon}
                      title="Change split direction"
                      aria-label="Change split direction"
                      onclick={() => (r.split = horizontal ? 'vertical' : 'horizontal')}
                    >
                      <Icon name={horizontal ? 'dock-bottom' : 'dock-right'} size={16} />
                    </button>
                  {/if}
                  {#if width >= 746 && screen >= 1024}
                    <button
                      class={icon}
                      title={r.expanded ? 'Show beside chat' : 'Expand inspector'}
                      aria-label={r.expanded ? 'Show beside chat' : 'Expand inspector'}
                      onclick={() => (r.expanded = !r.expanded)}
                    >
                      <Icon name={r.expanded ? 'dock-small' : 'dock-full'} size={16} />
                    </button>
                  {/if}
                {/if}

                <button
                  class={icon}
                  title={closeLabel}
                  aria-label={closeLabel}
                  onclick={() => previews.closePane(pane)}
                >
                  <Icon name="x" size={17} />
                </button>
              </div>
            {/if}
            {#if view === 'teams'}
              <div class="relative min-h-0 min-w-0 flex-1 overflow-hidden">
                {@render teams(pane)}
              </div>
            {/if}
            <div
              hidden={view !== 'changes'}
              class="relative min-h-0 min-w-0 flex-1 overflow-hidden"
            >
              {@render changes(pane)}
            </div>
            {#if view === 'preview'}
              <div class="relative min-h-0 min-w-0 flex-1 overflow-hidden">
                {@render preview(pane)}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </section>
  </div>
  {#if b.open && !maximized && !member}
    <WorkbenchGrip
      label="Resize bottom dock"
      resize={(d) => (b.height = clamp(dock - d, 180, limit))}
      reset={() => (b.height = 240)}
    />
  {/if}
  <section
    aria-label="Bottom dock"
    hidden={!b.open || member}
    class="relative flex min-h-0 min-w-0 shrink-0 flex-col"
    style:block-size={dock + 'px'}
  >
    {#if !multi && b.open}
      <div
        class="flex h-10 shrink-0 items-center gap-1 border-b border-border-subtle px-2 text-content-secondary"
      >
        <div class="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {#if terminal}<button
              class={tab}
              aria-pressed={b.tab === 'terminal'}
              onclick={() => switchBottom('terminal')}
            >
              <Icon name="terminal" size={15} />Terminal
            </button>{/if}
          {#if local}
            <button
              class={tab}
              aria-pressed={b.tab === 'servers'}
              onclick={() => switchBottom('servers')}
            >
              <Icon name="server" size={15} />Servers{#if servers}
                {servers}{/if}
            </button>
            <button
              class={tab}
              aria-pressed={b.tab === 'checks'}
              onclick={() => switchBottom('checks')}
            >
              <Icon name="activity" size={15} />Checks
            </button>
          {/if}
        </div>
        <button
          class={icon}
          title={b.expanded ? 'Restore dock' : 'Expand dock'}
          aria-label={b.expanded ? 'Restore dock' : 'Expand dock'}
          onclick={() => (b.expanded = !b.expanded)}
        >
          <Icon name={b.expanded ? 'dock-small' : 'dock-full'} size={16} />
        </button>
        <button
          class={icon}
          aria-label="Close bottom dock"
          title="Close bottom dock"
          onclick={() => previews.closeBottom()}
        >
          <Icon name="x" size={17} />
        </button>
      </div>
    {/if}
    <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">{@render utilities()}</div>
  </section>
</div>
