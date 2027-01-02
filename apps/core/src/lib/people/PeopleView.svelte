<script lang="ts">
  import Logo from '#lib/brand/Logo.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import { untrack } from 'svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Constellation from './Constellation.svelte';
  import Face from './Face.svelte';
  import {
    RELATIONSHIPS,
    type FaceSource,
    type PeopleData,
    type Person,
    type Relationship
  } from './types.ts';
  import {
    CIRCLE_BAND,
    RELATION_LABEL,
    circleOf,
    firstName,
    peopleLine,
    PEOPLE_FROM,
    photosLabel,
    yearsLabel
  } from './words.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /**
   * "These are your people": the owner in the middle, the people
   * they named in Photos around them, and beside that the same people as a
   * list where the owner says what each one is to them.
   *
   * The constellation is the picture; the list is the control. Everything that
   * can be done here can be done from the list with a keyboard. What is picked
   * is saved through `onsave` and shown at once: the face's ring takes its
   * circle's colour and the person glides to where that circle sits.
   */
  let {
    data,
    face,
    select = undefined,
    onsave = undefined,
    onshare = undefined,
    onretry = undefined
  }: {
    data: PeopleData;
    face: FaceSource;
    /** Development: open with this person picked. */
    select?: string;
    onsave?: (id: string, patch: { relationship?: Relationship | null; note?: string }) => void;
    onshare?: (on: boolean) => void;
    /** Look again, after the owner has given access or named someone. */
    onretry?: () => void;
  } = $props();

  // The page's own copy, so a pick shows before the save has answered. The host mounts this
  // once per load, so reading the prop once is the intent.
  let people = $state<Person[]>(untrack(() => data.people.map((p) => ({ ...p }))));
  let shareNames = $state(untrack(() => data.shareNames));
  let selected = $state<string | null>(untrack(() => select ?? null));
  let said = $state('');

  let rows: (HTMLElement | undefined)[] = $state([]);

  // Space reserved for the owner at the centre.
  const HUB = 240;
  // Whoever the owner marked as themselves is already at the centre, so the ring and the counts leave them out.
  const others = $derived(people.filter((p) => p.relationship !== 'me'));
  const known = $derived(others.filter((p) => p.relationship).length);
  const example = $derived(people[0] ? photosLabel(people[0].photos) : '1,180 photos');

  function pick(id: string | null, reveal = false) {
    selected = id;
    if (id && reveal) {
      const at = people.findIndex((p) => p.id === id);
      rows[at]?.scrollIntoView({ block: 'nearest' });
    }
  }

  function relate(person: Person, relationship: Relationship) {
    const next = person.relationship === relationship ? undefined : relationship;
    // Several people may be "me": Photos often keeps one person as more than one face group.
    person.relationship = next;
    said = next
      ? `${firstName(person.name)}: ${RELATION_LABEL[next]}`
      : `${firstName(person.name)}: cleared`;
    onsave?.(person.id, { relationship: next ?? null });
  }

  function note(person: Person, text: string) {
    const next = text.trim().slice(0, 200);
    if ((person.note ?? '') === next) return;
    person.note = next || undefined;
    onsave?.(person.id, { note: next });
  }

  /** Up and Down walk the list, as a list should. */
  function walk(event: KeyboardEvent, i: number) {
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!by) return;
    const to = rows[i + by]?.querySelector<HTMLElement>('button.who');
    if (!to) return;
    event.preventDefault();
    to.focus();
  }
</script>

