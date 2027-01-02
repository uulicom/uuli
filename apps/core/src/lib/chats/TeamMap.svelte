<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { tick } from 'svelte';
  import ActivitySpinner from '#lib/ui/ActivitySpinner.svelte';
  import { formatDuration } from '#lib/ui/format.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import type { TeamRow, Entry } from './team-feed.ts';
  import type { Ticket } from './workflow-activity.ts';
  import TeamStepDetail from './TeamStepDetail.svelte';
  import { teamMap } from './team-map.ts';

  let {
    rows,
    docked = false,
    progressLabel,
    coordinator,
    current,
    selected = $bindable(''),
    collapsed = $bindable(false),
    run,
    updates,
    onUpdates,
    onUsage,
    onChat
  }: {
    rows: TeamRow[];
    docked?: boolean;
    coordinator: import('svelte').Snippet;
    progressLabel: string;
    current: number;
    selected?: string;
    collapsed?: boolean;
    run: Ticket;
    updates: Entry[];
    onUpdates: (row: TeamRow) => void;
    onUsage: () => void;
    onChat: (post?: string) => void;
  } = $props();

  let detail = $state('');
  const byId = $derived(new Map(rows.map((row) => [row.id, row])));
  const inspecting = $derived(docked ? byId.get(detail) : undefined);
  let width = $state(0);
  let height = $state(0);
  let leadHeight = $state(0);
  let boardWidth = $state(0);
  let boardHeight = $state(0);
  let zoom = $state<number>();
  let paged = $state(false);
  // Lay out in portrait slots, independent of spare window space. On large
  // displays enlarge the whole composition a little, never just the wires.
  const fit = $derived(
    width && height > leadHeight && boardWidth && boardHeight
      ? Math.min(
          Math.min(1.4, Math.max(1, Math.min(width / 1050, height / 820))),
          width / boardWidth,
          (height - leadHeight) / boardHeight
        )
      : 1
  );
  // A large plan can shrink below readable size in a tile. Start on the
  // selected step and leave Fit available for the complete plan.
  let fitRequested = $state(false);
  const fitted = $derived(!docked || fitRequested || fit >= 0.82);
  const scale = $derived(zoom ?? (fitted ? fit : 0.82));
  let panned = $state(false);
  function fitAll() {
    fitRequested = true;
    panned = false;
    zoom = undefined;
    paged = false;
    collapsed = false;
  }
  let recent = $state<string[]>([]);
  const capacity = $derived(Math.max(4, Math.floor(width / 110)));
  const step = $derived(
    byId.get(selected) ??
      rows.find((r) => r.needs) ??
      rows.find((r) => r.live) ??
      rows[current] ??
      rows[0]
  );
  const plan = $derived(
    teamMap(rows, collapsed, paged ? capacity : Infinity, [step.id, ...recent])
  );
  const dense = $derived((height - leadHeight) / plan.layers.length < 162);
  const slot = $derived(
    Math.min(docked ? 236 : 200, Math.max(docked ? 188 : 120, (width - 32) / plan.columns))
  );
  const nodes = $derived(plan.layers.flat());
  const active = $derived(nodes.find((node) => node.ids.includes(step.id))!);
  const complete = $derived(
    new Set(nodes.filter((n) => n.ids.every((id) => byId.get(id)?.done)).map((n) => n.key))
  );
  const assignment = $derived(step.stage.item?.brief || step.stage.goal);
  const inputs = $derived((step.dependsOn ?? []).flatMap((id) => byId.get(id) ?? []));
  // Draw the selected route last so a sibling cannot paint over its trunk.
  const routes = $derived(
    plan.edges
      .map((edge, i) => ({
        i,
        lit: edge.from === active.key || edge.to === active.key,
        pending: !complete.has(edge.from)
      }))
      .sort((a, b) => Number(a.lit) - Number(b.lit))
  );
  let board: HTMLDivElement;
  let viewport: HTMLDivElement;

  // Anchor in the board’s own coordinate system so centered layouts and RTL
  // scrolling keep the point under the pointer as the scaled frame changes.
  async function zoomAt(amount: number, x: number, y: number) {
    const next = Math.min(2, Math.max(Math.min(fit, 0.1), amount));
    if (scale === next) return;
    const before = board.getBoundingClientRect();
    const u = (x - before.left) / scale;
    const v = (y - before.top) / scale;
    panned = true;
    zoom = next;
    await tick();
    if (!board || !viewport || zoom !== next) return;
    const after = board.getBoundingClientRect();
    viewport.scrollBy(after.left + u * next - x, after.top + v * next - y);
  }

  function zoomCenter(amount: number) {
    const rect = viewport.getBoundingClientRect();
    void zoomAt(amount, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  // Leave normal clicks, keyboard activation and touch scrolling alone. Once
  // a mouse drag clears the threshold, the canvas owns it even over a node.
  function panMap(el: HTMLDivElement) {
    const controller = new AbortController();
    const { signal } = controller;
    let dragged = false;
    let start: { id: number; x: number; y: number; left: number; top: number } | undefined;
    const end = (e: PointerEvent) => {
      if (e.pointerId !== start?.id) return;
      start = undefined;
      el.classList.remove('dragging');
    };
    el.addEventListener(
      'pointerdown',
      (e) => {
        dragged = false;
        if (e.pointerType !== 'mouse' || (e.button !== 0 && e.button !== 1)) return;
        if (e.button === 1) e.preventDefault();
        start = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          left: el.scrollLeft,
          top: el.scrollTop
        };
      },
      { signal }
    );
    el.addEventListener('dragstart', (e) => e.preventDefault(), { signal });
    el.addEventListener(
      'pointermove',
      (e) => {
        if (!start || start.id !== e.pointerId) return;
        if (!(e.buttons & 5)) return end(e);
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (!el.hasPointerCapture(e.pointerId)) {
          if (Math.hypot(dx, dy) < 4) return;
          dragged = true;
          el.setPointerCapture(e.pointerId);
          el.classList.add('dragging');
          panned = true;
        }
        el.scrollTo(start.left - dx, start.top - dy);
      },
      { signal }
    );
    el.addEventListener('pointerup', end, { signal });
    el.addEventListener('pointercancel', end, { signal });
    el.addEventListener('lostpointercapture', end, { signal });
    el.addEventListener(
      'click',
      (e) => {
        if (!dragged || !e.detail) return;
        e.preventDefault();
        e.stopPropagation();
      },
      { signal, capture: true }
    );
    el.addEventListener(
      'wheel',
      (e) => {
        if (!e.deltaY) {
          if (e.deltaX) panned = true;
          return;
        }
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1;
        const delta = Math.max(-0.45, Math.min(0.45, e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.002)));
        void zoomAt(scale * Math.exp(-delta), e.clientX, e.clientY);
      },
      { signal, passive: false }
    );
    el.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'touch') panned = true;
      },
      { signal, passive: true }
    );
    return { destroy: () => controller.abort() };
  }
  let paths = $state.raw<string[]>([]);
  let launch = $state('');

  // Round the two elbows of a horizontal run. For short offsets the radii
  // meet in the middle. A straight handoff stays perfectly vertical.
  function branch(from: number, to: number, y: number, room: number) {
    const dx = to - from;
    if (Math.abs(dx) < 0.25) return '';
    const r = Math.min(12, Math.abs(dx) / 2, room);
    const turn = Math.sign(dx) * r;
    return `V${y - r} Q${from} ${y} ${from + turn} ${y} H${to - turn} Q${to} ${y} ${to} ${y + r}`;
  }

  function inspect(id: string) {
    selected = id;
    detail = id;
  }
  async function back() {
    detail = '';
    await tick();
    const node = board?.querySelector<HTMLElement>('[aria-pressed=true]');
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  async function show(id: string, expand = false) {
    recent = [id, ...recent.filter((other) => other !== id && byId.has(other))];
    selected = id;
    if (expand) collapsed = false;
    await tick();
    board?.querySelector<HTMLElement>('[aria-pressed=true]')?.focus({ preventScroll: true });
  }

  // Measure the labels as well as the portraits. Two-line titles, font changes
  // and zoom must all leave clear space for the links between ranks.
  $effect(() => {
    const { edges, layers } = plan;
    const root = board;
    const factor = scale;
    let disposed = false;
    function draw() {
      if (disposed) return;
      const buttons = root.querySelectorAll<HTMLButtonElement>('[data-node]');
      const origin = root.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(root).rowGap);
      const half = (gap - 13) / 2;
      const points = new Map(
        Array.from(buttons, (button) => {
          const rect = button.getBoundingClientRect();
          const rank = button.parentElement!.getBoundingClientRect();
          return [
            button.dataset.node!,
            {
              x: (rect.left - origin.left + rect.width / 2) / factor,
              start: (rect.bottom - origin.top) / factor + 4,
              bend: (rank.bottom - origin.top) / factor + 4,
              end: (rect.top - origin.top) / factor - 9
            }
          ];
        })
      );
      const centre = origin.width / factor / 2;
      launch = layers[0]
        .map(({ key }) => {
          const b = points.get(key)!;
          return `M${centre} 4 ${branch(centre, b.x, (4 + b.end) / 2, (b.end - 4) / 2)} V${b.end}`;
        })
        .join(' ');
      const rtl = getComputedStyle(root).direction === 'rtl';
      paths = edges.map(({ from, to, via }) => {
        const a = points.get(from)!;
        const b = points.get(to)!;
        const start = `M${a.x} ${a.start} V${a.bend}`;
        if (via !== undefined) {
          const x = centre * 2 * (rtl ? 1 - via : via);
          return `${start} ${branch(a.x, x, a.bend + half, half)} ${branch(x, b.x, b.end - half, half)} V${b.end}`;
        }
        const y = (a.bend + b.end) / 2;
        return `${start} ${branch(a.x, b.x, y, (b.end - a.bend) / 2)} V${b.end}`;
      });
    }
    const observer = new ResizeObserver(draw);
    // A new viewport width can choose another page during mount. Wait until
    // the matching keyed buttons have been rendered before reading geometry.
    void tick().then(() => {
      if (disposed) return;
      draw();
      observer.observe(root);
      for (const button of root.querySelectorAll('[data-node]')) observer.observe(button);
    });
    return () => {
      disposed = true;
      observer.disconnect();
    };
  });

  // Keep a wide fan-out navigable without moving the surrounding chat.
  $effect(() => {
    void active.key;
    void scale;
    void width;
    void height;
    void boardWidth;
    void boardHeight;
    if (panned) return;
    if (zoom === undefined && fitted) {
      const direction = getComputedStyle(viewport).direction === 'rtl' ? -1 : 1;
      viewport.scrollTo(
        (direction * (viewport.scrollWidth - width)) / 2,
        (viewport.scrollHeight - height) / 2
      );
      return;
    }
    const node = board.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    if (docked && zoom === undefined) {
      // Keep adjacent steps in sight when the selected card sits at a map edge.
      const frame = board.getBoundingClientRect();
      const offset = (position: number, start: number, size: number, visible: number) =>
        visible >= size
          ? start + (size - visible) / 2
          : Math.max(start, Math.min(start + size - visible, position - visible / 2));
      viewport.scrollLeft += offset(
        rect.left + rect.width / 2 - view.left,
        frame.left - view.left,
        frame.width,
        view.width
      );
      viewport.scrollTop += offset(
        rect.top + rect.height / 2 - view.top,
        frame.top - view.top - leadHeight,
        frame.height + leadHeight,
        view.height
      );
      return;
    }
    if (rect.left < view.left || rect.right > view.right)
      viewport.scrollLeft += rect.left - view.left + (rect.width - view.width) / 2;
    if (rect.top < view.top || rect.bottom > view.bottom)
      viewport.scrollTop += rect.top - view.top + (rect.height - view.height) / 2;
  });
