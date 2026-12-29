<script lang="ts">
  import { tick } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import AgentFace from './AgentFace.svelte';
  import WorkerIdentity from './WorkerIdentity.svelte';
  import type { TeamRow } from './team-feed.ts';
  import { teamMap } from './team-map.ts';

  let {
    rows,
    current,
    selected = $bindable(''),
    collapsed = $bindable(false),
    onChat
  }: {
    rows: TeamRow[];
    current: number;
    selected?: string;
    collapsed?: boolean;
    onChat: (post?: string) => void;
  } = $props();

  const byId = $derived(new Map(rows.map((row) => [row.id, row])));
  let width = $state(0);
  let recent = $state<string[]>([]);
  const capacity = $derived(Math.max(4, Math.floor(width / 110)));
  const step = $derived(
    byId.get(selected) ??
      rows.find((r) => r.needs) ??
      rows.find((r) => r.live) ??
      rows[current] ??
      rows[0]
  );
  const plan = $derived(teamMap(rows, collapsed, capacity, [step.id, ...recent]));
  const nodes = $derived(plan.layers.flat());
  const active = $derived(nodes.find((node) => node.ids.includes(step.id))!);
  const complete = $derived(
    new Set(nodes.filter((n) => n.ids.every((id) => byId.get(id)?.done)).map((n) => n.key))
  );
  const assignment = $derived(step.stage.item?.brief || step.stage.goal);
  let board: HTMLDivElement;
  let viewport: HTMLDivElement;
  let paths = $state.raw<string[]>([]);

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
    const { edges } = plan;
    const root = board;
    let disposed = false;
    function draw() {
      if (disposed) return;
      const buttons = root.querySelectorAll<HTMLButtonElement>('[data-node]');
      const origin = root.getBoundingClientRect();
      const points = new Map(
        Array.from(buttons, (button) => {
          const rect = button.getBoundingClientRect();
          const rank = button.parentElement!.getBoundingClientRect();
          return [
            button.dataset.node!,
            {
              x: rect.left - origin.left + rect.width / 2,
              start: rect.bottom - origin.top + 4,
              bend: rank.bottom - origin.top + 4,
              end: rect.top - origin.top - 9
            }
          ];
        })
      );
      paths = edges.map(({ from, to, via }) => {
        const a = points.get(from)!;
        const b = points.get(to)!;
        const start = `M${a.x} ${a.start} V${a.bend}`;
        if (via !== undefined) {
          const x = origin.width * via;
          return `${start} C${a.x} ${a.bend + 16} ${x} ${a.bend} ${x} ${a.bend + 24} V${b.end - 24} C${x} ${b.end} ${b.x} ${b.end - 16} ${b.x} ${b.end}`;
        }
        const y = (a.bend + b.end) / 2;
        return `${start} C${a.x} ${y} ${b.x} ${y} ${b.x} ${b.end}`;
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
    const node = board.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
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
  class="map min-w-0 min-h-0 flex flex-col bg-surface-window"
  role="group"
  aria-label="Team work map"
>
  <div class="toolbar flex flex-wrap items-center gap-x-3 gap-y-1 px-5 pt-4 pb-2">
    <h2 class="font-display text-heading font-semibold">Work map</h2>
    <span class="text-small text-content-secondary tabular-nums">
      {rows.filter((r) => r.done).length} of {rows.length} complete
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
  <div class="overflow-auto flex-1 min-h-0" bind:this={viewport} bind:clientWidth={width}>
    <div class="board relative" bind:this={board} style:--columns={plan.columns}>
      <svg
        class="absolute inset-0 size-full pointer-events-none"
        aria-hidden="true"
        fill="none"
        stroke-linecap="round"
      >
        {#each plan.edges as edge, i}
          <path
            data-edge
            class:lit={edge.from === active.key || edge.to === active.key}
            d={paths[i]}
            stroke-dasharray={complete.has(edge.from) ? undefined : '3 4'}
          />
        {/each}
      </svg>
      {#each plan.layers as layer (layer[0].key)}
        <div class="rank grid items-start">
          {#each layer as node (node.key)}
            {@const group = node.ids.length > 1}
            {@const row = byId.get(node.ids[0])!}
            {@const label = node.page
              ? (node.page === 'previous' ? 'Previous steps' : 'Next steps') +
                ' · ' +
                node.ids.length +
                ' more'
              : group
                ? 'Expand ' + node.ids.length + ' parallel steps'
                : row.number + ' · ' + row.name + ' · ' + row.title + ' · ' + row.status}
            <button
              type="button"
              class="node relative min-w-0 flex flex-col items-center rounded-10 text-center"
              data-node={node.key}
              style:inset-inline-start={node.x * 100 + '%'}
              aria-pressed={node.page ? undefined : active === node}
              aria-label={label}
              title={label}
              onclick={() => {
                if (node.page)
                  return show(node.page === 'previous' ? node.ids.at(-1)! : node.ids[0]);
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
                <span class="text-small font-medium text-content-link">{node.ids.length} more</span>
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
              {:else}
                <span class="portrait relative grid rounded-full">
                  {@render face(row, 60)}
                  {@render badge(row)}
                </span>
                <span class="who max-w-full truncate text-body font-semibold">
                  <span class="text-content-secondary font-medium tabular-nums">{row.number}</span>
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
  {#if assignment}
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

<style>
  .map {
    grid-area: 1/1/3/2;
    border-inline-end: 1px solid var(--color-border-subtle);
  }
  .detail {
    max-block-size: min(32vh, 14rem);
  }
  .board {
    --slot: 5.5rem;
    min-inline-size: calc(var(--columns) * var(--slot));
    padding: 1.25rem 1rem 1.5rem;
    display: grid;
    gap: 2.5rem;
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
    }
  }
</style>
