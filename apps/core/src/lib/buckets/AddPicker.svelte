<script lang="ts">
  import { fromAction } from 'svelte/attachments';

  import { platform } from '#lib/platform.svelte.ts';
  import Avatar from '#lib/ui/Avatar.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { NO_OPTIONS, same, type Bucket, type Member, type Options } from './types.ts';

  /**
   * Put something in a bucket: one search over what Uuli knows (people, chats, projects, topics,
   * things, calendars), the results grouped. A click, or Enter on the lit row, puts it in at
   * once and the picker stays open for the next one. Arrow keys move, Escape closes. A thing
   * already in another bucket says so, since adding it here moves it.
   */
  let {
    bucket: b,
    others,
    onoptions,
    onadd,
    onclose
  }: {
    bucket: Bucket;
    others: Bucket[];
    onoptions: (q: string) => Promise<Options>;
    onadd: (member: Member) => void;
    onclose: () => void;
  } = $props();

  const GROUPS: { key: keyof Options; label: string; icon: IconName }[] = [
    { key: 'people', label: 'People', icon: 'people' },
    { key: 'chats', label: 'Chats', icon: 'message' },
    { key: 'projects', label: 'Projects', icon: 'box' },
    { key: 'topics', label: 'Topics', icon: 'bookmark' },
    { key: 'things', label: 'Things', icon: 'layers' },
    { key: 'calendars', label: 'Calendars', icon: 'calendar' }
  ];

  let q = $state('');
  let options = $state<Options>(NO_OPTIONS);
  let loaded = $state(false);
  let lit = $state(0);
  let list = $state<HTMLElement | null>(null);

  // Ask as they type, a moment after the last key; a slow answer never replaces a newer one.
  let asked = 0;
  $effect(() => {
    const text = q;
    const mine = ++asked;
    const t = setTimeout(
      async () => {
        const o = await onoptions(text).catch(() => NO_OPTIONS);
        if (mine !== asked) return;
        options = o;
        loaded = true;
        lit = 0;
      },
      loaded ? 140 : 0
    );
    return () => clearTimeout(t);
  });

  const groups = $derived(
    GROUPS.map((g) => ({ ...g, items: options[g.key] ?? [] })).filter((g) => g.items.length)
  );
  const flat = $derived(groups.flatMap((g) => g.items));
  const here = (m: Member) => b.members.some((x) => same(x, m));
  const elsewhere = (m: Member) => others.find((o) => o.members.some((x) => same(x, m)))?.name;
  const at = (m: Member) => flat.indexOf(m);

  function add(m: Member) {
    if (!here(m)) onadd(m);
  }
  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onclose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!flat.length) return;
      lit = (lit + (e.key === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length;
      list
        ?.querySelector(`#${CSS.escape(`${b.id}-opt-${lit}`)}`)
        ?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (flat[lit]) add(flat[lit]);
    }
  }
  const focusNow = (node: HTMLInputElement) => node.focus();
</script>

<div
  class="bg-surface-sunken rounded-10 flex min-w-0 flex-col gap-2 p-2.5"
  role="group"
  aria-label="Add to {b.name}"
>
  <div class="relative">
    <span
      class="text-content-muted pointer-events-none absolute inset-y-0 inset-s-2.5 flex items-center"
    >
      <Icon name="search" size={15} />
    </span>
    <input
      class="field text-body h-8.5 w-full ps-8 pe-2.5"
      type="text"
      role="combobox"
      aria-label="Find something to put in {b.name}"
      aria-expanded="true"
      aria-controls="{b.id}-opts"
      aria-activedescendant={flat.length ? `${b.id}-opt-${lit}` : undefined}
      aria-autocomplete="list"
      placeholder="Search people, chats, projects, topics"
      autocomplete="off"
      spellcheck="false"
      bind:value={q}
      onkeydown={keys}
      {@attach fromAction(focusNow)}
    />
  </div>

  <div
    bind:this={list}
    id="{b.id}-opts"
    class="-mx-1 flex max-h-64 flex-col gap-2 overflow-y-auto px-1"
    role="listbox"
    aria-label="What Uuli knows"
  >
    {#each groups as g (g.key)}
      <div role="group" aria-label={g.label} class="flex flex-col">
        <p class="text-content-muted text-caption px-1.5 pb-0.5 font-medium">{g.label}</p>
        {#each g.items as m (m.kind + m.label)}
          {const i = $derived(at(m))}
          {const inHere = $derived(here(m))}
          {const other = $derived(inHere ? undefined : elsewhere(m))}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <div
            id="{b.id}-opt-{i}"
            class={[
              'option text-small rounded-8 flex min-h-7.5 items-center gap-2 px-1.5 py-1',
              { lit: i === lit, 'in-here': inHere }
            ]}
            role="option"
            tabindex="-1"
            aria-selected={i === lit}
            aria-disabled={inHere}
            onclick={() => add(m)}
            onpointermove={() => (lit = i)}
          >
            {#if m.kind === 'person'}
              <Avatar name={m.label} size={18} />
            {:else}
              <Icon name={g.icon} size={15} class="text-content-muted mx-px shrink-0" />
            {/if}
            <span class="min-w-0 flex-1 truncate" title={m.label}>
              {m.label}
              {#if m.detail && m.kind === 'person'}
                <span class="text-content-muted ms-1">{m.detail}</span>
              {/if}
            </span>
            {#if inHere}
              <span class="text-content-muted text-caption inline-flex shrink-0 items-center gap-1">
                <Icon name="check" size={12} stroke={2.2} class="text-status-success-label" /> In here
              </span>
            {:else if other}
              <span class="text-content-muted text-caption max-w-[45%] truncate" title="In {other}">
                in {other}
              </span>
            {:else}
              <Icon name="plus" size={14} class="plus text-content-muted shrink-0" />
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      {#if loaded}
        <p class="text-content-muted text-small px-1.5 py-1">
          {q.trim()
            ? `Uuli has not seen anything called "${q.trim()}" on your ${platform.words.computer}.`
            : 'Uuli has nothing to offer yet. Run Uuli first.'}
        </p>
      {/if}
    {/each}
  </div>

  <div class="flex items-center gap-2">
    <p class="text-content-muted text-caption min-w-0 flex-1">
      Enter adds. Something in another bucket moves here.
    </p>
    <Button size="sm" variant="quiet" onclick={onclose}>Done</Button>
  </div>
</div>

<style>
  .option {
    cursor: default;
    color: var(--color-content-primary);
  }
  .option.lit {
    background: var(--color-surface-card-hover);
  }
  .option.in-here {
    color: var(--color-content-muted);
  }
  .option :global(.plus) {
    opacity: 0;
  }
  .option.lit :global(.plus) {
    opacity: 1;
  }
</style>