</script>

{#snippet face(row: TeamRow, size: number)}
  {#if row.spec}
    <WorkerIdentity spec={row.spec} {size} iconOnly />
  {:else}
    <AgentFace agent={row.agent} {size} />
  {/if}
{/snippet}

{#snippet badge(row: TeamRow)}
  <span
    class="badge absolute -end-0.5 -bottom-0.5 size-5 rounded-full grid place-items-center ring-2 ring-surface-window {row.done
      ? 'bg-status-success text-surface-page'
      : row.live
        ? 'bg-accent text-surface-page'
        : row.state === 'failed'
          ? 'bg-status-danger text-surface-page'
          : row.needs || row.state === 'interrupted'
            ? 'bg-status-caution text-surface-page'
            : 'bg-surface-inset text-content-secondary'}"
  >
    <Icon
      size={14}
      stroke={2.5}
      name={row.done
        ? 'check'
        : row.live
          ? 'activity'
          : row.state === 'failed'
            ? 'x'
            : row.state === 'interrupted'
              ? 'pause'
              : row.needs
                ? 'alert'
                : row.state === 'cancelled' || row.state === 'skipped'
                  ? 'stop'
                  : 'clock'}
    />
  </span>
{/snippet}

<div
  inert={!!inspecting}
  class={['map min-w-0 min-h-0 flex flex-col bg-surface-window', { docked: docked }]}
  role="group"
  aria-label="Team work map"
>
  <div class="toolbar flex flex-wrap items-center gap-x-3 gap-y-1 px-5 pt-4 pb-2">
    <h2 class="font-display text-heading font-semibold">Work map</h2>
    <span class="text-small text-content-secondary tabular-nums">
      {progressLabel}
    </span>
    {#if plan.foldable}
      <button
        type="button"
        class="ms-auto inline-flex items-center gap-1 text-content-link text-small font-medium hover:underline py-1"
        onclick={() => (collapsed = !collapsed)}
      >
        <Icon name="branch" size={14} />{collapsed ? 'Expand' : 'Collapse'} parallel steps
      </button>
    {/if}
  </div>
  <div
    class="canvas overflow-auto flex-1 min-h-0 min-w-0"
    {@attach fromAction(panMap)}
    bind:this={viewport}
    bind:clientWidth={width}
    bind:clientHeight={height}
  >
    <div
      class="flex flex-col items-center justify-center w-max box-content"
      style:min-inline-size={width + 'px'}
      style:min-block-size={height + 'px'}
      style:padding={height / 2 + 'px ' + width / 2 + 'px'}
    >
      <div class="px-3" style:max-inline-size={width + 'px'} bind:offsetHeight={leadHeight}>
        {@render coordinator()}
      </div>
      <div
        class="frame relative"
        style:inline-size={Math.ceil(boardWidth * scale) + 'px'}
        style:block-size={Math.ceil(boardHeight * scale) + 'px'}
      >
        <div
          class={['board absolute', { dense: dense }]}
          bind:this={board}
          bind:offsetWidth={boardWidth}
          bind:offsetHeight={boardHeight}
          style:inline-size={Math.floor(slot * plan.columns + 32) + 'px'}
          style:--columns={plan.columns}
          style:transform={'scale(' + scale + ')'}
        >
          <svg
            class="absolute inset-0 size-full pointer-events-none"
            aria-hidden="true"
            fill="none"
            stroke-linecap="round"
          >
            <path class="delegation" d={launch} />
            {#each routes as route (route.i)}
              <path
                data-edge
                class={{ lit: route.lit, complete: docked && !route.pending }}
                d={paths[route.i]}
                stroke-dasharray={route.pending ? '3 4' : undefined}
              />
            {/each}
          </svg>
          {#each plan.layers as layer (layer[0].key)}
            <div class="rank grid items-start">
              {#each layer as node (node.key)}
                {const group = $derived(node.ids.length > 1)}
                {const row = $derived(byId.get(node.ids[0])!)}
                {const label = $derived(
                  node.page
                    ? (node.page === 'previous' ? 'Previous steps' : 'Next steps') +
                        ' · ' +
                        node.ids.length +
                        ' more'
                    : group
                      ? 'Expand ' + node.ids.length + ' parallel steps'
                      : row.number + ' · ' + row.name + ' · ' + row.title + ' · ' + row.status
                )}
                <button
                  type="button"
                  class={[
                    'node relative min-w-0 flex flex-col items-center rounded-10 text-center',
                    { 'card-node': docked && !group && !node.page }
                  ]}
                  data-node={node.key}
                  style:inset-inline-start={node.x * 100 + '%'}
                  aria-pressed={node.page ? undefined : active === node}
                  aria-label={label}
                  title={label}
                  onclick={() => {
                    if (node.page)
                      return show(node.page === 'previous' ? node.ids.at(-1)! : node.ids[0]);
                    if (docked && !group) return inspect(row.id);
                    return show(group && active === node ? step.id : row.id, group);
                  }}
                >
                  {#if node.page}
                    <span class="portrait flex items-center justify-center">
                      <span
                        class="size-10 grid place-items-center bg-surface-card text-content-link rounded-full border border-border-control"
                      >
                        <Icon
                          name="chevron-right"
                          class={node.page === 'previous' ? 'rotate-180' : ''}
                        />
                      </span>
                    </span>
                    <span class="text-small font-medium text-content-link">
                      {node.ids.length} more
                    </span>
                  {:else if group}
                    <span class="portrait flex items-center justify-center">
                      {#each node.ids.slice(0, 3) as id}
                        <span class="stacked grid rounded-full ring-2 ring-surface-window">
                          {@render face(byId.get(id)!, 40)}
                        </span>
                      {/each}
                    </span>
                    <span class="font-semibold text-body">{node.ids.length} parallel steps</span>
                    <span class="text-small text-content-secondary">
                      {node.ids.filter((id) => byId.get(id)?.done).length} complete
                    </span>
                  {:else if docked}
                    <span class="w-full flex items-center gap-1.5">
                      {@render face(row, 24)}
                      <strong class="text-small truncate min-w-0">{row.name}</strong>
                      <span class="flex items-center gap-1 text-caption ms-auto {row.tone}">
                        {#if row.live}<ActivitySpinner />{:else if row.done}<Icon
                            name="check"
                            size={13}
                          />{/if}
                        <span class="truncate max-w-20">{row.status}</span>
                      </span>
                    </span>
                    <span class="w-full text-small truncate text-content-secondary">
                      {row.number} · {row.title}
                    </span>
                    {#if row.usage}
                      <span
                        title={[row.usage.title, row.usage.context].filter(Boolean).join(' · ')}
                        class="w-full truncate text-caption text-content-muted tabular-nums"
                      >
                        {formatDuration(row.usage.ms)} · {row.usage.label}
                      </span>
                    {/if}
                  {:else}
                    <span class={['portrait relative grid rounded-full', { working: row.live }]}>
                      {@render face(row, dense ? 44 : 60)}
                      {@render badge(row)}
                    </span>
                    <span class="who max-w-full truncate text-body font-semibold">
                      <span class="text-content-secondary font-medium tabular-nums">
                        {row.number}
                      </span>
                      {row.name}{row.count > 1 ? ' +' + (row.count - 1) : ''}
                    </span>
                    <span class="job text-small text-content-secondary line-clamp-2 wrap-anywhere">
                      {row.title}
                    </span>
                  {/if}
                </button>
              {/each}
            </div>
          {/each}
        </div>
      </div>
    </div>
  </div>
  <div
    class="zoom mx-auto flex items-center gap-0.5 rounded-10 bg-surface-card border border-border-subtle p-1 text-small text-content-secondary my-2"
    role="group"
    aria-label="Map zoom"
  >
    <button
      type="button"
      aria-label="Zoom out"
      title="Zoom out"
      disabled={scale <= Math.min(fit, 0.1)}
      onclick={() => zoomCenter(scale / 1.25)}
    >
      −
    </button>
    <button
      type="button"
      aria-label="Reset zoom to 100%"
      title="Actual size"
      class="tabular-nums"
      onclick={() => {
        panned = false;
        zoom = 1;
      }}
    >
      {Math.round(scale * 100)}%
    </button>
    <button
      type="button"
      aria-label="Zoom in"
      title="Zoom in"
      disabled={scale >= 2}
      onclick={() => zoomCenter(scale * 1.25)}
    >
      <Icon name="plus" size={16} />
    </button>
    <span class="h-4 border-s border-border-subtle mx-1"></span>
    <button
      type="button"
      title="Fit the whole map as work changes"
      aria-label="Fit map to window"
      aria-pressed={fitted && !panned && zoom === undefined && !paged && !collapsed}
      onclick={fitAll}
    >
      Fit
    </button>
    {#if !collapsed && (paged || plan.layers.some((layer) => layer.length > capacity))}
      <button
        type="button"
        title="Browse wide groups a page at a time"
        aria-pressed={paged}
        onclick={() => {
          panned = false;
          paged = !paged;
          zoom = paged ? 1 : undefined;
        }}
      >
        Browse
      </button>
    {/if}
  </div>
</div>

{#if inspecting}
  {#key inspecting.id}
    <TeamStepDetail
      step={inspecting}
      {rows}
      {run}
      {updates}
      {inspect}
      {back}
      {onUpdates}
      {onChat}
      {onUsage}
    />
  {/key}
{:else if !docked}
  <div
    role="group"
    aria-label="Selected step"
    class="detail min-w-0 overflow-auto px-5 py-4 border-b border-border-subtle"
  >
    <div class="flex items-center gap-3">
      {@render face(step, 42)}
      <div class="min-w-0">
        <h2
          class="font-display text-heading font-semibold line-clamp-2 wrap-anywhere"
          title={step.title}
        >
          {step.name} · {step.title}
        </h2>
        <div class="text-small text-content-secondary mt-0.5">
          Step {step.number} · <span class={step.tone}>{step.status}</span>
        </div>
      </div>
    </div>
    {#if inputs.length}
      <div class="mt-2 flex items-center flex-wrap gap-1.5 text-small text-content-secondary">
        <span class="me-1">{inputs.length === 1 ? 'Input' : 'Inputs'}</span>
        {#each inputs as input}
          <button
            type="button"
            class="inline-flex items-center rounded-8 bg-surface-window border border-border-subtle px-2 py-1 text-content-link font-medium hover:bg-accent-surface"
            aria-label={'Select input ' + input.number + ' · ' + input.name + ' · ' + input.title}
            title={input.title}
            onclick={() => show(input.id, true)}
          >
            {input.number} · {input.name}
          </button>
        {/each}
      </div>
    {/if}
    {#if assignment && assignment.trim() !== step.title.trim()}
      <p class="line-clamp-2 text-body wrap-anywhere mt-3" title={assignment}>{assignment}</p>
    {/if}
    <div
      class="actions flex flex-wrap items-center gap-x-5 gap-y-1 text-small font-medium text-content-link mt-2"
    >
      {#if step.href}
        <a href={step.href} class="inline-flex items-center gap-1.5 py-1 hover:underline">
          <Icon name="chat" size={15} />Open chat<Icon name="arrow-right" size={14} />
        </a>
      {/if}
      {#if step.step}
        <button
          type="button"
          class="py-1 hover:underline"
          onclick={() => onChat('task-' + step.step!.taskId)}
        >
          Show in Team chat
        </button>
      {:else}
        <button type="button" class="py-1 hover:underline" onclick={() => onChat()}>
          Back to Team chat
        </button>
      {/if}
    </div>
  </div>
{/if}

<style>
  .map {
    grid-area: 1/1/3/2;
    border-inline-end: 1px solid var(--color-border-subtle);
  }
  .detail {
    max-block-size: min(32vh, 14rem);
  }
  .map.docked {
    grid-area: 1/1;
    background: radial-gradient(circle, var(--color-border-subtle) 0.8px, transparent 1px) center /
      1rem 1rem;
  }
  .map[inert] {
    visibility: hidden;
  }
  .zoom button {
    border-radius: 0.375rem;
    padding-inline: 0.5rem;
    min-inline-size: 1.875rem;
    block-size: 1.875rem;
    display: grid;
    place-items: center;
    font-weight: 500;
  }
  .zoom button:disabled {
    opacity: 0.45;
  }
  .zoom button:enabled:hover,
  .zoom button[aria-pressed='true'] {
    color: var(--color-accent-label);
    background: var(--color-accent-surface);
  }
  .canvas {
    cursor: grab;
    user-select: none;
    scrollbar-width: none;
    overscroll-behavior: contain;
    overflow-anchor: none;
  }
  .canvas:global(.dragging),
  .canvas:global(.dragging) :global(*) {
    cursor: grabbing;
  }
  .frame {
    overflow: clip;
  }
  .board {
    transform-origin: top left;
    inset-inline-start: 0;
    padding-block: 3.25rem 1rem;
    padding-inline: 1rem;
    display: grid;
    gap: 3.5rem;
  }
  .board.dense {
    gap: 2.5rem;
    padding-block: 2.75rem 0.5rem;
  }
  .dense .portrait {
    block-size: 44px;
    margin-block-end: 0.375rem;
  }
  .dense .badge {
    inline-size: 1rem;
    block-size: 1rem;
  }
  .rank {
    grid-template-columns: minmax(0, 1fr);
  }
  .node {
    grid-area: 1/1;
    justify-self: start;
    inline-size: min(10rem, calc(100% / var(--columns) - 0.375rem));
    transform: translateX(-50%);
    scroll-margin: 1rem;
  }
  .node.card-node {
    inline-size: min(14rem, calc(100% / var(--columns) - 0.875rem));
    text-align: start;
    align-items: start;
    gap: 0.375rem;
    padding: 0.625rem 0.75rem;
    background: var(--color-surface-card);
    border: 1px solid var(--color-border-control);
    box-shadow: var(--shadow-1);
    color: var(--color-content-primary);
  }
  .node.card-node:hover,
  .node.card-node[aria-pressed='true'] {
    border-color: var(--color-accent);
    box-shadow: 0 0 0 2px var(--color-accent-surface);
  }
  .node:dir(rtl) {
    transform: translateX(50%);
  }
  .portrait {
    margin-block-end: 0.5rem;
    block-size: 60px;
  }
  .stacked + .stacked {
    margin-inline-start: -1rem;
  }
  .working {
    box-shadow: 0 0 0 4px var(--color-accent-surface);
  }
  .node:hover .portrait {
    border-radius: 999px;
    box-shadow: 0 0 0 4px var(--color-accent-surface);
  }
  .node[aria-pressed='true'] .portrait {
    border-radius: 999px;
    box-shadow:
      0 0 0 3px var(--color-surface-window),
      0 0 0 5px var(--color-accent);
  }
  .node[aria-pressed='true'],
  .node[aria-pressed='true'] .job,
  .node:hover {
    color: var(--color-accent-label);
  }
  path {
    stroke: var(--color-border-strong);
    stroke-width: 1.5;
  }
  path.delegation {
    stroke-dasharray: 2 4;
  }
  path.complete {
    stroke: var(--color-status-success);
  }
  path.lit {
    stroke: var(--color-accent);
    stroke-width: 2;
  }
  @container (max-width:49rem) {
    .map {
      grid-area: 1/1;
      border-inline-end: 0;
      border-block-end: 1px solid var(--color-border-subtle);
    }
    .detail {
      padding: 0.875rem 1rem;
    }
    .toolbar {
      padding: 0.5rem 1rem;
    }
    .toolbar h2 {
      display: none;
    }
    .board {
      padding-inline: 0.25rem;
      padding-block: 2.5rem 0.5rem;
      gap: 2.75rem;
    }
  }
</style>