{#if data.access !== 'ok' || people.length === 0}
  <main class="none">
    <div class="seat grid place-items-center" aria-hidden="true">
      <Logo class="w-1/2" label="" />
    </div>
    <p class="rv-eyebrow">Your people</p>
    {#if data.access === 'off'}
      <h1>Photos access is off.</h1>
      <p>You can turn it on here to see the people you named in Photos.</p>
    {:else if data.access === 'no-access'}
      <h1>Uuli can't see your Photos yet.</h1>
      <p>
        Full Disk Access is needed to read who you named in Photos. Open System Settings, then
        Privacy &amp; Security, then Full Disk Access, and switch Uuli on.
      </p>
    {:else if data.access === 'no-library'}
      <h1>There is no Photos library on this {w.computer}.</h1>
      <p>Uuli found no library to read.</p>
    {:else}
      <h1>No one is named in Photos yet.</h1>
      <p>
        Open Photos and choose People &amp; Pets in the sidebar. Pick a face, choose Add Name, and
        type who it is. Name the people you care about, then come back.
      </p>
    {/if}
    <p>{PEOPLE_FROM}</p>
    {#if onretry}
      <button type="button" class="again pressable" onclick={onretry}>Look again</button>
    {/if}
  </main>
{:else}
  <main class="people">
    <section class="stage" aria-label="Your people, around you">
      <Constellation
        people={others}
        {face}
        {selected}
        hub={HUB}
        onselect={(id) => pick(id, true)}
      />
      <div class="seat grid place-items-center" aria-hidden="true">
        <Logo class="w-1/2" label="" />
      </div>
      <ul class="legend" aria-hidden="true">
        <li><span class="key size"></span>Larger: in more of your photos</li>
        <li><span class="key line"></span>Photographed together</li>
        <li><span class="key ring"></span>You said who they are</li>
      </ul>
    </section>

    <section class="panel" aria-labelledby="pp-title">
      <header>
        <p class="rv-eyebrow">Your people</p>
        <h1 id="pp-title">{peopleLine(others.length)}</h1>
        <p class="lede">
          Say who each one is to you, so Uuli knows who is in your world.
          <span class="count">{known} of {others.length} told</span>
        </p>
        <p class="lede">{PEOPLE_FROM}</p>
      </header>

      <ul class="list">
        {#each people as person, i (person.id)}
          {const open = $derived(selected === person.id)}
          {const circle = $derived(circleOf(person.relationship))}
          {const years = $derived(yearsLabel(person))}
          <!-- With names shared the AI reads their name, which the row already shows. -->
          {const aiReads = $derived(
            !person.relationship && person.label && person.label !== person.name
              ? person.label
              : null
          )}
          <li class={{ open: open }} bind:this={rows[i]}>
            <button
              type="button"
              class="who"
              aria-expanded={open}
              aria-controls="pp-about-{i}"
              onclick={() => pick(open ? null : person.id)}
              onkeydown={(event) => walk(event, i)}
            >
              <span
                class={['thumb', { known: !!circle }]}
                style:--band={circle ? `var(--color-band-${CIRCLE_BAND[circle] + 1})` : undefined}
              >
                <Face src={face(person)} name={person.name} />
              </span>
              <span class="id">
                <span class="name">{person.name}</span>
                <span class="meta">
                  {photosLabel(person.photos)}{years ? `, ${years}` : ''}{aiReads
                    ? `, your AI knows them as ${aiReads}`
                    : ''}
                </span>
              </span>
              {#if person.relationship && circle}
                <span class="is" style:--band="var(--color-band-{CIRCLE_BAND[circle] + 1})">
                  {RELATION_LABEL[person.relationship]}
                </span>
              {:else if person.relationship === 'me'}
                <span class="is">{RELATION_LABEL.me}</span>
              {:else}
                <span class="ask">Who is this?</span>
              {/if}
            </button>
            {#if open}
              <div
                class="about"
                id="pp-about-{i}"
                role="group"
                aria-label="Who {person.name} is to you"
              >
                <div class="chips">
                  {#each RELATIONSHIPS as r (r)}
                    {const c = $derived(circleOf(r))}
                    <button
                      type="button"
                      class="chip pressable"
                      aria-pressed={person.relationship === r}
                      style:--band="var(--color-band-{(c ? CIRCLE_BAND[c] : 0) + 1})"
                      onclick={() => relate(person, r)}
                    >
                      {RELATION_LABEL[r]}
                    </button>
                  {/each}
                </div>
                <input
                  type="text"
                  class="note"
                  maxlength="200"
                  placeholder="Anything Uuli should know"
                  aria-label="Anything Uuli should know about {person.name}"
                  value={person.note ?? ''}
                  onblur={(event) => note(person, event.currentTarget.value)}
                  onkeydown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              </div>
            {/if}
          </li>
        {/each}
      </ul>

      <div class="share">
        <Toggle
          bind:checked={shareNames}
          label="Let my AI know their names"
          onchange={(on) => onshare?.(on)}
        />
        <div>
          <p class="switch">Let my AI know their names</p>
          <p class="why">
            <span class={{ now: !shareNames }}>Off, it hears "your partner, in {example}".</span>
            <span class={{ now: shareNames }}>On, it hears the name too.</span>
          </p>
        </div>
      </div>
      <p class="sr" aria-live="polite">{said}</p>
    </section>
  </main>
{/if}

<style>
  .people {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(21rem, 26.5rem);
    gap: clamp(0.75rem, 2vw, 2rem);
    block-size: 100%;
    box-sizing: border-box;
    padding: 3.5rem clamp(1rem, 2.5vw, 2.5rem) 1.25rem;
  }

  .stage {
    position: relative;
    min-inline-size: 0;
    min-block-size: 0;
  }
  /* The owner sits at the centre of the constellation. */
  .seat {
    position: absolute;
    inset-block-start: calc(50% - 7.5rem);
    inset-inline-start: calc(50% - 7.5rem);
    inline-size: 15rem;
    block-size: 15rem;
    pointer-events: none;
  }

  .legend {
    position: absolute;
    inset-block-end: 0;
    inset-inline-start: 0.25rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem 1.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    color: var(--color-content-muted);
    pointer-events: none;
  }
  .legend li {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
  }
  .key {
    display: inline-block;
    flex: none;
  }
  .key.size {
    inline-size: 0.7rem;
    block-size: 0.7rem;
    border-radius: 999px;
    border: 1.5px solid var(--color-content-muted);
  }
  .key.line {
    inline-size: 1.1rem;
    block-size: 2px;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--color-band-1), var(--color-band-3));
  }
  .key.ring {
    inline-size: 0.7rem;
    block-size: 0.7rem;
    border-radius: 999px;
    border: 1.5px solid var(--color-band-3);
    box-shadow: 0 0 0.5rem color-mix(in oklab, var(--color-band-3) 70%, transparent);
  }

  .panel {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-block-size: 0;
  }
  header {
    padding-inline: 0.35rem;
  }
  header p {
    margin: 0;
  }
  h1 {
    margin: 0.3rem 0 0.35rem;
    font-size: var(--text-level-2);
    line-height: 1.12;
    font-weight: 800;
    letter-spacing: -0.03em;
    text-wrap: balance;
  }
  .lede {
    font-size: var(--text-level-5);
    line-height: 1.45;
    color: var(--color-content-secondary);
    text-wrap: pretty;
  }
  .count {
    color: var(--color-content-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .count::before {
    content: '';
    display: inline-block;
    inline-size: 3px;
    block-size: 3px;
    margin-inline: 0.35rem 0.5rem;
    border-radius: 999px;
    background: currentColor;
    vertical-align: middle;
  }

  .list {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.15rem;
    min-block-size: 0;
    margin: 0;
    padding: 0.15rem;
    list-style: none;
    /* The window never scrolls, so a long list scrolls here. */
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--color-border-subtle) transparent;
  }
  .list li {
    flex: none;
    border-radius: var(--radius-12);
    border: 1px solid transparent;
    transition:
      background-color var(--motion-base) ease-out,
      border-color var(--motion-base) ease-out;
  }
  .list li.open {
    border-color: var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
  }
  button {
    font: inherit;
    cursor: pointer;
  }
  .who {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    inline-size: 100%;
    padding: 0.3rem 0.6rem 0.3rem 0.35rem;
    border: 0;
    border-radius: var(--radius-12);
    background: none;
    color: var(--color-content-primary);
    text-align: start;
    transition: background-color var(--motion-fast) ease-out;
  }
  .who:hover {
    background: color-mix(in oklab, var(--color-content-primary) 6%, transparent);
  }
  .thumb {
    position: relative;
    flex: none;
    inline-size: 2.1rem;
    block-size: 2.1rem;
    border-radius: 999px;
    box-shadow: 0 0 0 1.5px color-mix(in oklab, var(--color-content-primary) 18%, transparent);
    transition: box-shadow var(--motion-slow) ease-out;
  }
  .thumb.known {
    box-shadow:
      0 0 0 1.5px var(--band),
      0 0 0.8rem -0.1rem color-mix(in oklab, var(--band) 80%, transparent);
  }
  .id {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-inline-size: 0;
  }
  .name {
    overflow: hidden;
    font-size: var(--text-level-5);
    line-height: 1.25;
    font-weight: 700;
    letter-spacing: -0.01em;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    color: var(--color-content-muted);
    font-variant-numeric: tabular-nums;
  }
  .is,
  .ask {
    flex: none;
    font-size: var(--text-level-6);
    line-height: var(--text-level-6--line-height);
    font-weight: 600;
  }
  .is {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--color-content-primary);
  }
  .is::before {
    content: '';
    inline-size: 0.4rem;
    block-size: 0.4rem;
    border-radius: 999px;
    background: var(--band);
    box-shadow: 0 0 0.5rem var(--band);
  }
  .ask {
    color: var(--color-content-muted);
  }
  .who:hover .ask,
  .open .ask {
    color: var(--color-content-secondary);
  }

  .about {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    padding: 0.3rem 0.6rem 0.65rem;
    animation: uuli-rise var(--motion-slow) var(--ease-out-soft) both;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
  .chip {
    block-size: 1.8rem;
    padding-inline: 0.7rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-sunken) 55%, transparent);
    color: var(--color-content-secondary);
    font-size: var(--text-level-6);
    font-weight: 600;
    transition:
      border-color var(--motion-fast) ease-out,
      color var(--motion-fast) ease-out,
      background-color var(--motion-fast) ease-out,
      box-shadow var(--motion-base) ease-out;
  }
  .chip:hover {
    border-color: var(--color-border-control);
    color: var(--color-content-primary);
  }
  .chip[aria-pressed='true'] {
    border-color: var(--band);
    background: color-mix(in oklab, var(--band) 16%, transparent);
    color: var(--color-content-primary);
    box-shadow: 0 0 0.9rem -0.25rem color-mix(in oklab, var(--band) 80%, transparent);
  }
  .note {
    block-size: 2.1rem;
    padding-inline: 0.75rem;
    border-radius: var(--radius-8);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-sunken) 60%, transparent);
    color: var(--color-content-primary);
    font: inherit;
    font-size: var(--text-level-5);
    user-select: text;
    -webkit-user-select: text;
  }
  .note::placeholder {
    color: var(--color-content-muted);
  }
  .note:hover {
    border-color: var(--color-border-control);
  }

  .share {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    padding: 0.7rem 0.9rem;
    border-radius: var(--radius-16);
    border: 1px solid var(--color-border-subtle);
    background: color-mix(in oklab, var(--color-surface-card) 82%, transparent);
  }
  .share p {
    margin: 0;
  }
  .switch {
    font-size: var(--text-level-5);
    line-height: 1.3;
    font-weight: 700;
  }
  .why {
    margin-block-start: 0.15rem;
    font-size: var(--text-level-6);
    line-height: 1.4;
    color: var(--color-content-muted);
  }
  .why .now {
    color: var(--color-content-secondary);
  }

  :is(.who, .chip, .note, .again):focus-visible {
    outline: 2px solid var(--color-focus-ring);
    outline-offset: 2px;
  }

  .sr {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* Nothing to show yet: the mark and the next step, in plain words. */
  .none {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    block-size: 100%;
    box-sizing: border-box;
    padding: 4rem 1.5rem 3rem;
    text-align: center;
  }
  .none .seat {
    position: relative;
    inset: auto;
    margin-block-end: 2rem;
  }
  .none h1 {
    margin: 0.5rem 0 0.75rem;
    font-size: var(--text-level-2);
  }
  .none p:not(.rv-eyebrow) {
    max-inline-size: 34rem;
    margin: 0;
    font-size: var(--text-level-4);
    line-height: 1.5;
    color: var(--color-content-secondary);
    text-wrap: pretty;
  }
  .again {
    block-size: 2.75rem;
    margin-block-start: 1.75rem;
    padding-inline: 1.4rem;
    border-radius: 999px;
    border: 1px solid var(--color-border-control);
    background: color-mix(in oklab, var(--color-surface-card) 60%, transparent);
    color: var(--color-action-secondary-label);
    font-size: var(--text-level-5);
    font-weight: 700;
  }
  .again:hover {
    border-color: var(--color-border-strong);
  }

  /* A narrow window: the list goes under the constellation. */
  @media (max-width: 54rem) {
    .people {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(16rem, 1fr) minmax(0, 1.2fr);
      /* Room for the names under the lowest faces, so the heading does not sit on them. */
      row-gap: 2.25rem;
    }
    .legend {
      display: none;
    }
  }
</style>
