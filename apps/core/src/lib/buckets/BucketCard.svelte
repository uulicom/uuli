<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { platform } from '#lib/platform.svelte.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { tick, type Snippet } from 'svelte';
  import { slide } from 'svelte/transition';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import AddPicker from './AddPicker.svelte';
  import BucketGlyph from './BucketGlyph.svelte';
  import { carriable, carry, pickUp } from './drag.svelte.ts';
  import {
    holds,
    kindOf,
    KINDS,
    SIGNALS,
    type Bucket,
    type Field,
    type Member,
    type Options,
    type Source
  } from './types.ts';

  /**
   * One part of your life, and yours to change. Its mark (press it to change the kind), its name
   * and its line about (press either to write your own), what it holds (each thing can be taken
   * out, and "Add" finds anything Uuli knows to put in), what it uses as chips you change in
   * place, the buckets inside it, and at the foot how Uuli knows, Move and Keep. A suggested one
   * is drawn with a dashed edge until you keep it. One thing is open on the screen at a time, so
   * the screen holds which. A bucket inside another is drawn in its card, folded to one line.
   *
   * Things move by hand too (`drag.svelte.ts`): anything it holds, a source it is made from, or
   * the whole bucket by its header can be picked up and dropped on another card. The card under
   * the pointer lights and says "Drop into …"; the one it came from is marked. A whole bucket
   * dropped on another chooses between "Put inside" and "Join into" by where it is let go. On
   * the keyboard a thing takes Space to pick up and Delete to take out.
   */
  export type Open = 'name' | 'about' | 'kind' | 'add' | 'move' | Field;
  let {
    bucket: b,
    parent = undefined,
    others,
    nestable,
    open,
    nested = false,
    fresh = false,
    children = undefined,
    onopen,
    onkeep,
    ondrop,
    ondelete,
    onset,
    onadd,
    onremove,
    onoptions,
    onnest,
    onmerge,
    onmove,
    onalone,
    onunplace
  }: {
    bucket: Bucket;
    /** The bucket it sits inside. */
    parent?: Bucket;
    /** Every other live bucket: where it, or one of its sources, could go. */
    others: Bucket[];
    /** Those it could sit inside: not itself, nor anything inside it. */
    nestable: Bucket[];
    open: Open | null;
    /** Drawn inside its parent's card. */
    nested?: boolean;
    /** Just made: it arrives with a ring. */
    fresh?: boolean;
    /** The buckets inside it, as cards. */
    children?: Snippet;
    onopen: (what: Open | null) => void;
    onkeep: () => void;
    ondrop: () => void;
    ondelete: () => void;
    /** Saves a name, a kind, the line about it or a use; '' clears a use. True when it saved. */
    onset: (field: 'name' | 'about' | 'kind' | Field, value: string) => Promise<boolean>;
    onadd: (member: Member) => void;
    onremove: (member: Member) => void;
    /** What can be added, by name. */
    onoptions: (q: string) => Promise<Options>;
    onnest: (under: string) => void;
    onmerge: (into: string) => void;
    onmove: (source: Source, into: string) => void;
    onalone: (source: Source) => void;
    onunplace: (source: Source) => void;
  } = $props();

  const kind = $derived(kindOf(b.kind));
  const held = $derived(holds(b));
  const suggested = $derived(b.status === 'suggested');
  /** Under the name: its kind (unless the name says it), what it sits inside, what it was called. */
  const caption = $derived([
    ...(kind.label.toLowerCase() === b.name.toLowerCase() ? [] : [kind.label]),
    ...(parent && !nested ? [`inside ${parent.name}`] : []),
    ...(b.aka.length ? [`was ${b.aka.join(', ')}`] : [])
  ]);

  /** Inside another card it is one line until opened. Anything opened on it unfolds it. */
  // svelte-ignore state_referenced_locally
  let folded = $state(nested && !open && !fresh);
  $effect(() => {
    if (open) folded = false;
  });
  const things = (n: number) => (n === 1 ? '1 thing' : `${n} things`);

  const USES: { field: Field; label: string; icon: IconName; hint: string }[] = [
    {
      field: 'calendar',
      label: 'Calendar',
      icon: 'calendar',
      hint: 'The calendar this part of your life goes on.'
    },
    {
      field: 'account',
      label: 'Email',
      icon: 'mail',
      hint: 'The email account you write from for it.'
    },
    { field: 'address', label: 'Address', icon: 'pin', hint: 'The address you give for it.' },
    { field: 'money', label: 'Money', icon: 'money', hint: 'A three-letter code, such as USD.' }
  ];
  const isUse = (what: Open | null): what is Field => USES.some((u) => u.field === what);
  /** Its own uses first, then the ones it takes from the bucket it sits inside. */
  const uses = $derived(
    [...USES].sort((x, y) => +b.inherited.includes(x.field) - +b.inherited.includes(y.field))
  );
  const shown = (f: Field) => (f === 'address' ? (b.uses.address?.line ?? '') : (b.uses[f] ?? ''));
  /** Where a use came from, said once, in the editor and to a screen reader. */
  const origin = (f: Field) =>
    b.inherited.includes(f)
      ? `From ${parent?.name ?? 'the bucket it sits inside'}.`
      : b.set.includes(f)
        ? 'You set this.'
        : f === 'address' && b.uses.address
          ? `${b.uses.address.label}, from your card.`
          : shown(f)
            ? `Uuli found this on your ${platform.words.computer}.`
            : '';

  let root = $state<HTMLElement | null>(null);
  let draft = $state('');
  let wrong = $state('');
  let saving = $state(false);
  /** The calendars Uuli knows, offered under the calendar's field. Any name can still be typed. */
  let calendars = $state<string[]>([]);

  function edit(what: 'name' | 'about' | Field) {
    draft =
      what === 'name'
        ? b.name
        : what === 'about'
          ? b.about
          : b.inherited.includes(what)
            ? ''
            : shown(what);
    wrong = '';
    onopen(what);
    if (what === 'calendar')
      void onoptions('').then((o) => (calendars = o.calendars.map((c) => c.label)));
  }
  /** Closing hands the keyboard back to the control that opened it. */
  async function close() {
    const was = open;
    onopen(null);
    await tick();
    const opener = root?.querySelector<HTMLElement>(`[data-opens="${was}"]`);
    (opener?.matches('button') ? opener : opener?.querySelector('button'))?.focus();
  }
  async function save(value = draft) {
    if (!open || open === 'move' || open === 'add' || open === 'kind') return;
    const v = value.trim();
    if (open === 'name' && !v) return void (wrong = 'A bucket needs a name.');
    if (open === 'money' && v && !/^[A-Za-z]{3}$/.test(v))
      return void (wrong = 'Three letters, such as USD or INR.');
    saving = true;
    const ok = await onset(open, v);
    saving = false;
    if (ok) await close();
  }
  async function pickKind(k: string) {
    if (k === b.kind || (await onset('kind', k))) await close();
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    void close();
  };
  /** The line about it is one line: Enter saves it. */
  const aboutKeys = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void save();
    } else keys(e);
  };
  const focusNow = (node: HTMLInputElement | HTMLTextAreaElement) => {
    node.focus();
    node.select();
  };

  /** A long line shows its first few; "and 3 more" opens the rest. */
  const FIRST: Record<string, number> = { people: 6, makes: 6, chats: 4, topics: 5, lives: 4 };
  /** "Made from" names its first few sources; How Uuli knows lists them all. */
  const MADE = 4;
  let whole = $state<string[]>([]);
  const cut = <T,>(key: string, items: T[]) =>
    whole.includes(key) ? items : items.slice(0, FIRST[key]);
  const more = (key: string, n: number) => (whole.includes(key) ? 0 : Math.max(0, n - FIRST[key]));
  const showAll = (key: string) => (whole = [...whole, key]);

  /** A bucket you made is deleted on the second click. */
  let armed = $state(false);
  let disarm: ReturnType<typeof setTimeout> | undefined;
  function del() {
    clearTimeout(disarm);
    if (armed) return ondelete();
    armed = true;
    disarm = setTimeout(() => (armed = false), 4000);
  }

  /** How Uuli knows: tucked away until asked for. */
  let knows = $state(false);
  const receipts = (signals: Source['signals']) =>
    signals.filter((s) => s.kind !== 'topic').slice(0, 12);
  /** Receipts are written about the person; on screen they are said to them. */
  const said = (label: string) => label.replace(/\btheir\b/g, 'your');
  /** A source the person placed wears one small pencil; the words are its title only. */
  const MOVED = { with: 'You moved this here', alone: 'You split this out' };
  const madeFrom = $derived(b.sources.length > 1 || b.sources.some((s) => s.moved));
  const hasReceipts = $derived(
    madeFrom || receipts(b.signals).length > 0 || b.sources.some((s) => receipts(s.signals).length)
  );

  // The carry, as this card sees it: is it the place to drop, or where the thing came from?
  const lifted = $derived(carry.now);
  const target = $derived(lifted?.over === b.id);
  const leaving = $derived(lifted !== null && lifted.from === b.id);
  const zones = $derived(target && lifted?.carried.type === 'bucket');
  const isLifted = (m: Member) =>
    leaving &&
    lifted?.carried.type === 'member' &&
    lifted.carried.member.kind === m.kind &&
    lifted.carried.member.label === m.label;
  const member = (m: Member) => () => ({
    carried: { type: 'member' as const, member: m },
    from: b.id,
    label: m.label
  });
  const source = (s: Source) => () => ({
    carried: { type: 'source' as const, source: s },
    from: b.id,
    label: s.name
  });
  const thisBucket = () => ({ carried: { type: 'bucket' as const }, from: b.id, label: b.name });
  /** A thing under the keyboard: Space picks it up, Delete takes it out. */
  function thingKeys(e: KeyboardEvent, m: Member) {
    if (e.target !== e.currentTarget) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      pickUp(e.currentTarget as HTMLElement, member(m));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      onremove(m);
    }
  }
