<script lang="ts">
  import { FIXTURE_GRAPH, fixtureAround } from '#lib/memory-map/fixture.ts';
  import MemoryMap from '#lib/memory-map/MemoryMap.svelte';
  import type { MemoryGraph } from '#lib/memory-map/types.ts';

  /**
   * The memory map on a made-up person's memory, for designing and checking it
   * without anyone's real data.
   *
   *   /dev/memory-map                    the whole map, full window
   *   /dev/memory-map?focus=e:lumen      opens focused on one node
   *   /dev/memory-map?find=lum           lights every node whose name has "lum" in it
   *   /dev/memory-map?box=1              in a box the size the memory page gives it
   *   /dev/memory-map?chrome=0           without this page's own strip, for screenshots
   *   /dev/memory-map?live=1             this Mac's own memory in the same frame (never for saved frames)
   */
  const query = new URLSearchParams(window.location.search);
  const chrome = query.get('chrome') !== '0';
  const boxed = query.get('box') === '1';

  const live = query.get('live') === '1';

  let graph = $state.raw<MemoryGraph>(
    live ? { nodes: [], edges: [], kept: 0, perBucket: {} } : FIXTURE_GRAPH
  );
  if (live) {
    // A developer's page: a failed read keeps the empty map and says why in the console.
    void fetch('/api/graph?limit=500')
      .then((r) => {
        if (!r.ok) throw new Error(`/api/graph: ${r.status}`);
        return r.json();
      })
      .then((g: MemoryGraph) => (graph = g))
      .catch((e: unknown) => console.error('memory map: the live graph did not load', e));
  }

  let focus = $state<string | null>(query.get('focus'));
  let find = $state(query.get('find') ?? '');
  let last = $state('');

  const highlight = $derived.by(() => {
    const q = find.trim().toLowerCase();
    if (!q) return [];
    return graph.nodes.filter((n) => n.label.toLowerCase().includes(q)).map((n) => n.id);
  });
</script>

<main class={{ boxed: boxed }}>
  <section>
    <MemoryMap
      {graph}
      {focus}
      {highlight}
      around={live ? undefined : fixtureAround}
      onfocus={(id) => {
        focus = id;
        last = `onfocus(${id === null ? 'null' : `"${id}"`})`;
      }}
    />
  </section>
</main>

{#if chrome}
  <nav class="dev" aria-label="Development">
    <input bind:value={find} placeholder="highlight by name" aria-label="Highlight by name" />
    <button type="button" onclick={() => (focus = 'e:lumen')}>e:lumen</button>
    <button type="button" onclick={() => (focus = 'b:projects')}>b:projects</button>
    <button type="button" onclick={() => (focus = 't:local-models')}>t:local-models</button>
    <button type="button" onclick={() => (focus = 'o:two-products')}>o:two-products</button>
    <button type="button" onclick={() => (focus = null)}>clear</button>
    <a href="?box={boxed ? 0 : 1}" data-sveltekit-reload>{boxed ? 'full window' : 'page box'}</a>
    {#if last}<output>{last}</output>{/if}
  </nav>
{/if}

<style>
  main {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    block-size: 100%;
    padding: 2.5rem 1rem 2.5rem;
    box-sizing: border-box;
  }
  section {
    flex: 1;
    inline-size: 100%;
    min-block-size: 0;
    border-radius: var(--radius-24);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-sunken) 60%, transparent);
    overflow: hidden;
  }
  /* The box the memory page mounts the map in: 64rem wide, 34rem tall. */
  main.boxed section {
    flex: none;
    inline-size: min(64rem, 100%);
    block-size: 34rem;
  }

  .dev {
    position: fixed;
    inset-block-end: 0.4rem;
    inset-inline-start: 0.6rem;
    z-index: 60;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: var(--text-level-7);
    color: var(--color-content-muted);
    opacity: 0.7;
  }
  .dev:hover,
  .dev:focus-within {
    opacity: 1;
  }
  .dev button,
  .dev a,
  .dev input {
    padding: 0.15rem 0.4rem;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-4);
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: none;
  }
  .dev button,
  .dev a {
    cursor: pointer;
  }
  .dev button:hover,
  .dev a:hover {
    color: var(--color-content-primary);
  }
  .dev output {
    color: var(--color-status-success-label);
  }
</style>
