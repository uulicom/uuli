<script lang="ts">
  import AiKnowsNames from '#lib/settings/AiKnowsNames.svelte';
  import PhotosChoice from '#lib/people/PhotosChoice.svelte';
  let savingPhotos = $state(false);
  let cached = $state(false);
  async function removePreviews() {
    savingPhotos = true;
    try {
      const done = await runSave(() => post({ deletePreviews: true }), toast);
      if (done) {
        cached = false;
        toast('Face previews deleted. Your photos are unchanged.');
      }
    } finally {
      savingPhotos = false;
    }
  }
  async function allowPhotos(photos: boolean) {
    savingPhotos = true;
    try {
      await runSave(() => post({ photos }), toast);
      await read();
    } finally {
      savingPhotos = false;
    }
  }
  import { onMount } from 'svelte';
  import '#lib/reveal/reveal.css';
  import PeopleView from '#lib/people/PeopleView.svelte';
  import { send } from '#lib/api.ts';
  import { answerSame, type SamePair, type SamePerson } from '#lib/people/same.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Page from '#lib/ui/Page.svelte';
  import {
    liveFace,
    type PeopleData,
    type Relationship,
    type UnsurePerson
  } from '#lib/people/types.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * Your people: the people you named in Photos, read on this Mac, what you tell Uuli of each,
   * and people from your messages who may be one person.
   */
  let data = $state<PeopleData | null>(null);
  let load = $state(0);
  let face = $state<typeof liveFace>(liveFace);
  /** People from your messages who share a name, for you to say whether they are one person. */
  let same = $state<SamePair[]>([]);
  let answering = $state<string | null>(null);
  /** People this page and what you told Uuli disagree about: Uuli names no role until you pick. */
  let unsure = $state<UnsurePerson[]>([]);

  // Development only: `/people?fixture=1` shows invented people (the same ones `/dev/people`
  // shows), so the screen can be designed and screenshotted without anyone's real Photos.
  const pretend = import.meta.env.DEV && new URLSearchParams(location.search).has('fixture');
  /** Photos is read only on the Mac; elsewhere the screen says why instead of an empty list. */
  const off = pretend ? undefined : platform.why('people');

  type Fetched = PeopleData & { cached?: boolean; same: SamePair[]; unsure?: UnsurePerson[] };

  async function fetchPeople(): Promise<Fetched | null> {
    const r = await fetch('/api/people');
    return r.ok ? ((await r.json()) as Fetched) : null;
  }

  async function read() {
    if (pretend) {
      // Loaded only when asked for, so the invented people never ship in the built app's page.
      const fixture = await import('#lib/people/fixture.ts');
      face = fixture.fixtureFace;
      data = fixture.fixturePeople(undefined, true);
      load += 1;
      return;
    }
    // Fetched off the Mac too: the "Same person?" pairs come from messages, not Photos.
    const got = await fetchPeople();
    data = got ?? { access: 'off', people: [], shareNames: false };
    cached = got?.cached === true;
    same = got?.same ?? [];
    unsure = got?.unsure ?? [];
    load += 1;
  }
  onMount(read);

  /** Only the pairs again, so an answer does not draw the people view afresh. */
  async function readSame() {
    same = (await fetchPeople())?.same ?? same;
  }

  /**
   * Throws on a refused answer, so a refused relationship, note or share says so instead of doing
   * nothing.
   */
  const post = <T = { ok: boolean },>(body: object) => send<T>('/api/people', 'POST', body);

  function save(id: string, patch: { relationship?: Relationship | null; note?: string }) {
    if (!pretend) void runSave(() => post({ id, ...patch }), toast);
  }

  async function answer(pair: SamePair, yes: boolean) {
    answering = pair.a.id + pair.b.id;
    const said = await answerSame(pair, yes, toast);
    await readSame();
    answering = null;
    const undo = said?.undo;
    if (said)
      toast(
        said.line,
        undo &&
          (async () => {
            await undo();
            await readSame();
          })
      );
  }

  const side = (p: SamePerson) => (p.where ? `${p.name} in ${p.where}` : p.name);

  /** Your pick of the two words: the people view is read again, so the page shows the word kept. */
  async function keep(person: UnsurePerson, which: 'told' | 'page') {
    answering = person.id;
    try {
      await post({ id: person.id, keep: which });
      await read();
    } catch {
      toast('Uuli could not save that. Try again.');
    } finally {
      answering = null;
    }
  }