</script>

{#snippet dot()}<span class="text-content-muted mx-1.5" aria-hidden="true">·</span>{/snippet}

{#snippet byYou(words: string)}
  <span
    class="text-content-muted ms-1 inline-block align-[-0.0625rem]"
    role="img"
    aria-label={words}
    title={words}
  >
    <Icon name="pencil" size={11} />
  </span>
{/snippet}

{#snippet take(m: Member, last = true)}
  <span class="slot relative grid size-4.5 shrink-0 place-items-center">
    {#if !last}<span class="sep text-content-muted" aria-hidden="true">·</span>{/if}
    <button
      type="button"
      class="take pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover absolute inset-0 grid place-items-center rounded-full"
      tabindex="-1"
      aria-label="Take {m.label} out of {b.name}"
      title="Take out of {b.name}"
      onclick={() => onremove(m)}
    >
      <Icon name="x" size={11} stroke={2} />
    </button>
  </span>
{/snippet}

<article
  bind:this={root}
  class={[
    `bucket flex min-w-0 flex-col border ${
      nested ? 'rounded-10 gap-3 p-3' : 'rounded-14 h-full gap-3.5 p-4'
    } ${
      suggested
        ? 'border-border-control border-dashed'
        : nested
          ? 'bg-surface-inset border-border-subtle'
          : 'bg-surface-card border-border-subtle'
    }`,
    { arrive: fresh, target: target, leaving: leaving }
  ]}
  data-bucket={b.id}
  aria-label={b.name}
>
  {#if target && lifted}
    {#if zones}
      <!-- A whole bucket over this one: where it is let go says what happens. -->
      <div class="zones {nested && folded ? 'flex-row' : 'flex-col'}" aria-hidden="true">
        <div
          class={['zone text-small font-medium', { lit: lifted.zone === 'nest' }]}
          data-zone="nest"
        >
          <Icon name="layers" size={15} />
          <span>Put inside {b.name}</span>
        </div>
        <div
          class={['zone text-small font-medium', { lit: lifted.zone === 'merge' }]}
          data-zone="merge"
        >
          <Icon name="arrow-right" size={15} />
          <span>Join into {b.name}</span>
        </div>
      </div>
    {:else}
      <p class="landing text-caption font-medium" aria-hidden="true">Drop into {b.name}</p>
    {/if}
  {/if}
  {#if folded}
    <button
      type="button"
      class="pressable -m-1 flex items-center gap-2.5 rounded-8 p-1 text-start"
      aria-expanded="false"
      title="Open {b.name}"
      onclick={() => (folded = false)}
      {@attach fromAction(carriable, () => thisBucket)}
    >
      <BucketGlyph kind={b.kind} size={28} />
      <span class="min-w-0 flex-1">
        <span class="text-body block truncate font-semibold">{b.name}</span>
        <span class="text-content-muted text-caption block truncate">
          {b.about || things(held.count)}
        </span>
      </span>
      {#if suggested}
        <span
          class="bg-accent-surface text-accent-label text-caption rounded-full px-2 py-0.5 font-medium"
        >
          Suggested
        </span>
      {/if}
      <Icon name="chevron-right" size={15} class="text-content-muted" />
    </button>
  {:else}
    <header
      class="flex min-w-0 items-start gap-3"
      {@attach fromAction(carriable, () => thisBucket)}
    >
      <button
        type="button"
        class="pressable kind rounded-12 shrink-0"
        aria-label="{b.name} is {kind.label.toLowerCase()}. Change its kind"
        aria-expanded={open === 'kind'}
        title="Change what kind of bucket this is. Drag to move the whole bucket"
        data-opens="kind"
        onclick={() => (open === 'kind' ? close() : onopen('kind'))}
        onkeydown={(e) => open === 'kind' && keys(e)}
      >
        <BucketGlyph kind={b.kind} size={nested ? 32 : 40} />
      </button>
      <div class="min-w-0 flex-1">
        {#if open === 'name'}
          <form
            class="flex flex-wrap items-center gap-2"
            onsubmit={(e) => (e.preventDefault(), save())}
          >
            <input
              class="field text-heading h-8.5 min-w-0 flex-1 basis-40 px-2.5 font-semibold"
              aria-label="Name"
              aria-invalid={wrong ? true : undefined}
              maxlength="60"
              bind:value={draft}
              onkeydown={keys}
              {@attach fromAction(focusNow)}
            />
            <Button size="sm" variant="secondary" type="submit" busy={saving}>Save</Button>
            <Button size="sm" variant="quiet" onclick={close}>Cancel</Button>
          </form>
          {#if wrong}<p class="text-status-danger-label text-caption mt-1" role="alert">
              {wrong}
            </p>{/if}
        {:else}
          <div class="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h2 class="text-heading min-w-0 font-semibold">
              <button
                type="button"
                class="words rounded-6 max-w-full text-start"
                aria-label="Rename {b.name}"
                title="Rename"
                data-opens="name"
                onclick={() => edit('name')}
              >
                {b.name}<Icon name="pencil" size={13} class="pencil" />
              </button>
            </h2>
            {#if suggested}
              <span
                class="bg-accent-surface text-accent-label text-caption rounded-full px-2 py-0.5 font-medium"
              >
                Suggested
              </span>
            {:else if b.custom}
              <span class="text-content-muted text-caption">You made this</span>
            {:else}
              <span class="text-content-muted text-caption pop-in inline-flex items-center gap-1">
                <Icon name="check" size={12} stroke={2.2} class="text-status-success-label" /> Kept
              </span>
            {/if}
            {#if nested}
              <span class="flex-1"></span>
              <button
                type="button"
                class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover rounded-6 grid size-7 place-items-center"
                aria-label="Fold {b.name}"
                aria-expanded="true"
                title="Fold"
                onclick={() => ((folded = true), onopen(null))}
              >
                <Icon name="chevron-down" size={15} />
              </button>
            {/if}
          </div>
        {/if}
        {#if caption.length}
          <p class="text-content-muted text-caption mt-0.5">
            {#each caption as c, i (c)}{#if i}{@render dot()}{/if}<span>{c}</span>{/each}
          </p>
        {/if}
        {#if open === 'about'}
          <form class="mt-2 flex flex-col gap-2" onsubmit={(e) => (e.preventDefault(), save())}>
            <textarea
              class="field text-body min-h-16 resize-none px-2.5 py-1.5"
              aria-label="A line about {b.name}"
              placeholder="What this part of your life is, in a line."
              maxlength="200"
              rows="2"
              bind:value={draft}
              onkeydown={aboutKeys}
              {@attach fromAction(focusNow)}></textarea>
            <div class="flex items-center gap-2">
              <Button size="sm" variant="secondary" type="submit" busy={saving}>Save</Button>
              <Button size="sm" variant="quiet" onclick={close}>Cancel</Button>
            </div>
          </form>
        {:else}
          <button
            type="button"
            class="words text-body rounded-6 mt-2 block max-w-full text-start {b.about
              ? 'text-content-secondary'
              : 'text-content-muted'}"
            aria-label={b.about ? `${b.about} Change this line` : `Say what ${b.name} is`}
            title={b.about ? 'Change this line' : undefined}
            data-opens="about"
            onclick={() => edit('about')}
          >
            {b.about || 'Say what it is, in a line'}<Icon name="pencil" size={13} class="pencil" />
          </button>
        {/if}
      </div>
    </header>

    {#if open === 'kind'}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="bg-surface-sunken rounded-10 flex min-w-0 flex-col gap-2 overflow-hidden p-3"
        role="group"
        aria-label="What kind of bucket {b.name} is"
        onkeydown={keys}
        transition:slide={{ duration: ms(180) }}
      >
        <p class="text-small font-medium">What kind of bucket is it?</p>
        <div class="flex flex-wrap gap-1.5">
          {#each Object.entries(KINDS) as [k, v] (k)}
            <Chip pressed={k === b.kind} onclick={() => pickKind(k)}>
              <BucketGlyph kind={k} size={16} />{v.label}
            </Chip>
          {/each}
        </div>
      </div>
    {/if}

    <div class="flex min-w-0 flex-col gap-2">
      {#if held.count || madeFrom}
        <dl class="flex min-w-0 flex-col gap-1.5">
          {#if held.people.length}
            <div class="flex min-w-0 items-start gap-2.5">
              <dt class="text-content-muted mt-1" title="People">
                <Icon name="people" size={15} /><span class="sr-only">People</span>
              </dt>
              <dd
                class="text-small flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1"
                role="list"
              >
                {#each cut('people', held.people) as p (p.label)}
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
                  <span
                    class={[
                      'thing inline-flex max-w-full min-w-0 items-center gap-1.5',
                      { lifted: isLifted(p) }
                    ]}
                    role="listitem"
                    tabindex="0"
                    aria-label="{p.label}{p.detail
                      ? `, ${p.detail}`
                      : ''}. Space to move it to another bucket, Delete to take it out"
                    title={p.by ? 'You added this' : undefined}
                    onkeydown={(e) => thingKeys(e, p)}
                    {@attach fromAction(carriable, () => member(p))}
                  >
                    <Avatar name={p.label} size={18} />
                    <span class="truncate" title={p.label}>{p.label}</span>
                    {#if p.detail}<span
                        class="text-content-muted max-w-32 shrink-0 truncate"
                        title={p.detail}
                      >
                        {p.detail}
                      </span>{/if}
                    {@render take(p)}
                  </span>
                {/each}
                {#if more('people', held.people.length)}
                  <button type="button" class="rest" onclick={() => showAll('people')}>
                    and {more('people', held.people.length)} more
                  </button>
                {/if}
              </dd>
            </div>
          {/if}
          {#each held.lines as l (l.key)}
            <div class="flex min-w-0 items-start gap-2.5">
              <dt class="text-content-muted mt-0.5" title={l.label}>
                <Icon name={l.icon} size={15} /><span class="sr-only">{l.label}</span>
              </dt>
              <dd
                class="text-small text-content-secondary flex min-w-0 flex-wrap items-center gap-x-0.5 gap-y-0.5"
                role="list"
              >
                {#each cut(l.key, l.items) as item, i (item.member.kind + item.text)}
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
                  <span
                    class={[
                      'thing inline-flex max-w-full min-w-0 items-center gap-0.5',
                      { lifted: isLifted(item.member) }
                    ]}
                    role="listitem"
                    tabindex="0"
                    aria-label="{item.text}. Space to move it to another bucket, Delete to take it out"
                    title={item.member.by ? 'You added this' : undefined}
                    onkeydown={(e) => thingKeys(e, item.member)}
                    {@attach fromAction(carriable, () => member(item.member))}
                  >
                    <span class="truncate" title={item.text}>{item.text}</span>
                    {@render take(
                      item.member,
                      i === cut(l.key, l.items).length - 1 && !more(l.key, l.items.length)
                    )}
                  </span>
                {/each}
                {#if more(l.key, l.items.length)}
                  <button type="button" class="rest" onclick={() => showAll(l.key)}>
                    and {more(l.key, l.items.length)} more
                  </button>
                {/if}
              </dd>
            </div>
          {/each}
          {#if madeFrom}
            <div class="flex min-w-0 items-start gap-2.5">
              <dt class="text-content-muted mt-px" title="Made from">
                <Icon name="layers" size={15} /><span class="sr-only">Made from</span>
              </dt>
              <dd class="text-small min-w-0 flex-1">
                <button
                  type="button"
                  class="pressable text-content-secondary hover:text-content-primary rounded-4 max-w-full text-start whitespace-normal"
                  title="See where each came from, and move one"
                  onclick={() => (knows = true)}
                >
                  Made from
                  {#each b.sources.slice(0, MADE) as s, i (s.id)}{#if i}{@render dot()}{/if}<span
                      class="source"
                      {@attach fromAction(carriable, () => source(s))}
                    >
                      {s.name}{#if s.moved}{@render byYou(MOVED[s.moved])}{/if}
                    </span>{/each}{#if b.sources.length > MADE}<span class="text-content-muted">
                      {' '}and {b.sources.length - MADE} more
                    </span>{/if}
                </button>
              </dd>
            </div>
          {/if}
        </dl>
      {/if}

      {#if open === 'add'}
        <div transition:slide={{ duration: ms(180) }}>
          <AddPicker bucket={b} {others} {onoptions} {onadd} onclose={close} />
        </div>
      {:else}
        <button
          type="button"
          class="add pressable text-small rounded-8 inline-flex h-7 items-center gap-1.5 self-start px-2 font-medium"
          aria-expanded="false"
          data-opens="add"
          onclick={() => onopen('add')}
        >
          <Icon name="plus" size={14} />
          {held.count ? 'Add' : 'Add people, projects or topics'}
        </button>
      {/if}
    </div>

    <div class="flex min-w-0 flex-col">
      <ul class="flex min-w-0 flex-wrap gap-1.5" aria-label="What {b.name} uses">
        {#each uses as u (u.field)}
          {const value = $derived(shown(u.field))}
          {const lent = $derived(b.inherited.includes(u.field))}
          <li class="max-w-full min-w-0">
            <button
              type="button"
              class={[
                'use pressable text-small rounded-8 inline-flex h-7 max-w-full items-center gap-1.5 border px-2',
                { on: open === u.field, unset: !value, lent: lent }
              ]}
              aria-expanded={open === u.field}
              aria-label={value
                ? `${u.label}: ${value}. ${origin(u.field)} Change`
                : `Set the ${u.label.toLowerCase()}`}
              title={value ? `${u.label}: ${value}. ${origin(u.field)}` : u.hint}
              data-opens={u.field}
              onclick={() => (open === u.field ? close() : edit(u.field))}
              onkeydown={(e) => open === u.field && keys(e)}
            >
              <Icon name={value ? u.icon : 'plus'} size={14} />
              <span class="truncate">{value || u.label}</span>
            </button>
          </li>
        {/each}
        {#if parent && b.inherited.some((f) => shown(f))}
          <li class="text-content-muted text-caption flex h-7 items-center ps-0.5">
            from {parent.name}
          </li>
        {/if}
      </ul>

      {#each USES.filter((u) => u.field === open) as u (u.field)}
        <form
          class="pt-2.5"
          onsubmit={(e) => (e.preventDefault(), save())}
          transition:slide={{ duration: ms(180) }}
        >
          <div class="bg-surface-sunken rounded-10 flex min-w-0 flex-col gap-2 overflow-hidden p-3">
            <label class="text-small font-medium" for="{b.id}-{u.field}">
              {u.label} for {b.name}
            </label>
            <div class="flex flex-wrap items-center gap-2">
              <input
                id="{b.id}-{u.field}"
                class="field text-body h-8.5 min-w-0 flex-1 basis-40 px-2.5 {u.field === 'money'
                  ? 'uppercase'
                  : ''}"
                maxlength={u.field === 'money' ? 3 : 200}
                autocomplete="off"
                spellcheck="false"
                aria-describedby="{b.id}-{u.field}-hint"
                aria-invalid={wrong ? true : undefined}
                bind:value={draft}
                onkeydown={keys}
                {@attach fromAction(focusNow)}
              />
              <Button size="sm" variant="secondary" type="submit" busy={saving}>Save</Button>
              {#if b.set.includes(u.field)}
                <Button size="sm" variant="quiet" onclick={() => save('')}>Clear</Button>
              {/if}
              <Button size="sm" variant="quiet" onclick={close}>Cancel</Button>
            </div>
            {#if u.field === 'calendar' && calendars.length}
              <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
              <div
                class="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Calendars Uuli knows"
                onkeydown={keys}
              >
                {#each calendars.slice(0, 8) as c (c)}
                  <Chip pressed={c === shown('calendar')} onclick={() => save(c)}>
                    <Icon name="calendar" size={13} />{c}
                  </Chip>
                {/each}
              </div>
            {/if}
            <p id="{b.id}-{u.field}-hint" class="text-content-muted text-caption">
              {#if wrong}
                <span class="text-status-danger-label" role="alert">{wrong}</span>
              {:else}
                {u.field === 'calendar' && calendars.length
                  ? 'Pick one Uuli knows, or type any calendar by name.'
                  : u.hint}
                {origin(u.field)}
                {#if b.inherited.includes(u.field)}Type one to give {b.name} its own.{/if}
              {/if}
            </p>
          </div>
        </form>
      {/each}
    </div>

    {#if children}
      <section class="flex flex-col gap-2" aria-label="Inside {b.name}">
        <h3 class="text-content-muted text-caption flex items-center gap-1.5">
          <Icon name="layers" size={13} /> Inside {b.name}
        </h3>
        {@render children()}
      </section>
    {/if}

    <footer
      class="border-border-subtle -mb-1 flex min-w-0 flex-wrap items-center gap-1 border-t pt-2.5 {nested
        ? ''
        : 'mt-auto'}"
    >
      {#if hasReceipts}
        <button
          type="button"
          class="pressable text-content-muted hover:text-content-primary text-small rounded-8 -ms-1.5 inline-flex h-7 items-center gap-1 px-1.5 font-medium"
          aria-expanded={knows}
          onclick={() => (knows = !knows)}
        >
          <Icon name="chevron-right" size={14} class="chevron {knows ? 'turned' : ''}" />
          How Uuli knows
        </button>
      {/if}
      <span class="flex-1"></span>
      <span class="contents" data-opens="move">
        <Button
          size="sm"
          variant="quiet"
          aria-expanded={open === 'move'}
          onclick={() => (open === 'move' ? close() : onopen('move'))}
        >
          Move…
        </Button>
      </span>
      {#if b.custom}
        <Button size="sm" variant="danger" onclick={del} class={armed ? 'armed' : ''}>
          {armed ? 'Click again to delete' : 'Delete'}
        </Button>
      {:else}
        <Button size="sm" variant="quiet" onclick={ondrop}>Not a bucket</Button>
      {/if}
      {#if suggested}
        <Button size="sm" variant="secondary" onclick={onkeep}>
          <Icon name="check" size={14} stroke={2} /> Keep
        </Button>
      {/if}
    </footer>

    {#if open === 'move'}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="bg-surface-sunken rounded-10 flex min-w-0 flex-col gap-3 overflow-hidden p-3"
        role="group"
        aria-label="Move {b.name}"
        onkeydown={keys}
        transition:slide={{ duration: ms(180) }}
      >
        {#if others.length}
          <div class="flex flex-col gap-1.5">
            <p class="text-small">
              <span class="font-medium">Put inside</span>
              <span class="text-content-muted">It stays its own bucket, within another.</span>
            </p>
            <div class="flex flex-wrap gap-1.5">
              {#each nestable.filter((o) => o.id !== b.parent) as o (o.id)}
                <Chip onclick={() => onnest(o.id)} title="Put {b.name} inside {o.name}">
                  <BucketGlyph kind={o.kind} size={16} /><span class="max-w-44 truncate">
                    {o.name}
                  </span>
                </Chip>
              {/each}
              {#if b.parent}
                <Chip onclick={() => onnest('')} title="Take {b.name} out of {parent?.name}">
                  <Icon name="undo" size={14} />Back to the top
                </Chip>
              {/if}
            </div>
          </div>
          <div class="flex flex-col gap-1.5">
            <p class="text-small">
              <span class="font-medium">Join into</span>
              <span class="text-content-muted">It becomes part of another bucket.</span>
            </p>
            <div class="flex flex-wrap gap-1.5">
              {#each others as o (o.id)}
                <Chip onclick={() => onmerge(o.id)} title="Join {b.name} into {o.name}">
                  <BucketGlyph kind={o.kind} size={16} /><span class="max-w-44 truncate">
                    {o.name}
                  </span>
                </Chip>
              {/each}
            </div>
          </div>
        {:else}
          <p class="text-content-muted text-small">There is no other bucket to move it to yet.</p>
        {/if}
        <div><Button size="sm" variant="quiet" onclick={close}>Cancel</Button></div>
      </div>
    {/if}

    {#if knows}
      <div class="flex flex-col gap-3" transition:slide={{ duration: ms(200) }}>
        {#each b.sources.length ? b.sources : [{ id: b.id, name: '', signals: b.signals } as Source] as s (s.id)}
          <section class="flex flex-col gap-1" aria-label={s.name || 'How Uuli knows'}>
            {#if b.sources.length && (madeFrom || s.name.toLowerCase() !== b.name.toLowerCase())}
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h3
                  class="source text-small font-medium"
                  {@attach fromAction(carriable, () => source(s))}
                >
                  {s.name}
                  {#if s.moved}{@render byYou(MOVED[s.moved])}{/if}
                </h3>
                <span class="flex-1"></span>
                {#if s.moved}
                  <Button
                    size="sm"
                    variant="quiet"
                    title="Back to where Uuli had it"
                    onclick={() => onunplace(s)}
                  >
                    Put back
                  </Button>
                {/if}
                {#if b.sources.length > 1}
                  <Button size="sm" variant="quiet" onclick={() => onalone(s)}>
                    Make it its own bucket
                  </Button>
                {/if}
                {#if others.length && b.sources.length > 1}
                  <Dropdown
                    label="Move {s.name} to another bucket"
                    size="sm"
                    value=""
                    onchange={(v) => {
                      if (v) onmove(s, v);
                    }}
                    options={[
                      { value: '', label: 'Move to…', disabled: true },
                      ...others.map((o) => ({ value: o.id, label: o.name }))
                    ]}
                  />
                {/if}
              </div>
            {/if}
            <ul class="flex flex-col gap-1">
              {#each receipts(s.signals) as r (r.kind + r.label)}
                <li class="text-small flex items-start gap-2.5">
                  <Icon
                    name={SIGNALS[r.kind]?.icon ?? 'info'}
                    size={15}
                    class="text-content-muted mt-px"
                  />
                  <span class="min-w-0 [overflow-wrap:anywhere]">
                    <span class="text-content-secondary copyable">{said(r.label)}</span>
                    {#if SIGNALS[r.kind]}
                      <span class="text-content-muted"> · {SIGNALS[r.kind].words}</span>
                    {/if}
                  </span>
                </li>
              {:else}
                <li class="text-content-muted text-small">A topic of yours with the same name.</li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
    {/if}
  {/if}
</article>

<style>
  /* The carry. The bucket it would land in wears the accent and says so; the one it came from
     keeps a dashed accent edge, and the thing itself fades where it was. */
  .bucket {
    position: relative;
  }
  .bucket.target {
    border-style: solid;
    border-color: var(--color-accent);
    background: color-mix(in oklab, var(--color-accent) 9%, var(--color-surface-card));
    box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-accent) 28%, transparent);
  }
  .bucket.leaving:not(.target) {
    border-style: dashed;
    border-color: var(--color-accent-line);
  }
  .landing {
    position: absolute;
    inset-block-start: -0.6875rem;
    inset-inline-end: 0.75rem;
    z-index: 2;
    padding: 0.1875rem 0.5rem;
    border-radius: 999px;
    background: var(--color-accent);
    color: var(--color-surface-window);
    white-space: nowrap;
    max-inline-size: calc(100% - 1.5rem);
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
  }
  .zones {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: flex;
    gap: 0.375rem;
    padding: 0.375rem;
    border-radius: inherit;
    background: color-mix(in oklab, var(--color-surface-page) 88%, transparent);
  }
  .zone {
    display: flex;
    flex: 1;
    min-inline-size: 0;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    padding: 0.25rem 0.5rem;
    border: 1px dashed var(--color-border-control);
    border-radius: 0.625rem;
    color: var(--color-content-secondary);
    text-align: center;
  }
  .zone.lit {
    border-style: solid;
    border-color: var(--color-accent);
    background: var(--color-accent-surface);
    color: var(--color-accent-label);
  }
  .thing,
  .source {
    cursor: grab;
    border-radius: 0.375rem;
  }
  .thing.lifted {
    opacity: 0.35;
  }
  :global([data-carrying]) .take {
    visibility: hidden;
  }
  :global([data-carrying]) .thing,
  :global([data-carrying]) .source {
    cursor: grabbing;
  }
  /* Nothing leaves its card: a long word with nowhere to break is broken. */
  .bucket {
    overflow-wrap: anywhere;
    transition:
      background-color var(--motion-base) var(--ease-out-soft),
      border-color var(--motion-base) var(--ease-out-soft);
  }
  /* The mark is a control: a ring says so under the pointer. */
  .kind {
    transition: box-shadow var(--motion-fast) var(--ease-out-soft);
  }
  .kind:hover,
  .kind[aria-expanded='true'] {
    box-shadow: 0 0 0 2px var(--color-border-strong);
  }
  /* Words you can press to write your own: a pencil shows under the pointer or the keyboard. */
  .words {
    cursor: text;
    transition: color var(--motion-fast) var(--ease-out-soft);
  }
  .words:hover {
    color: var(--color-content-primary);
  }
  .words :global(.pencil) {
    display: inline-block;
    margin-inline-start: 0.375rem;
    vertical-align: -0.0625rem;
    color: var(--color-content-muted);
    opacity: 0;
    transition: opacity var(--motion-fast) var(--ease-out-soft);
  }
  .words:hover :global(.pencil),
  .words:focus-visible :global(.pencil) {
    opacity: 1;
  }
  /* Taking a thing out: there for the keyboard always, shown under the pointer. */
  .take {
    opacity: 0;
    transition: opacity var(--motion-fast) var(--ease-out-soft);
  }
  .thing:hover .take,
  .thing:focus-visible .take {
    opacity: 1;
  }
  .sep {
    transition: opacity var(--motion-fast) var(--ease-out-soft);
  }
  .thing:hover .sep,
  .thing:focus-visible .sep {
    opacity: 0;
  }
  .thing:hover {
    color: var(--color-content-primary);
  }
  .rest {
    border-radius: 0.25rem;
    color: var(--color-content-muted);
  }
  .rest:hover {
    color: var(--color-content-primary);
  }
  .add {
    margin-inline-start: -0.5rem;
    color: var(--color-content-muted);
  }
  .add:hover {
    background: var(--color-surface-card-hover);
    color: var(--color-content-primary);
  }
  .use {
    border-color: var(--color-border-subtle);
    background: var(--color-surface-inset);
    color: var(--color-content-primary);
  }
  .use:hover {
    border-color: var(--color-border-strong);
  }
  .use :global(svg) {
    color: var(--color-content-muted);
  }
  /* Not known yet: an open place to put one. */
  .use.unset {
    border-style: dashed;
    border-color: var(--color-border-control);
    background: none;
    color: var(--color-content-muted);
  }
  .use.unset:hover {
    color: var(--color-content-primary);
  }
  /* Taken from the bucket it sits inside: there, but quieter. */
  .use.lent {
    background: none;
    color: var(--color-content-secondary);
  }
  .use.on {
    border-style: solid;
    border-color: var(--color-accent-line);
    color: var(--color-content-primary);
  }
  .bucket :global(.armed) {
    background: var(--color-status-danger-surface);
    color: var(--color-status-danger-label);
  }
  .bucket :global(.chevron) {
    transition: rotate var(--motion-fast) var(--ease-out-soft);
  }
  .bucket :global(.chevron.turned) {
    rotate: 90deg;
  }
</style>
