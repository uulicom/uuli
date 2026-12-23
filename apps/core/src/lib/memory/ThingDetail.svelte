<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import type { ToldRow } from '#lib/api.ts';
  import NotRight from '#lib/truth/NotRight.svelte';
  import type { SourceKind } from '@uuli/contract';
  import type { AroundLookup, DetailNode } from '#lib/memory-map/types.ts';
  import SourceGlyph from '#lib/reveal/SourceGlyph.svelte';
  import { sourceLabel } from '#lib/reveal/sources.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import KeepOrForget from './KeepOrForget.svelte';
  import ThatsRight from './ThatsRight.svelte';
  import PersonRelation from './PersonRelation.svelte';
  import NameChip from './NameChip.svelte';
  import { count, list, monthBars, presentable, timesLine, whenLine, type Thing } from './known.ts';

  /**
   * How Uuli knows one thing, shown beside the map for whatever is selected: what it is in a
   * sentence, when it comes up, the receipts (where on this Mac Uuli saw it), what Uuli concluded
   * from it and what it goes with. From here the person asks about it or says what is off. The
   * map already shows it, so there is no button for that.
   */
  let {
    thing,
    says = undefined,
    around,
    toldRows = [],
    onpick,
    onpeek = undefined,
    onask,
    onwrong,
    onsaved = undefined,
    onclose
  }: {
    thing: Thing & { id: string };
    /** What kind of thing it is, in a few words, when it is not a topic or a name. */
    says?: string;
    around: AroundLookup;
    toldRows?: ToldRow[];
    /** Opens another thing this one goes with. */
    onpick: (id: string) => void;
    /** A name here under the pointer or the keyboard: the map lights it. */
    onpeek?: (id: string | null) => void;
    onask: (name: string) => void;
    /** What the person says is off about it, in their words. */
    onwrong: (name: string, words: string) => void;
    /** "Not right?" saved or was undone: the page reads Memory again. */
    onsaved?: () => void;
    onclose: () => void;
  } = $props();

  let node = $state.raw<DetailNode | null>(null);
  let relatedIds = $state<string[]>([]);
  const relatedNotes = $derived(
    toldRows.filter((r) => !r.held && r.by === 'you' && relatedIds.includes(r.claim))
  );
  let near = $state.raw<DetailNode[]>([]);
  let phase = $state<'loading' | 'ready' | 'failed'>('loading');

  $effect(() => {
    const id = thing.id;
    phase = 'loading';
    node = null;
    near = [];
    relatedIds = [];
    let stale = false;
    around(id, 1)
      .then((g) => {
        if (stale) return;
        relatedIds = g.relatedNotes ?? [];
        node = g.nodes.find((n) => n.id === id) ?? null;
        const ids = new Set(
          g.edges.flatMap((e) => (e.from === id ? [e.to] : e.to === id ? [e.from] : []))
        );
        near = g.nodes
          .filter((n) => ids.has(n.id) && presentable(n))
          .sort((a, b) => b.weight - a.weight);
        phase = 'ready';
      })
      .catch(() => {
        if (!stale) phase = 'failed';
      });
    return () => (stale = true);
  });

  const facts = $derived(node?.facts ?? {});
  const receipts = $derived(near.filter((n) => n.type === 'item'));
  const sources = $derived([
    ...new Set(receipts.flatMap((n) => (n.source ? [n.source] : [])))
  ] as SourceKind[]);
  // A claim the user corrected is no longer one of Uuli's conclusions.
  const concluded = $derived(
    near.filter((n) => n.type === 'observation' && !n.corrected).slice(0, 2)
  );
  const goesWith = $derived(
    near.filter((n) => n.type === 'topic' || n.type === 'entity').slice(0, 6)
  );
  const bars = $derived(monthBars(facts.months));
  const most = $derived(Math.max(1, ...bars.map((b) => b.n)));
  const when = $derived(whenLine(facts.first, facts.months));
  const repeats = $derived(timesLine(node?.times, node?.first, node?.last));
  const aliases = $derived(
    typeof facts.aliases === 'string'
      ? facts.aliases
          .split(',')
          .map((a) => a.trim())
          .filter((a) => a && a.toLowerCase() !== thing.name.toLowerCase())
      : []
  );
  const what = $derived(
    says
      ? says
      : thing.kind === 'topic'
        ? 'A topic seen in your activity'
        : facts.kind === 'project'
          ? 'Something you work on'
          : facts.kind === 'tool'
            ? 'Something you use'
            : 'A name that keeps coming up'
  );
</script>

<div
  class="card @container flex flex-col gap-3.5 px-4 py-3.5"
  role="region"
  aria-label="How Uuli knows {thing.name}"
