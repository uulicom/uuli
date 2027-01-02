<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { flip } from 'svelte/animate';
  import BucketCard, { type Open } from '#lib/buckets/BucketCard.svelte';
  import BucketGlyph from '#lib/buckets/BucketGlyph.svelte';
  import { carry, dropsOn, type Carry } from '#lib/buckets/drag.svelte.ts';
  import NewBucket from '#lib/buckets/NewBucket.svelte';
  import {
    NO_OPTIONS,
    same,
    tidy,
    type Bucket,
    type BucketsAnswer,
    type Field,
    type Member,
    type Options,
    type Source,
    type Where
  } from '#lib/buckets/types.ts';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Count from '#lib/ui/Count.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { FLIP, receive, send, settle } from '#lib/ui/motion.ts';
  import Section from '#lib/ui/Section.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * Your buckets (2026-12-04, docs/decisions/2026-12-04_uuli-finds-the-parts-of-your-life.md):
   * the parts of your life Uuli found on your Mac, from facts it records (who owns your code, your
   * Slack workspaces, your browser profiles and calendars, your own addresses, your family), named
   * by your AI, and the ones you make yourself. They are laid out across the window as a grid of
   * cards, a bucket inside another drawn in its card. Each is yours to change in place: its name,
   * its kind, the line about it, what it holds (take anything out, add anything Uuli knows) and
   * what it uses (the calendar, the account, the address, the money). The grid's last place makes
   * a new one. Keep the right ones, put one inside another, join two, split one out, mark one not
   * a bucket, or delete one you made. Every move but a delete can be undone, and your choices
   * hold through every new suggestion.
   */
  let buckets = $state<Bucket[]>([]);
  let where = $state<Where | null>(null);
  let by = $state<'ai' | 'uuli' | null>(null);
  let naming = $state(false);
  let loaded = $state(false);

  $effect(() => settle());

  // Development only: `/buckets?fixture=1` shows an invented person's buckets, held in memory, so
  // the screen can be designed and screenshotted without anyone's real life. Also `fixture=new`
  // (nothing kept yet), `fixture=friends` (one they made), `fixture=naming` and `fixture=empty`.
  // A built app ignores it.
  const variant = import.meta.env.DEV ? new URLSearchParams(location.search).get('fixture') : null;
  let pretend: ReturnType<typeof import('#lib/buckets/fixture.ts').fixtureBuckets> | undefined;

  /** Suggest again was pressed: say so once the names are in. */
  let asked = false;

  async function load() {
    let j: BucketsAnswer;
    if (variant !== null) {
      // Loaded only when asked for, so the invented buckets never ship in the built app's page.
      pretend ??= (await import('#lib/buckets/fixture.ts')).fixtureBuckets(variant);
      j = pretend.get();
      if (asked) j.naming = false;
    } else {
      const r = await fetch('/api/buckets').catch(() => null);
      if (!r?.ok) return;
      j = (await r.json()) as BucketsAnswer;
    }
    buckets = j.buckets.map(tidy);
    ({ where, by, naming } = j);
    loaded = true;
    if (asked && !naming) {
      asked = false;
      toast(by === 'ai' ? 'Your AI named them again.' : 'Uuli suggested them again.');
    }
  }
  $effect(() => void load());
  // While your AI names them, look again every few seconds.
  $effect(() => {
    if (!naming) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  });

  /** One change, sent. The answer carries the buckets as they are now, or null when it failed. */
  async function sent(body: Record<string, unknown>): Promise<{ id?: string } | null> {
    let j: { buckets: Bucket[]; id?: string };
    if (pretend) {
      if (body.action === 'suggest') return {};
      j = pretend.post(body);
    } else {
      const r = await fetch('/api/buckets', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      }).catch(() => null);
      if (!r?.ok) {
        toast('That did not save. Try again.');
        return null;
      }
      j = (await r.json()) as { buckets: Bucket[]; id?: string };
    }
    buckets = j.buckets.map(tidy);
    return j;
  }
  const post = async (body: Record<string, unknown>) => (await sent(body)) !== null;

  /** What can be put in a bucket, by name. */
  async function options(q: string): Promise<Options> {
    if (pretend) return pretend.options(q);
    const r = await fetch(`/api/buckets/options?q=${encodeURIComponent(q)}`).catch(() => null);
    return r?.ok ? { ...NO_OPTIONS, ...((await r.json()) as Partial<Options>) } : NO_OPTIONS;
  }

  async function suggestAgain() {
    naming = true;
    asked = true;
    if (!(await post({ action: 'suggest' }))) {
      asked = false;
      naming = false;
      return;
    }
    await load();
  }

  /** One thing is open at a time: a name, a kind, a use, the picker or Move, on one bucket. */
  let open = $state<{ id: string; what: Open } | null>(null);
  /** The bucket just made: it arrives with a ring. */
  let fresh = $state('');
  let making = $state(false);

  /** A bucket of their own: made kept, with its picker open, ready to fill. */
  async function create(name: string, kind: string, about: string) {
    const j = await sent({ action: 'create', name, kind, about });
    if (!j) return false;
    if (j.id) {
      fresh = j.id;
      open = { id: j.id, what: 'add' };
    }
    toast(`${name} is a bucket now. Put what belongs in it.`);
    return true;
  }
  async function remove(b: Bucket) {
    if (!(await post({ id: b.id, action: 'delete' }))) return;
    if (open?.id === b.id) open = null;
    toast(`Deleted ${b.name}.`);
  }
  /** Just what names it, as the API takes it. */
  const named_as = ({ kind, label, detail, id }: Member) => ({
    kind,
    label,
    ...(detail ? { detail } : {}),
    ...(id ? { id } : {})
  });
  async function add(b: Bucket, m: Member) {
    const member = named_as(m);
    if (await post({ id: b.id, action: 'add', member }))
      toast(`${m.label} is in ${b.name}.`, () => void post({ id: b.id, action: 'remove', member }));
  }
  async function takeOut(b: Bucket, m: Member) {
    const member = named_as(m);
    if (await post({ id: b.id, action: 'remove', member }))
      toast(
        `${m.label} is out of ${b.name}.`,
        () => void post({ id: b.id, action: 'add', member })
      );
  }

  async function act(b: Bucket, action: 'keep' | 'drop' | 'restore') {
    if (!(await post({ id: b.id, action }))) return;
    if (open?.id === b.id) open = null;
    // Undo puts it back as it was: a kept one that was dropped is kept again.
    const back = () => void post({ id: b.id, action: b.status === 'kept' ? 'keep' : 'restore' });
    if (action === 'drop') toast(`${b.name} is not a bucket.`, back);
    if (action === 'keep') toast(`Kept ${b.name}.`, back);
  }

  const set = (b: Bucket, field: 'name' | 'about' | 'kind' | Field, value: string) =>
    post({ id: b.id, action: 'set', [field]: value });

  const named = (id: string) => buckets.find((x) => x.id === id)?.name ?? 'it';

  async function nest(b: Bucket, under: string) {
    const was = b.parent ?? '';
    if (!(await post({ id: b.id, action: 'nest', under }))) return;
    open = null;
    toast(
      under ? `${b.name} is inside ${named(under)}.` : `${b.name} is back at the top.`,
      () => void post({ id: b.id, action: 'nest', under: was })
    );
  }

  async function merge(b: Bucket, into: string) {
    // What moves is its sources, so Undo sends each one back.
    const moved = b.sources.map((s) => s.id);
    if (!(await post({ id: b.id, action: 'merge', into }))) return;
    open = null;
    toast(`${b.name} joined ${named(into)}.`, async () => {
      for (const source of moved) await post({ action: 'unplace', source });
    });
  }

  /** Undo for one source: back where the person had put it, or else where Uuli had it. */
  const backTo = (b: Bucket, s: Source) => () =>
    void post(
      s.moved === 'with'
        ? { action: 'move', source: s.id, into: b.id }
        : s.moved === 'alone'
          ? { action: 'alone', source: s.id }
          : { action: 'unplace', source: s.id }
    );

  async function move(b: Bucket, s: Source, into: string) {
    if (await post({ action: 'move', source: s.id, into }))
      toast(`${s.name} moved into ${named(into)}.`, backTo(b, s));
  }
  async function alone(b: Bucket, s: Source) {
    if (await post({ action: 'alone', source: s.id }))
      toast(`${s.name} is its own bucket.`, backTo(b, s));
  }
  async function unplace(b: Bucket, s: Source) {
    if (await post({ action: 'unplace', source: s.id }))
      toast(`${s.name} is back where Uuli had it.`, backTo(b, s));
  }

  const live = $derived(buckets.filter((b) => b.status !== 'dropped'));
  const dropped = $derived(buckets.filter((b) => b.status === 'dropped'));
  const waiting = $derived(live.filter((b) => b.status === 'suggested').length);
  /** The top level: a bucket whose parent is gone or not a bucket stands on its own. */
  const tops = $derived(live.filter((b) => !live.some((p) => p.id === b.parent)));
  const inside = (id: string) => live.filter((b) => b.parent === id);
  const within = (id: string): string[] => inside(id).flatMap((c) => [c.id, ...within(c.id)]);
  const parts = (n: number) => (n === 1 ? 'part' : 'parts');

  /**
   * Out of one bucket and into another, by hand. It lands at once on screen; the answer then
   * says how things are. Undo is the same move back.
   */
  async function transfer(from: Bucket, to: Bucket, m: Member, undoing = false) {
    const member = named_as(m);
    buckets = buckets.map((b) =>
      b.id === from.id
        ? { ...b, members: b.members.filter((x) => !same(x, m)) }
        : b.id === to.id
          ? { ...b, members: [{ ...m, by: 'you' }, ...b.members.filter((x) => !same(x, m))] }
          : b
    );
    if (!(await post({ action: 'transfer', id: from.id, into: to.id, member }))) return void load();
    const text = undoing ? `${m.label} is back in ${to.name}.` : `Moved ${m.label} to ${to.name}.`;
    toast(text, undoing ? undefined : () => void transfer(to, from, m, true));
    carry.said = text;
  }

  // What a carry may land on, and what a drop does (`lib/buckets/drag.svelte.ts`).
  const bucket = (id: string) => live.find((b) => b.id === id);
  const accepts = (c: Carry, id: string) =>
    id !== c.from &&
    bucket(id) !== undefined &&
    bucket(c.from) !== undefined &&
    (c.carried.type !== 'bucket' || !within(c.from).includes(id));
  $effect(() =>
    dropsOn({
      accepts,
      name: named,
      // In the order they are drawn: each top bucket, then what is inside it.
      targets: (c) => tops.flatMap((b) => [b.id, ...within(b.id)]).filter((id) => accepts(c, id)),
      drop(c) {
        const from = bucket(c.from);
        const to = bucket(c.over);
        if (!from || !to) return;
        if (c.carried.type === 'member') void transfer(from, to, c.carried.member);
        else if (c.carried.type === 'source') void move(from, c.carried.source, to.id);
        else if (c.zone === 'merge') void merge(from, to.id);
        else if (from.parent !== to.id) void nest(from, to.id);
      }
    })
  );

  /** Stepping back from a new bucket hands the keyboard to the button that opened it. */
  let newButton = $state<HTMLElement | null>(null);
  const stopMaking = () => newButton?.querySelector<HTMLElement>('button:last-of-type')?.focus();
