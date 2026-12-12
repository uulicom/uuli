<script lang="ts">
  import '#lib/reveal/reveal.css';
  import { fixtureFace, fixturePeople } from '#lib/people/fixture.ts';
  import PeopleView from '#lib/people/PeopleView.svelte';
  import type { PeopleData } from '#lib/people/types.ts';

  /**
   * "Your people" on a made-up person's people, for designing and checking the
   * page without anyone's real family. Every name is invented and every face
   * is drawn from dots. Nothing here is saved.
   *
   *   /dev/people                  ten people, nobody told apart yet
   *   /dev/people?known=1          the same, with most of them told apart
   *   /dev/people?n=24             a crowd
   *   /dev/people?select=mara      opens with one person picked
   *   /dev/people?state=empty      nobody named (also `no-access`, `no-library`)
   *   /dev/people?faces=0          as it is when no face could be cropped: initials
   *   /dev/people?chrome=0         without this page's own strip, for screenshots
   */
  const query = new URLSearchParams(window.location.search);
  const chrome = query.get('chrome') !== '0';
  const state_ = query.get('state');
  const data: PeopleData =
    state_ === 'no-access' || state_ === 'no-library'
      ? { access: state_, people: [], shareNames: false }
      : state_ === 'empty'
        ? { access: 'ok', people: [], shareNames: false }
        : fixturePeople(Number(query.get('n')) || undefined, query.get('known') === '1');
  const face = query.get('faces') === '0' ? () => null : fixtureFace;

  let last = $state('');
</script>

<PeopleView
  {data}
  {face}
  select={query.get('select') ?? undefined}
  onsave={(id, patch) => (last = `onsave("${id}", ${JSON.stringify(patch)})`)}
  onshare={(on) => (last = `onshare(${on})`)}
  onretry={() => (last = 'onretry')}
/>

{#if chrome}
  <nav class="dev" aria-label="Development">
    <a href="?" data-sveltekit-reload>fresh</a>
    <a href="?known=1" data-sveltekit-reload>known</a>
    <a href="?n=24&known=1" data-sveltekit-reload>24</a>
    <a href="?faces=0" data-sveltekit-reload>initials</a>
    <a href="?state=empty" data-sveltekit-reload>empty</a>
    <a href="?state=no-access" data-sveltekit-reload>no access</a>
    <a href="?state=no-library" data-sveltekit-reload>no library</a>
    {#if last}<output>{last}</output>{/if}
  </nav>
{/if}

<style>
  .dev {
    position: fixed;
    inset-block-end: 0.3rem;
    inset-inline-end: 0.6rem;
    z-index: 60;
    display: flex;
    align-items: center;
    gap: 0.3rem;
    font-size: var(--text-level-7);
    color: var(--color-content-muted);
    opacity: 0.6;
  }
  .dev:hover,
  .dev:focus-within {
    opacity: 1;
  }
  .dev a {
    padding: 0.15rem 0.4rem;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-4);
    color: inherit;
    text-decoration: none;
  }
  .dev a:hover {
    color: var(--color-content-primary);
  }
  .dev output {
    color: var(--color-status-success-label);
  }
</style>
