<script lang="ts">
  import WorkflowDialog from '#lib/chats/WorkflowDialog.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { defaults, moveShortcut } from './shortcuts.ts';
  import type { Place } from './places.ts';
  let {
    primary,
    more,
    change,
    close
  }: { primary: Place[]; more: Place[]; change: (items: Place[]) => void; close: () => void } =
    $props();
  let moving = $state('');
  let status = $state('');
  let group: HTMLDivElement;
  function move(item: Place, to: number) {
    const from = primary.findIndex((p) => p.href === item.href);
    const next = moveShortcut(primary, from, to);
    if (next === primary) return;
    change(next);
    status = item.label + ', position ' + (to + 1) + ' of ' + primary.length;
  }
  function start(event: PointerEvent & { currentTarget: HTMLButtonElement }, item: Place) {
    if (event.button !== 0 || !event.isPrimary) return;
    if (moving) return;
    // The grip changes position in the DOM. Capture on its stable list instead.
    group.setPointerCapture(event.pointerId);
    const track = (e: PointerEvent) => {
      if (e.pointerId === event.pointerId) drag(e, item);
    };
    const stop = () => {
      group.removeEventListener('pointermove', track);
      moving = '';
    };
    group.addEventListener('pointermove', track);
    group.addEventListener('lostpointercapture', stop, { once: true });
    moving = item.href;
  }
  function drag(event: PointerEvent, item: Place) {
    if (moving !== item.href || !event.isPrimary) return;
    const rows = Array.from(group.children);
    const to = rows.findIndex((row) => {
      const bounds = row.getBoundingClientRect();
      return event.clientY >= bounds.top && event.clientY < bounds.bottom;
    });
    if (to !== -1) move(item, to);
  }
  const control =
    'grid size-7 shrink-0 place-items-center rounded-8 text-content-secondary hover:bg-surface-inset hover:text-accent-label disabled:opacity-25 disabled:pointer-events-none';
</script>

<WorkflowDialog title="Customize sidebar" {close}>
  <div class="p-5">
    <p class="mb-4 text-small text-content-secondary">
      Drag shortcuts into order or use the arrows. Removed shortcuts stay in More.
    </p>
    <div class="grid items-start grid-cols-[1.25fr_1fr] gap-4 max-sm:grid-cols-1">
      <section aria-label="In sidebar">
        <h2 class="px-1 pb-2 font-semibold text-small">In sidebar</h2>
        <div class="rounded-12 border border-border-subtle p-1" bind:this={group}>
          {#each primary as p, i (p.href)}
            <div
              class="flex h-10 select-none items-center gap-0.5 rounded-8 text-small hover:bg-surface-window {moving ===
              p.href
                ? 'bg-accent-surface text-accent-label'
                : ''}"
            >
              <button
                type="button"
                class="{control} touch-none cursor-grab active:cursor-grabbing"
                aria-label="Reorder {p.label}"
                title="Drag or use the up and down arrow keys"
                onpointerdown={(e) => start(e, p)}
                onkeydown={(e) => {
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    move(p, i + (e.key === 'ArrowUp' ? -1 : 1));
                  }
                }}
              >
                <Icon name="grip" size={17} stroke={3} />
              </button>
              <Icon name={p.icon} size={16} /><span
                class="ms-1 min-w-0 flex-1 truncate"
                title={p.label}
              >
                {p.label}
              </span>
              <button
                class={control}
                aria-label="Move {p.label} up"
                disabled={!i}
                onclick={() => move(p, i - 1)}
              >
                <Icon name="chevron-down" class="rotate-180" size={14} />
              </button>
              <button
                class={control}
                aria-label="Move {p.label} down"
                disabled={i === primary.length - 1}
                onclick={() => move(p, i + 1)}
              >
                <Icon name="chevron-down" size={14} />
              </button>
              <button
                class={control}
                title="Move to More"
                aria-label="Move {p.label} to More"
                onclick={() => {
                  change(primary.filter((item) => item.href !== p.href));
                  status = p.label + ' moved to More.';
                }}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          {:else}<p class="p-3 text-small text-content-muted">Add a shortcut from More.</p>{/each}
        </div>
      </section>
      <section aria-label="In More">
        <h2 class="px-1 pb-2 font-semibold text-small">In More</h2>
        <div class="rounded-12 bg-surface-window p-1">
          {#each more as p (p.href)}
            <button
              class="flex h-10 w-full items-center gap-2 rounded-8 px-2 text-start text-small text-content-secondary hover:bg-accent-surface hover:text-accent-label"
              aria-label="Add {p.label} to sidebar"
              onclick={() => {
                change([...primary, p]);
                status = p.label + ' added to sidebar.';
              }}
            >
              <Icon name={p.icon} size={16} /><span class="flex-1">{p.label}</span><Icon
                name="plus"
                class="text-accent-label"
                size={16}
              />
            </button>
          {:else}<p class="p-3 text-small text-content-muted">
              All shortcuts are in the sidebar.
            </p>{/each}
        </div>
      </section>
    </div>
    <span class="sr-only" role="status">{status}</span>
  </div>
  {#snippet footer()}
    <div class="flex items-center justify-between gap-2 border-t border-border-subtle px-5 py-3">
      <Button
        variant="quiet"
        onclick={() => {
          change(defaults);
          status = 'Default shortcuts restored.';
        }}
      >
        Restore defaults
      </Button>
      <Button onclick={close}>Done</Button>
    </div>
  {/snippet}
</WorkflowDialog>