</script>

<div class="flex h-full flex-col">
  {#if same.length}
    <section
      class="card mx-[clamp(1rem,2.5vw,2.5rem)] mt-11 flex flex-col gap-3 px-4 py-3.5"
      aria-labelledby="same-title"
    >
      <h2 id="same-title" class="text-body font-sans font-semibold">Same person?</h2>
      <p class="text-content-muted text-small">
        Uuli thinks these may be one person. Same person links them.
      </p>
      <ul class="flex flex-col gap-3">
        {#each same as pair (pair.a.id + pair.b.id)}
          <li class="flex flex-wrap items-center gap-3">
            <p class="text-content-secondary text-body min-w-0 flex-1">
              {side(pair.a)} and {side(pair.b)}
            </p>
            <Button
              size="sm"
              variant="secondary"
              busy={answering === pair.a.id + pair.b.id}
              onclick={() => answer(pair, true)}
            >
              Same person
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={answering === pair.a.id + pair.b.id}
              onclick={() => answer(pair, false)}
            >
              Not the same
            </Button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if unsure.length}
    <section
      class="card mx-[clamp(1rem,2.5vw,2.5rem)] mt-11 flex flex-col gap-3 px-4 py-3.5"
      aria-labelledby="unsure-title"
    >
      <h2 id="unsure-title" class="text-body font-sans font-semibold">Which is right?</h2>
      <p class="text-content-muted text-small">
        This page and what you told Uuli say different things. Uuli names neither until you pick.
      </p>
      <ul class="flex flex-col gap-3">
        {#each unsure as person (person.id)}
          <li class="flex flex-wrap items-center gap-3">
            <p class="text-content-secondary text-body min-w-0 flex-1">
              {person.name}: you told Uuli your {person.told}; this page says {person.page}.
            </p>
            <Button
              size="sm"
              variant="secondary"
              busy={answering === person.id}
              onclick={() => keep(person, 'told')}
            >
              Your {person.told}
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={answering === person.id}
              onclick={() => keep(person, 'page')}
            >
              Your {person.page}
            </Button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if !off && data && !pretend}<div class="mx-auto w-full max-w-[40rem] px-4">
      <PhotosChoice
        enabled={data.access !== 'off'}
        disabled={savingPhotos}
        onchange={allowPhotos}
      />
      {#if data.access === 'off' && cached}
        <div class="card flex flex-wrap items-center gap-3 px-4 py-3">
          <p class="text-small text-content-secondary min-w-0 flex-1 basis-52">
            Photos access is off. Delete saved face previews from Uuli? Your originals, notes and
            earlier summaries stay.
          </p>
          <Button size="sm" variant="secondary" disabled={savingPhotos} onclick={removePreviews}>
            Delete previews
          </Button>
        </div>
      {/if}
    </div>{/if}
  <div class="min-h-0 flex-1">
    {#if off && platform.os === 'linux'}
      <Page
        title="Your people"
        lede="Choose how Uuli describes people when it shares information with your AI."
      >
        <AiKnowsNames />
        <div class="text-body text-content-secondary">
          <h2 class="text-heading text-content-primary mb-1 font-semibold">Photo library</h2>
          Uuli can’t read named faces or show photo previews on Linux.
          <a class="text-accent-label underline underline-offset-2" href="/matters">
            Review what you’ve told Uuli
          </a>
        </div>
      </Page>
    {:else if off}
      <Page
        title="Your people"
        lede="{off}. Uuli can’t read the names you give people in your photo library."
      />
    {:else if data}
      {#key load}
        <PeopleView
          {data}
          {face}
          onsave={save}
          onshare={(on) => !pretend && void runSave(() => post({ shareNames: on }), toast)}
          onretry={read}
        />
      {/key}
    {/if}
  </div>
</div>
