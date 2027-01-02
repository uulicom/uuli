<script lang="ts">
  import { BUCKETS, type MemoryNode } from '@uuli/contract';
  import { afterNavigate, goto } from '$app/navigation';
  import { onMount, tick, type Component } from 'svelte';
  import { api, READ_FAILED, type ToldRow } from '#lib/api.ts';
  import BucketGlyph from '#lib/buckets/BucketGlyph.svelte';
  import WhatYouTold from '#lib/cares/WhatYouTold.svelte';
  import { tidy, type Bucket, type BucketsAnswer } from '#lib/buckets/types.ts';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import type { AroundLookup, MemoryGraph, Neighbourhood } from '#lib/memory-map/types.ts';
  import {
    concluded,
    count,
    know,
    list,
    nameOf,
    presentable,
    seenOn,
    shownGraph,
    toldUuli,
    type Part,
    type Thing
  } from '#lib/memory/known.ts';
  import NameChip from '#lib/memory/NameChip.svelte';
  import ThingDetail from '#lib/memory/ThingDetail.svelte';
  import StillOpen from '#lib/memory/StillOpen.svelte';
  import { stillOpen } from '#lib/memory/still-open.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { sourceLabel } from '#lib/reveal/sources.ts';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * Memory answers "what does Uuli know about my life, and is it right?" across the whole sheet: the
   * names on one side (the parts of your life, the twelve areas, every topic) and the map on the
   * other, always in view. There is one selection and both sides share it. Pointing at a name, or
   * reaching it with the keyboard, lights it and its neighbours on the map at once; pressing it
   * selects it on the map and opens how Uuli knows it under the map; pressing something on the
   * map selects its name in the lists. Escape clears it.
   *
   * The parts, areas and topics show only names (`lib/memory/known.ts`): never a topic still called
   * by its keywords or a plain word counted as a thing. What Uuli worked out and what it has seen
   * (people, events, sites, files, one entry a repeat) are listed too, so the page holds everything
   * the map does. The twelve interest areas are called areas here; buckets are the parts of your life.
   */
  let graph = $state.raw<MemoryGraph | null>(null);
  let buckets = $state.raw<Bucket[]>([]);
  let loaded = $state(false);
  /** The map could not be read: the map's place says so. */
  let failed = $state(false);
  /** What the user told Uuli in chats and in their own words, with Edit and Remove. */
  let toldRows = $state.raw<ToldRow[]>([]);
  let toldFailed = $state(false);

  async function loadTold() {
    const r = await api.learned().catch(() => null);
    toldRows = r?.rows ?? [];
    toldFailed = !r;
  }

  // Development only: `/memory?fixture=1` shows an invented person's memory, with the noise real
  // memory has, so the screen can be designed and screenshotted without anyone's real life. Also
  // `fixture=loose` (no buckets yet) and `fixture=empty`. A built app ignores it.
  const variant = import.meta.env.DEV ? new URLSearchParams(location.search).get('fixture') : null;
  let pretendAround = $state.raw<AroundLookup | undefined>();

  async function askEndpoint(id: string, depth: number): Promise<Neighbourhood> {
    const r = await fetch(`/api/graph?around=${encodeURIComponent(id)}&depth=${depth}`);
    if (!r.ok) throw new Error(`graph ${r.status}`);
    return (await r.json()) as Neighbourhood;
  }
  const around = $derived(pretendAround ?? askEndpoint);

  // The memory map is drawn by its own component, loaded beside the page's own code.
  const maps = import.meta.glob('../../../lib/memory-map/MemoryMap.svelte');
  let MapView = $state<Component<Record<string, unknown>> | null>(null);

  /** The whole map as the core has it now, or null when it could not be read. */
  const readGraph = () =>
    fetch('/api/graph?limit=500')
      .then((r) => (r.ok ? (r.json() as Promise<MemoryGraph>) : null))
      .catch(() => null);

  onMount(async () => {
    // Keep old Mirror links working.
    if (location.hash === '#mirror') return void goto('/mirror', { replaceState: true });
    if (variant !== null) {
      // Loaded only when asked for, so the invented memory never ships in the built app's page.
      const fixture = await import('#lib/memory/fixture.ts');
      pretendAround = fixture.fixtureAround;
      graph = fixture.fixtureGraph(variant);
      buckets = fixture.fixtureLife(variant).buckets.map(tidy);
    } else {
      const [g, b] = await Promise.all([
        readGraph(),
        fetch('/api/buckets')
          .then((r) => (r.ok ? (r.json() as Promise<BucketsAnswer>) : null))
          .catch(() => null),
        loadTold()
      ]);
      graph = g;
      failed = !g;
      buckets = (b?.buckets ?? []).map(tidy);
    }
    loaded = true;
    const load = maps['../../../lib/memory-map/MemoryMap.svelte'];
    if (load) MapView = ((await load()) as { default: Component<Record<string, unknown>> }).default;
  });

  const known = $derived(know(graph ?? { nodes: [], edges: [], kept: 0, perBucket: {} }, buckets));
  const mapGraph = $derived(graph ? shownGraph(graph) : null);
  /** What Uuli has seen, by where, and what it worked out: the map's items and conclusions. */
  const seen = $derived(seenOn(mapGraph));
  const thoughts = $derived(concluded(mapGraph));
  /** What the user told Uuli in place of what it had wrong: never among its own conclusions. */
  const told = $derived(toldUuli(mapGraph, new Set(toldRows.map((r) => r.claim))));
  const seenCount = $derived(seen.reduce((n, g) => n + g.things.length, 0));
  const nothing = $derived(
    loaded &&
      !failed &&
      !known.parts.length &&
      !known.loose.topics.length &&
      !known.loose.things.length &&
      !seenCount &&
      !thoughts.length &&
      !told.length &&
      !toldRows.length &&
      !(mapGraph?.nodes ?? []).some((n) => n.type === 'topic' || n.type === 'entity')
  );

  const lede = $derived.by(() => {
    if (!loaded || (failed && !known.parts.length)) return ' ';
    if (nothing)
      return `Nothing yet. What Uuli learns about you is kept here, on this ${w.computer}.`;
    const c = known.counts;
    const holds = [
      c.topics ? `${count(c.topics, 'topic')} in your activity` : '',
      c.things ? `${count(c.things, 'thing')} you work on or use` : '',
      c.people ? count(c.people, 'person', 'people') : '',
      seenCount ? `${count(seenCount, 'thing')} seen on this ${w.computer}` : '',
      thoughts.length ? `${count(thoughts.length, 'thing')} it worked out about you` : '',
      toldRows.length ? `${count(toldRows.length, 'thing')} you told it` : ''
    ].filter(Boolean);
    return c.parts
      ? `Uuli knows ${count(c.parts, 'part')} of your life: ${list(holds)}.`
      : `Uuli knows ${list(holds)}.`;
  });

  // ---- Finding a name ----

  let query = $state('');
  const q = $derived(query.trim().toLowerCase());
  const hit = (name: string) => !q || name.toLowerCase().includes(q);
  const match = (p: Part): Part => ({
    ...p,
    topics: p.topics.filter((t) => hit(t.name)),
    things: p.things.filter((t) => hit(t.name)),
    people: p.people.filter((x) => hit(x.name) || hit(x.role ?? '')),
    inside: p.inside.map(match).filter(some)
  });
  const some = (p: Part) =>
    hit(p.name) || p.topics.length + p.things.length + p.people.length + p.inside.length > 0;
  // A part whose own name matches shows whole.
  const parts = $derived(
    q ? known.parts.map((p) => (hit(p.name) ? p : match(p))).filter(some) : known.parts
  );
  const looseTopics = $derived(known.loose.topics.filter((t) => hit(t.name)));
  const looseThings = $derived(known.loose.things.filter((t) => hit(t.name)));
  const seenShown = $derived(
    seen
      .map((g) => ({ ...g, things: g.things.filter((t) => hit(t.name)) }))
      .filter((g) => g.things.length)
  );
  const thoughtsShown = $derived(thoughts.filter((t) => hit(t.name)));
  /** What rests only on open asks and promises shows under Still open, never as settled. */
  const thoughtsSplit = $derived(stillOpen(thoughtsShown));
  const toldShown = $derived(told.filter((t) => hit(t.name)));
  // A row a rule holds has no words to find, so a search leaves it out.
  const toldRowsShown = $derived(toldRows.filter((r) => !q || (!r.held && hit(r.words))));

  // ---- The areas and the topics, read from the same graph the map draws ----

  const byId = $derived(new Map((mapGraph?.nodes ?? []).map((n) => [n.id, n])));
  const named = $derived.by(() => {
    const seen = new Set<string>();
    const out: MemoryNode[] = [];
    const all = (mapGraph?.nodes ?? [])
      .filter((n) => (n.type === 'topic' || n.type === 'entity') && !n.corrected)
      .sort((a, b) => b.weight - a.weight);
    for (const n of all) {
      const k = `${n.type}:${n.label.trim().toLowerCase()}`;
      if (!seen.has(k)) out.push(n);
      seen.add(k);
    }
    return out;
  });
  const asThing = (n: MemoryNode): Thing => ({
    id: n.id,
    name: n.label,
    kind: n.type === 'topic' ? 'topic' : 'thing',
    weight: n.weight
  });
  /** One interest area: its node on the map, and the names Uuli knows in it. */
  interface Area {
    slug: string;
    id?: string;
    name: string;
    about: string;
    names: Thing[];
  }
  const everyArea = $derived(
    BUCKETS.map((b): Area => {
      const node = mapGraph?.nodes.find((n) => n.type === 'bucket' && n.bucket === b.slug);
      return {
        slug: b.slug,
        id: node?.id,
        name: node?.label || b.name,
        about: b.about,
        names: named.filter((n) => n.bucket === b.slug).map(asThing)
      };
    })
  );
  const areas = $derived(
    everyArea
      .filter((a) => a.names.length)
      .map((a) => (hit(a.name) ? a : { ...a, names: a.names.filter((t) => hit(t.name)) }))
      .filter((a) => a.names.length)
  );
  const quietAreas = $derived(q ? [] : everyArea.filter((a) => !a.names.length));
  const topics = $derived(
    named
      .filter((n) => n.type === 'topic')
      .map(asThing)
      .filter((t) => hit(t.name))
  );
  const found = $derived(
    parts.length +
      looseTopics.length +
      looseThings.length +
      areas.length +
      topics.length +
      seenShown.length +
      thoughtsShown.length +
      toldShown.length +
      toldRowsShown.length >
      0
  );

  /**
   * Nothing by that name: what is closest in meaning, from the same memory (`/api/search`, on this
   * computer, hidden items left out), so "surgery" still finds the clinic's site.
   */
  let near = $state.raw<Thing[]>([]);
  $effect(() => {
    const words = q;
    near = [];
    if (variant !== null || found || words.length < 3) return;
    let stale = false;
    const wait = setTimeout(async () => {
      const r = await fetch(`/api/search?q=${encodeURIComponent(words)}&limit=8`).catch(() => null);
      const hits = r?.ok ? ((await r.json()) as { hits: MemoryNode[] }).hits : [];
      if (stale) return;
      near = hits
        .filter((h) => h.type !== 'bucket' && presentable({ ...h, hidden: false }))
        .slice(0, 6)
        .map((h) => ({ id: h.id, ...nameOf(h), kind: 'thing', weight: h.weight ?? 0 }));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(wait);
    };
  });

  // ---- One selection, shared by the lists and the map ----

  /** The selected node, by id: the map centres on it and its detail opens. */
  let sel = $state<string | null>(null);
  /** A name the selection was given with, for a thing the whole-map answer did not carry. */
  let selName = $state('');
  /** The name the pointer or the keyboard is on in the lists: the map lights it. */
  let hot = $state<string | null>(null);
  /** The node the pointer is on in the map: its names in the lists light. */
  let mapHot = $state<string | null>(null);
  let lists = $state<HTMLElement | undefined>();
  let detailBox = $state<HTMLElement | undefined>();

  const peek = (id: string | null) => (hot = id);

  const selNode = $derived(sel ? byId.get(sel) : undefined);
  const selThing = $derived.by((): (Thing & { id: string }) | null => {
    if (!sel) return null;
    const type = selNode?.type ?? (sel.startsWith('t:') ? 'topic' : 'entity');
    return {
      id: sel,
      name: selNode?.label ?? selName,
      kind: type === 'topic' ? 'topic' : 'thing',
      weight: selNode?.weight ?? 0
    };
  });
  const says = $derived(
    selNode?.type === 'bucket'
      ? 'An area of what you do'
      : selNode?.corrected
        ? 'You corrected this'
        : selNode?.type === 'observation'
          ? selNode.earlierSummary
            ? 'From your list'
            : 'Uuli guessed this'
          : selNode?.type === 'item'
            ? selNode.source
              ? `Seen in ${sourceLabel(selNode.source, platform.words)}`
              : `Something on this ${w.computer}`
            : undefined
  );

  /** Select a name from the lists or the detail. Pressing the selected one lets it go. */
  async function pick(id: string, name = '') {
    if (sel === id) return void (sel = null);
    selName = name;
    sel = id;
    await tick();
    // On a narrow window the detail sits under the map, above the names: bring it into view.
    // On a wide one it is beside them already, and only the names scroll.
    if (lists && getComputedStyle(lists).overflowY !== 'auto')
      detailBox?.scrollIntoView({ behavior: ms(1) ? 'smooth' : 'auto', block: 'start' });
  }

  /** A thing Command K opened (`/memory#thing=<id>&name=<label>`): selected once the map is read. */
  let wanted = $state<{ id: string; name: string } | null>(null);
  afterNavigate(() => {
    const h = new URLSearchParams(location.hash.slice(1));
    const id = h.get('thing');
    if (id) wanted = { id, name: h.get('name') ?? '' };
  });
  $effect(() => {
    const w = wanted;
    if (!w || !loaded) return;
    wanted = null;
    sel = null;
    void pick(w.id, w.name);
  });

  /** The map selected something, or let go of it: show its name in the lists. */
  async function fromMap(id: string | null) {
    selName = '';
    sel = id;
    if (!id) return;
    await tick();
    lists
      ?.querySelector(`[data-node="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ behavior: ms(1) ? 'smooth' : 'auto', block: 'center' });
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (e.target instanceof HTMLInputElement) {
      if (e.target.type === 'search') query = '';
      return;
    }
    if (sel) {
      sel = null;
      e.preventDefault();
    }
  }

  let all = $state<Record<string, boolean>>({});

  // The invented memory starts no real chat.
  const chat = (text: string) =>
    variant !== null ? toast('In the app, this starts a chat with Uuli.') : void startChat(text);
  const ask = (name: string) => chat(`What do you know about ${name}?`);
  /**
   * "Not right?" on a thing with no claim of Uuli's to correct, such as a name: it goes to a chat.
   * A thing that carries a claim is corrected on the card itself, by id (`NotRight.svelte`).
   */
  function wrong(name: string, words: string) {
    chat(`Something in your memory of me is off. About "${name}": ${words}`);
  }
  const toBuckets = () => goto(variant !== null ? '/buckets?fixture=1' : '/buckets');
</script>

<svelte:window {onkeydown} />

{#snippet chips(key: string, things: Thing[], cap: number)}
  {const shown = $derived(all[key] || q ? things : things.slice(0, cap))}
  <div class="flex flex-wrap items-center gap-1.5">
    {#each shown as t (t.id ?? t.name)}
      {#if t.id}
        <NameChip
          id={t.id}
          name={t.name}
          times={t.times}
          where={t.where}
          selected={sel === t.id}
          lit={mapHot === t.id}
          onpick={() => pick(t.id as string, t.name)}
          onpeek={peek}
        />
      {:else}
        <span
          class="border-border-subtle text-content-muted text-small inline-flex h-7 items-center rounded-full border border-dashed px-3 font-medium"
          title="Uuli has not placed {t.name} on the map yet"
        >
          {t.name}
        </span>
      {/if}
    {/each}
    {#if shown.length < things.length}
      <Button variant="quiet" size="sm" onclick={() => (all[key] = true)}>
        All {things.length}
      </Button>
    {/if}
  </div>
{/snippet}

{#snippet names(key: string, label: string, things: Thing[])}
  {#if things.length}
    <div class="flex flex-col gap-1.5">
      <p class="text-content-muted text-caption">{label}</p>
      {@render chips(key, things, 6)}
    </div>
  {/if}
{/snippet}

{#snippet body(p: Part, inner: boolean)}
  <div class="flex items-start gap-3">
    <BucketGlyph kind={p.kind} size={inner ? 28 : 36} />
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
        <h3 class="{inner ? 'text-body' : 'text-heading'} font-semibold">{p.name}</h3>
        {#if p.suggested}
          <button
            type="button"
            class="text-content-muted hover:text-content-primary text-caption pressable rounded-6"
            onclick={toBuckets}
            title="Keep it or change it in Your buckets"
          >
            Uuli's guess. Check it
          </button>
        {/if}
      </div>
      {#if p.about}<p class="text-content-secondary text-small mt-0.5">{p.about}</p>{/if}
    </div>
  </div>
  {#if p.topics.length + p.things.length + p.people.length}
    {@render names(`${p.id}:topics`, 'Topics', p.topics)}
    {@render names(`${p.id}:things`, 'Projects', p.things)}
    {#if p.people.length}
      <div class="flex flex-col gap-1.5">
        <p class="text-content-muted text-caption">People</p>
        <ul class="flex flex-wrap gap-x-3.5 gap-y-1.5">
          {#each p.people as x (x.name)}
            <li class="flex items-center gap-1.5">
              <Avatar name={x.name} size={22} />
              <span class="text-content-primary text-small font-medium">{x.name}</span>
              {#if x.role}<span class="text-content-muted text-small">{x.role}</span>{/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  {:else if !p.inside.length}
    <p class="text-content-muted text-small">
      Uuli knows this part of your life is there, and nothing in it by name yet.
    </p>
  {/if}
{/snippet}

{#snippet rows(things: Thing[])}
  <ul class="card flex flex-col p-1.5">
    {#each things as t (t.id)}
      <li>
        <button
          type="button"
          data-node={t.id}
          aria-pressed={sel === t.id}
          class="pressable rounded-8 text-body w-full px-2.5 py-2 text-start {sel === t.id
            ? 'bg-accent-surface text-content-primary'
            : mapHot === t.id
              ? 'bg-surface-card-hover text-content-primary'
              : 'text-content-secondary hover:bg-surface-card-hover hover:text-content-primary'}"
          onclick={() => pick(t.id as string, t.name)}
          onpointerenter={() => peek(t.id as string)}
          onpointerleave={() => peek(null)}
          onfocus={() => peek(t.id as string)}
          onblur={() => peek(null)}
        >
          {t.name}
        </button>
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet heading(title: string, n: number, about: string)}
  <div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
    <h2 class="text-heading font-semibold">
      {title}
      <span class="text-content-muted ms-1 font-sans font-normal">{n}</span>
    </h2>
    <p class="text-content-muted text-small">{about}</p>
  </div>
{/snippet}

<main class="@container h-full">
  <div
    class="settle-in flex h-full flex-col overflow-y-auto px-6 pt-11 md:px-9 @5xl:overflow-hidden"
  >
    <header class="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 pb-6">
      <div class="min-w-0 flex-1 basis-80">
        <h1 class="text-title font-bold">Memory</h1>
        <p class="text-content-secondary text-body mt-1">{lede}</p>
      </div>
      {#if loaded && !nothing}
        <label class="field flex h-8.5 w-64 shrink-0 items-center gap-2 px-2.5">
          <Icon name="search" size={15} class="text-content-muted" />
          <input
            class="text-body placeholder:text-content-muted min-w-0 flex-1 bg-transparent outline-none"
            type="search"
            bind:value={query}
            placeholder="Find a name"
            aria-label="Find something Uuli knows by name"
          />
        </label>
      {/if}
    </header>

    {#if nothing}
      <Empty icon="memory" title="Uuli has not learned anything yet">
        After Uuli has looked at this {w.computer}, the parts of your life show here beside the map
        of what Uuli knows.
      </Empty>
    {:else if loaded}
      <div
        class="grid shrink-0 gap-x-6 @5xl:min-h-0 @5xl:flex-1 @5xl:shrink @5xl:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] @5xl:grid-rows-[minmax(0,1fr)_auto]"
      >
        <!-- The map: always in view. On a narrow window it stays at the top while the names scroll. -->
        <section
          class="border-border-subtle bg-surface-sunken sticky top-0 z-10 mb-3 flex flex-col overflow-hidden rounded-16 border @5xl:static @5xl:col-start-2 @5xl:row-start-1 @5xl:min-h-0 @5xl:mb-0"
          aria-label="The map"
        >
          <div
            class="h-[44vh] min-h-[17rem] overflow-hidden @5xl:h-auto @5xl:min-h-0 @5xl:flex-1"
            role="group"
            aria-label="The map of what Uuli knows"
          >
            {#if MapView && mapGraph}
              <MapView
                graph={mapGraph}
                focus={sel}
                peek={hot}
                panel={false}
                list={false}
                around={pretendAround}
                onfocus={fromMap}
                onhover={(id: string | null) => (mapHot = id)}
              />
            {:else if failed}
              <p class="text-content-secondary text-body p-4">{READ_FAILED}</p>
            {/if}
          </div>
          {#if !selThing && !failed}
            <p
              class="text-content-secondary border-border-subtle bg-surface-card text-small border-t px-3 py-2"
            >
              Point at a name to see its connections. Select it to see how Uuli knows it.
            </p>
          {/if}
        </section>

        {#if selThing}
          <div
            bind:this={detailBox}
            class="mb-4 max-h-[26rem] scroll-mt-[calc(44vh+3.5rem)] overflow-y-auto @5xl:col-start-2 @5xl:row-start-2 @5xl:mt-3 @5xl:mb-6 @5xl:max-h-[min(42vh,calc(100vh-26rem))]"
          >
            {#key selThing.id}
              <ThingDetail
                thing={selThing}
                {toldRows}
                {says}
                {around}
                onpick={(id) => pick(id)}
                onpeek={peek}
                onask={ask}
                onwrong={wrong}
                onsaved={async () => (graph = (await readGraph()) ?? graph)}
                onclose={() => (sel = null)}
              />
            {/key}
          </div>
        {/if}

        <!-- The names: the parts of your life, the areas, every topic. -->
        <div
          bind:this={lists}
          class="-mx-1 flex flex-col gap-8 px-1 pb-12 [&_[data-node]]:scroll-mt-[calc(44vh+4rem)] @5xl:col-start-1 @5xl:row-span-2 @5xl:row-start-1 @5xl:overflow-y-auto @5xl:pe-3"
        >
          {#if !found && q}
            <Empty icon="search" title="Nothing by that name">
              Uuli shows topics, projects, people and what it has seen here. Try fewer letters.
            </Empty>
            {#if near.length}
              <section class="flex flex-col gap-2" aria-label="Closest in meaning">
                <p class="text-content-muted text-caption">Closest in meaning</p>
                {@render chips('near', near, 6)}
              </section>
            {/if}
          {/if}

          {#if parts.length || looseTopics.length + looseThings.length}
            <section class="flex flex-col gap-3" aria-label="The parts of your life">
              <div class="flex flex-wrap items-end gap-x-4 gap-y-1">
                <div class="min-w-0 flex-1">
                  {@render heading(
                    'The parts of your life',
                    parts.length,
                    'Your buckets, and what Uuli knows in each.'
                  )}
                </div>
                <Button variant="quiet" size="sm" onclick={toBuckets}>
                  Change in Your buckets
                  <Icon name="arrow-right" size={14} />
                </Button>
              </div>
              <div class="columns-[17rem] gap-3">
                {#each parts as p, i (p.id)}
                  <article
                    class="card in-turn mb-3 flex break-inside-avoid flex-col gap-3 px-4 py-3.5"
                    style:--i={Math.min(i, 9)}
                  >
                    {@render body(p, false)}
                    {#each p.inside as c (c.id)}
                      <div class="border-border-subtle flex flex-col gap-3 border-t pt-3">
                        {@render body(c, true)}
                      </div>
                    {/each}
                  </article>
                {/each}
                {#if looseTopics.length + looseThings.length}
                  <article
                    class="border-border-control rounded-14 mb-3 flex break-inside-avoid flex-col gap-3 border border-dashed px-4 py-3.5"
                  >
                    <div>
                      <h3 class="text-body font-semibold">
                        {known.parts.length ? 'Not in a part yet' : 'What Uuli has noticed'}
                      </h3>
                      <p class="text-content-secondary text-small mt-0.5">
                        Names that keep coming up on this {w.computer}.
                      </p>
                    </div>
                    {@render names('loose:topics', 'Topics', looseTopics)}
                    {@render names('loose:things', 'You use', looseThings)}
                  </article>
                {/if}
              </div>
            </section>
          {/if}

          {#if thoughtsSplit.settled.length}
            <section class="flex flex-col gap-3" aria-label="What Uuli worked out">
              {@render heading(
                'What Uuli worked out',
                thoughtsSplit.settled.length,
                'About you, from what it has seen. Select one to see why, or say it is not right.'
              )}
              {@render rows(thoughtsSplit.settled)}
            </section>
          {/if}
          <StillOpen things={thoughtsSplit.open} {heading} {rows} />

          {#if toldShown.length || toldRowsShown.length || (toldFailed && !q)}
            <section class="flex flex-col gap-3" aria-label="What you told Uuli">
              {@render heading(
                'What you told Uuli',
                toldShown.length + toldRowsShown.length,
                'What you told it in chats, and where it had something wrong. Uuli uses these in every chat.'
              )}
              {#if toldShown.length}
                {@render rows(toldShown)}
              {/if}
              <WhatYouTold rows={toldRowsShown} failed={toldFailed} onchange={loadTold} />
            </section>
          {/if}

          {#if seenShown.length}
            <section class="flex flex-col gap-3" aria-label="Seen on this {w.computer}">
              {@render heading(
                `Seen on this ${w.computer}`,
                seenShown.reduce((n, g) => n + g.things.length, 0),
                'People, events, sites and files, by where Uuli saw them.'
              )}
              <div class="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3">
                {#each seenShown as g (g.source ?? 'elsewhere')}
                  <article class="card flex flex-col gap-2.5 px-4 py-3.5">
                    <h3 class="text-body font-semibold">
                      {g.source
                        ? sourceLabel(g.source, platform.words)
                        : `Elsewhere on this ${w.computer}`}
                      <span class="text-content-muted text-small ms-1 font-normal">
                        {g.things.length}
                      </span>
                    </h3>
                    {@render chips(`seen:${g.source ?? 'elsewhere'}`, g.things, 8)}
                  </article>
                {/each}
              </div>
            </section>
          {/if}

          {#if areas.length}
            <section class="flex flex-col gap-3" aria-label="Areas">
              {@render heading(
                'Areas',
                areas.length,
                'What you do, by kind. Each is a region of the map.'
              )}
              <div class="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
                {#each areas as a (a.slug)}
                  <article
                    class="card flex flex-col gap-2.5 px-4 py-3.5 {a.id && sel === a.id
                      ? 'border-accent-line'
                      : a.id && mapHot === a.id
                        ? 'border-border-strong'
                        : ''}"
                  >
                    <div>
                      {#if a.id}
                        <button
                          type="button"
                          data-node={a.id}
                          aria-pressed={sel === a.id}
                          class="pressable rounded-6 hover:text-accent-label flex w-full items-baseline gap-2 text-start"
                          title="Select the {a.name} area on the map"
                          onclick={() => pick(a.id as string, a.name)}
                          onpointerenter={() => peek(a.id as string)}
                          onpointerleave={() => peek(null)}
                          onfocus={() => peek(a.id as string)}
                          onblur={() => peek(null)}
                        >
                          <h3 class="text-body font-semibold">{a.name}</h3>
                          <span class="text-content-muted text-small">{a.names.length}</span>
                        </button>
                      {:else}
                        <h3 class="text-body font-semibold">{a.name}</h3>
                      {/if}
                      <p class="text-content-muted text-caption mt-0.5">{a.about}</p>
                    </div>
                    {@render chips(`area:${a.slug}`, a.names, 6)}
                  </article>
                {/each}
              </div>
              {#if quietAreas.length}
                <p class="text-content-muted text-small">
                  Nothing by name yet in {list(quietAreas.map((a) => a.name))}.
                </p>
              {/if}
            </section>
          {/if}

          {#if topics.length}
            <section class="flex flex-col gap-3" aria-label="Topics">
              {@render heading(
                'Topics',
                topics.length,
                'Topics seen in your activity, most frequent first.'
              )}
              <div class="card px-4 py-3.5">
                {@render chips('topics', topics, 24)}
              </div>
            </section>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</main>