>
  <div class="flex items-start gap-3">
    <div class="min-w-0 flex-1">
      <p class="text-content-muted text-caption">
        {what}
      </p>
      <h4
        class="{thing.name.length > 48
          ? 'text-body'
          : 'text-heading'} copyable mt-0.5 font-semibold"
      >
        {thing.name}
      </h4>
    </div>
    <button
      type="button"
      class="text-content-muted hover:text-content-primary hover:bg-surface-inset pressable rounded-8 -me-1.5 -mt-1 grid size-7 shrink-0 place-items-center"
      onclick={onclose}
      aria-label="Close {thing.name}"
      title="Close"
    >
      <Icon name="x" size={14} />
    </button>
  </div>

  {#if phase === 'loading'}
    <p class="text-content-muted text-small flex items-center gap-1.5" aria-live="polite">
      <span class="think-dot"></span><span class="think-dot"></span><span class="think-dot"></span>
      <span class="sr-only">Looking it up</span>
    </p>
  {:else if phase === 'failed'}
    <p class="text-content-muted text-small">Uuli could not open this just now. Try again.</p>
  {:else}
    <div class="grid gap-x-8 gap-y-4 @xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <div class="flex min-w-0 flex-col gap-3">
        {#if node?.type === 'entity' && facts.kind === 'person'}
          <PersonRelation id={thing.id} {onsaved} />
        {/if}
        {#if relatedNotes.length}
          <div class="flex flex-col gap-1">
            <p class="text-small font-medium">Related notes from you</p>
            {#each relatedNotes as note (note.claim)}
              <p class="copyable">{note.words}</p>
            {/each}
          </div>
        {/if}
        {#if node?.earlierSummary}
          <details class="text-small text-content-secondary">
            <summary>Earlier summary</summary>
            <p class="copyable">
              {node.text?.startsWith(node.earlierSummary)
                ? node.text
                : [node.earlierSummary, node.text].filter(Boolean).join(' ')}
            </p>
          </details>
        {:else if node?.text}
          <p class="text-body text-content-primary copyable">{node.text}</p>
        {/if}
        {#if repeats}
          <p class="text-content-secondary text-small">{repeats}</p>
        {/if}
        {#if aliases.length}
          <p class="text-content-muted text-small">Also seen as {list(aliases)}.</p>
        {/if}
        {#if when}
          <div>
            <p class="text-content-secondary text-small">{when}</p>
            {#if bars.length > 2}
              <div
                class="mt-2 flex h-8 items-end gap-1"
                role="img"
                aria-label="By month: {bars.map((b) => `${b.label} ${b.n}`).join(', ')}"
              >
                {#each bars as b (b.ym)}
                  <span
                    class="rounded-4 w-2.5 {b.n === most
                      ? 'bg-content-secondary'
                      : 'bg-border-strong'}"
                    style:block-size="{b.n ? Math.max(12, Math.round((b.n / most) * 100)) : 6}%"
                    style:opacity={b.n ? 1 : 0.5}
                    title="{b.label}: {b.n}"
                  ></span>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
        {#each concluded as o (o.id)}
          <p class="text-content-secondary text-small flex gap-2">
            <Icon name="sparkle" size={14} class="text-content-muted mt-0.5 shrink-0" />
            <span class="copyable">{o.label}</span>
          </p>
        {/each}
      </div>

      <div class="min-w-0">
        <p class="text-content-secondary text-small font-medium">How Uuli knows</p>
        {#if receipts.length}
          <p class="text-content-muted text-caption mt-0.5">
            {count(receipts.length, 'place')} on this {platform.words.computer}, from
            {list(sources.map((s) => sourceLabel(s, platform.words)))}.
          </p>
          <ul class="mt-2 flex flex-col gap-1.5">
            {#each receipts.slice(0, 5) as r (r.id)}
              <li class="flex items-center gap-2.5">
                <span class="text-content-muted shrink-0">
                  {#if r.source}<SourceGlyph source={r.source} size={15} />{/if}
                </span>
                {#if typeof r.facts?.url === 'string' && /^https?:\/\//.test(r.facts.url)}
                  <!-- A page opens in the browser only on the person's click. -->
                  <a
                    href={r.facts.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={r.facts.url}
                    class="text-content-primary text-small min-w-0 flex-1 truncate underline-offset-2 hover:underline"
                  >
                    {r.label}
                  </a>
                {:else}
                  <span class="text-content-primary text-small copyable min-w-0 flex-1 truncate">
                    {r.label}
                  </span>
                {/if}
                {#if r.source}
                  <span class="text-content-muted text-caption shrink-0">
                    {sourceLabel(r.source, platform.words)}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
          {#if receipts.length > 5}
            <p class="text-content-muted text-caption mt-1.5">
              And {receipts.length - 5} more, on the map.
            </p>
          {/if}
        {:else if node?.corrected}
          <p class="text-content-muted text-caption mt-0.5">
            You corrected this. These are your words.
          </p>
        {:else}
          <p class="text-content-muted text-caption mt-0.5">
            Uuli worked this out from several things together. The map shows them.
          </p>
        {/if}
      </div>
    </div>

    {#if goesWith.length}
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-content-muted text-small me-1">Goes with</span>
        {#each goesWith as g (g.id)}
          <NameChip id={g.id} name={g.label} onpick={() => onpick(g.id)} {onpeek} />
        {/each}
      </div>
    {/if}
  {/if}

  <div class="flex flex-wrap items-center gap-1.5">
    <Button variant="secondary" size="sm" onclick={() => onask(thing.name)}>
      <Icon name="chat" size={14} />
      Ask about this
    </Button>
  </div>
  <!-- Bound to what Uuli holds about it by id; a name with nothing of Uuli's goes to a chat. -->
  {#key thing.id}
    <!-- Keep private or Forget, by id: the core works out what this thing is. -->
    <KeepOrForget target={{ node: thing.id }} onchanged={onsaved} />
    {#if node?.type === 'observation' && !node.corrected && !node.earlierSummary}
      <!-- A guess stays a guess until the user says it is right: Yes binds to its claim by id. -->
      <ThatsRight node={thing.id} {onsaved} />
    {/if}
    <NotRight
      query={{ node: thing.id }}
      about={thing.name}
      fallback={(words) => onwrong(thing.name, words)}
      {onsaved}
      onundone={onsaved}
    />
  {/key}
</div>