</script>

{#snippet card(b: Bucket, nested: boolean)}
  {const kids = $derived(inside(b.id))}
  {const below = $derived(within(b.id))}
  {#snippet held()}
    {#each kids as k (k.id)}
      <div animate:flip={FLIP} in:receive={{ key: k.id }} out:send={{ key: k.id }}>
        {@render card(k, true)}
      </div>
    {/each}
  {/snippet}
  <BucketCard
    bucket={b}
    {nested}
    fresh={fresh === b.id}
    parent={live.find((p) => p.id === b.parent)}
    others={live.filter((o) => o.id !== b.id)}
    nestable={live.filter((o) => o.id !== b.id && !below.includes(o.id))}
    open={open?.id === b.id ? open.what : null}
    children={kids.length ? held : undefined}
    onopen={(what) => (open = what ? { id: b.id, what } : null)}
    onkeep={() => act(b, 'keep')}
    ondrop={() => act(b, 'drop')}
    ondelete={() => remove(b)}
    onset={(field, value) => set(b, field, value)}
    onadd={(m) => add(b, m)}
    onremove={(m) => takeOut(b, m)}
    onoptions={options}
    onnest={(under) => nest(b, under)}
    onmerge={(into) => merge(b, into)}
    onmove={(s, into) => move(b, s, into)}
    onalone={(s) => alone(b, s)}
    onunplace={(s) => unplace(b, s)}
  />
{/snippet}

<!-- Not `Page`: this screen runs the whole sheet, and its actions hold the top end corner. -->
<main class="h-full overflow-y-auto">
  <div
    class="sheet settle-in flex w-full max-w-[124rem] min-w-0 flex-col gap-7 px-6 pt-11 pb-14 md:px-9"
  >
    <header class="flex flex-wrap items-start gap-x-6 gap-y-3">
      <div class="min-w-0 flex-1 basis-64">
        <h1 class="text-title font-bold">Your buckets</h1>
        <div class="text-content-secondary text-body mt-1 max-w-[42rem]">
          <p aria-live="polite">
            {#if !loaded}
              &nbsp;
            {:else if naming && !buckets.length}
              Your AI is naming the parts of your life from what Uuli found.
            {:else if !live.length}
              Uuli has not found the parts of your life yet.
            {:else if waiting === live.length}
              Uuli found <Count value={live.length} />
              {parts(live.length)} of your life. Keep the ones that are right.
            {:else if waiting}
              Uuli sees <Count value={live.length} />
              {parts(live.length)} of your life. <Count value={waiting} />
              {waiting === 1 ? 'is' : 'are'} waiting for your yes.
            {:else}
              Uuli sees <Count value={live.length} />
              {parts(live.length)} of your life, and you kept {live.length === 1
                ? 'it'
                : 'them all'}.
            {/if}
          </p>
          {#if where}
            <p class="text-content-muted text-small mt-1.5 flex items-start gap-1.5">
              <Icon name="pin" size={14} class="mt-0.5 {where.away ? 'text-accent-label' : ''}" />
              <span>
                {where.away ? "You're away from home," : "You're at home,"} on {where.city} time{where.countryName
                  ? `, ${where.countryName}`
                  : ''}.{where.money ? ` Money there is ${where.money}.` : ''}
              </span>
            </p>
          {/if}
        </div>
      </div>
      <div
        class="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2"
        bind:this={newButton}
      >
        <Button variant="quiet" onclick={suggestAgain} busy={naming}>
          {#if !naming}<Icon name="refresh" size={15} />{/if}
          {naming ? 'Naming' : 'Suggest again'}
        </Button>
        <Button variant="secondary" aria-expanded={making} onclick={() => (making = true)}>
          <Icon name="plus" size={15} /> New bucket
        </Button>
      </div>
    </header>

    {#if loaded && !buckets.length}
      {#if naming}
        <div class="card flex max-w-[46rem] items-center gap-3 px-4 py-3.5" role="status">
          <span class="flex gap-1" aria-hidden="true">
            {#each [0, 1, 2] as i (i)}
              <span
                class="bg-content-secondary think-dot size-1.5 rounded-full"
                style:animation-delay="{i * 160}ms"
              ></span>
            {/each}
          </span>
          <p class="text-content-secondary text-body">
            This takes a minute. They will show here as soon as they have names.
          </p>
        </div>
      {:else}
        <div class="max-w-[46rem]">
          <Empty icon="layers" title="No buckets yet.">
            {#if platform.os === 'win32'}
              Make a bucket for work, family or a project. With an AI connected, choose Suggest
              again to look for groups in your browser profiles and code projects.
            {:else}
              Run Uuli again, or press Suggest again. Uuli finds them from who owns your code, your
              Slack workspaces, your browser profiles and calendars, your own addresses and your
              family. Or make one of your own.
            {/if}
          </Empty>
        </div>
      {/if}
    {/if}

    {#if loaded && (live.length || making || !naming)}
      <!-- Across the sheet: one to four columns by its width, and the cards in a row share one
         height, so their feet line up. A bucket being made takes the first place. -->
      <div class="buckets">
        {#if making || !live.length}
          <div class="min-w-0">
            <NewBucket
              bind:open={making}
              tile={!live.length}
              oncreate={create}
              onclose={stopMaking}
            />
          </div>
        {/if}
        {#each tops as b, i (b.id)}
          <div
            class="min-w-0"
            animate:flip={FLIP}
            in:receive={{ key: b.id }}
            out:send={{ key: b.id }}
          >
            <div class="in-turn h-full" style:--i={i}>{@render card(b, false)}</div>
          </div>
        {/each}
      </div>
    {/if}

    {#if dropped.length}
      <Section
        title="Not buckets"
        count={dropped.length}
        about="You said these are not parts of your life."
      >
        <div class="buckets">
          {#each dropped as b (b.id)}
            <div
              class="card flex min-w-0 items-center gap-3 py-2 ps-3 pe-2"
              animate:flip={FLIP}
              in:receive={{ key: b.id }}
              out:send={{ key: b.id }}
            >
              <BucketGlyph kind={b.kind} size={24} quiet />
              <p class="text-body text-content-secondary min-w-0 flex-1 truncate" title={b.name}>
                {b.name}
              </p>
              <Button
                size="sm"
                variant="quiet"
                aria-label="Put {b.name} back"
                onclick={() => act(b, 'restore')}
              >
                <Icon name="undo" size={14} /> Put back
              </Button>
            </div>
          {/each}
        </div>
      </Section>
    {/if}

    {#if by && live.length}
      <p class="text-content-muted text-small">
        {by === 'ai' ? 'Named by your AI' : 'Suggested by Uuli'} from what Uuli found on your {platform
          .words.computer}. Drag anything from one bucket onto another to move it. Your choices, and
        the buckets you make, stay when they are suggested again.
      </p>
    {/if}
  </div>
</main>

<!-- What the carry is doing, for a screen reader. -->
<p class="sr-only" aria-live="assertive">{carry.said}</p>

{#if carry.now && !carry.now.keys}
  {const c = $derived(carry.now)}
  <!-- What is in hand follows the pointer and says where it would land. -->
  <div class="in-hand text-small" style:translate="{c.x + 14}px {c.y + 16}px" aria-hidden="true">
    {#if c.carried.type === 'member' && c.carried.member.kind === 'person'}
      <Avatar name={c.label} size={18} />
    {:else if c.carried.type === 'bucket'}
      <BucketGlyph kind={bucket(c.from)?.kind ?? 'other'} size={18} />
    {:else}
      <Icon name={c.carried.type === 'source' ? 'layers' : 'box'} size={14} />
    {/if}
    <span class="max-w-56 truncate font-medium">{c.label}</span>
    {#if c.over}
      <span class="text-accent-label truncate">
        {c.carried.type !== 'bucket' ? 'into' : c.zone === 'merge' ? 'joins' : 'inside'}
        {named(c.over)}
      </span>
    {/if}
  </div>
{/if}

<style>
  .in-hand {
    position: fixed;
    inset-block-start: 0;
    inset-inline-start: 0;
    z-index: 80;
    display: flex;
    max-inline-size: 22rem;
    align-items: center;
    gap: 0.375rem;
    padding: 0.3125rem 0.625rem;
    border: 1px solid var(--color-border-strong);
    border-radius: 0.625rem;
    background: var(--color-surface-inset);
    color: var(--color-content-primary);
    box-shadow: 0 8px 24px color-mix(in oklab, var(--color-surface-window) 70%, transparent);
    pointer-events: none;
  }
  /* While something is in hand nothing is selected, and the pointer holds it. */
  :global([data-carrying]),
  :global([data-carrying] *) {
    cursor: grabbing !important;
    user-select: none !important;
    -webkit-user-select: none !important;
  }

  /* The column count comes from the sheet's own width (the sidebar can be dragged), so a card
     has about 360 to 520 px: one column, then two, three and four. */
  .sheet {
    container-type: inline-size;
  }
  .buckets {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.75rem;
  }
  @container (min-width: 46rem) {
    .buckets {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @container (min-width: 69rem) {
    .buckets {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @container (min-width: 100rem) {
    .buckets {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
</style>
