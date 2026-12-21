<script lang="ts">
  // What one of the user's rules does, in the lines the server writes from the stored rule
  // (`effectOf`): who it is kept from and who may still know, with Change who; then the words
  // written in its place and the details that may still be said, with Change, which also changes
  // its topic. The last change has Undo. Nothing is kept from the user's own AI: it applies the
  // rule to what it writes for someone.
  // Used under a chat answer (`lib/chats/RuleMade.svelte`), in Settings, Your rules, and for
  // Memory's Keep private. docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
  import type { Guardrail, ReaderGroup, RuleEffect } from '@uuli/contract';
  import { api } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  type Rule = Guardrail & { effect?: RuleEffect };
  type Answers = Pick<Guardrail, 'phrase' | 'people' | 'except' | 'groups' | 'standIn' | 'maySay'>;

  let {
    rule = $bindable(),
    onsaved,
    disabled = false
  }: {
    rule: Rule;
    /** The rule was taken back: the lines show, the switches do not. */
    onsaved?: (undo: boolean) => void;
    disabled?: boolean;
  } = $props();

  /** The groups a rule can keep a thing from, a box each. */
  const GROUPS: { key: ReaderGroup; label: string }[] = [
    { key: 'work', label: 'Work people' },
    { key: 'family', label: 'Family' },
    { key: 'clients', label: 'Clients' },
    { key: 'friends', label: 'Friends' },
    { key: 'anyone I write to', label: 'Anything written for someone else' }
  ];

  let busy = $state(false);
  let changing = $state(false);
  let adding = $state('');
  let excepting = $state('');
  let wording = $state(false);
  let topic = $state('');
  let standIn = $state('');
  let maySay = $state('');
  /** The answers before the last change, for its Undo. */
  let last = $state<Answers | null>(null);

  const answersNow = (): Answers => ({
    phrase: rule.phrase,
    people: [...(rule.people ?? [])],
    except: [...(rule.except ?? [])],
    groups: [...(rule.groups ?? [])],
    standIn: rule.standIn ?? '',
    maySay: [...(rule.maySay ?? [])]
  });

  /** Opens its topic, the words for its place and what may be said, filled as they stand. */
  function openWords() {
    topic = rule.phrase;
    standIn = rule.standIn ?? '';
    maySay = (rule.maySay ?? []).join(', ');
    wording = !wording;
  }
  function saveWords() {
    wording = false;
    void save({
      ...answersNow(),
      phrase: topic.trim() || rule.phrase,
      standIn: standIn.trim().slice(0, 80),
      maySay: maySay
        .split(',')
        .map((w) => w.trim())
        .filter(Boolean)
    });
  }

  /** Saves the answers given; the lines come back from the server, written from the rule. */
  async function save(next: Answers, undo = false) {
    busy = true;
    const was = answersNow();
    try {
      const r = await api.saveGuardrail({ id: rule.id, ...next });
      if (r.guardrail) rule = r.guardrail as Rule;
      last = undo ? null : was;
      onsaved?.(undo);
    } catch {
      toast("Couldn't change that rule. Try again, or change it in Settings, Your rules.");
    } finally {
      busy = false;
    }
  }

  function flipGroup(key: ReaderGroup, on: boolean) {
    const now = (rule.groups ?? []).filter((g) => g !== key);
    void save({ ...answersNow(), groups: on ? [...now, key] : now });
  }
  function addPerson() {
    const said = adding.trim().slice(0, 60);
    adding = '';
    if (!said || (rule.people ?? []).some((p) => p.toLowerCase() === said.toLowerCase())) return;
    void save({
      ...answersNow(),
      people: [...(rule.people ?? []), said],
      except: (rule.except ?? []).filter((e) => e.toLowerCase() !== said.toLowerCase())
    });
  }
  function addExcept() {
    const said = excepting.trim().slice(0, 60);
    excepting = '';
    if (!said || (rule.except ?? []).some((e) => e.toLowerCase() === said.toLowerCase())) return;
    void save({
      ...answersNow(),
      except: [...(rule.except ?? []), said],
      people: (rule.people ?? []).filter((p) => p.toLowerCase() !== said.toLowerCase())
    });
  }
  const dropPerson = (p: string) =>
    save({ ...answersNow(), people: (rule.people ?? []).filter((x) => x !== p) });
  const dropExcept = (e: string) =>
    save({ ...answersNow(), except: (rule.except ?? []).filter((x) => x !== e) });

  const fixed = $derived(disabled);

  const BUTTON =
    'text-content-muted hover:text-content-primary hover:bg-surface-card-hover text-small pressable flex h-7 items-center gap-1.5 rounded-8 px-2 font-medium';
  const CHIP =
    'bg-surface-inset text-content-secondary text-small flex h-7 items-center gap-1 rounded-full ps-2.5 pe-1';
  const X =
    'text-content-muted hover:text-content-primary hover:bg-surface-card-hover pressable flex size-5 items-center justify-center rounded-full';
  const FIELD =
    'bg-surface-card border-border-subtle text-small text-content-primary h-7 w-40 rounded-8 border px-2';
</script>

{#if busy}<span role="status" class="text-caption text-content-secondary">Saving…</span>{/if}
{#if rule.effect}
  <div class="flex flex-col gap-0.5" aria-live="polite">
    <div class="flex flex-wrap items-center gap-x-1">
      <p class="text-content-secondary text-small me-1">{rule.effect.people}</p>
      {#if !fixed}
        <button
          type="button"
          class={BUTTON}
          aria-expanded={changing}
          onclick={() => (changing = !changing)}
        >
          <Icon name="pencil" size={14} /> Change who
        </button>
      {/if}
    </div>
    {#if changing && !fixed}
      <div class="flex flex-col gap-1.5 ps-1 pb-1">
        <fieldset class="flex flex-wrap gap-x-3 gap-y-1">
          <legend class="sr-only">Groups "{rule.phrase}" is kept from</legend>
          {#each GROUPS as g (g.key)}
            <label class="text-content-secondary text-small flex items-center gap-1.5">
              <input
                type="checkbox"
                class="size-3.5 accent-(--color-accent)"
                checked={(rule.groups ?? []).includes(g.key)}
                disabled={busy}
                onchange={(e) => flipGroup(g.key, e.currentTarget.checked)}
              />
              {g.label}
            </label>
          {/each}
        </fieldset>
        <div
          class="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Kept from by name"
        >
          {#each rule.people ?? [] as p (p)}
            <span class={CHIP}>
              {p}
              <button
                type="button"
                class={X}
                disabled={busy}
                aria-label="Stop keeping it from {p}"
                onclick={() => void dropPerson(p)}
              >
                <Icon name="x" size={12} />
              </button>
            </span>
          {/each}
          <form
            class="flex items-center"
            onsubmit={(e) => {
              e.preventDefault();
              addPerson();
            }}
          >
            <input
              class={FIELD}
              placeholder="Keep it from a name"
              aria-label="Keep it from someone by name"
              bind:value={adding}
              disabled={busy}
            />
          </form>
        </div>
        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="May still know">
          {#each rule.except ?? [] as e (e)}
            <span class={CHIP}>
              {e} may know
              <button
                type="button"
                class={X}
                disabled={busy}
                aria-label="{e} may no longer know"
                onclick={() => void dropExcept(e)}
              >
                <Icon name="x" size={12} />
              </button>
            </span>
          {/each}
          <form
            class="flex items-center"
            onsubmit={(e) => {
              e.preventDefault();
              addExcept();
            }}
          >
            <input
              class={FIELD}
              placeholder="Someone who may know"
              aria-label="Someone who may still know"
              bind:value={excepting}
              disabled={busy}
            />
          </form>
        </div>
      </div>
    {/if}
    <div class="flex flex-wrap items-center gap-x-1">
      {#if rule.effect.standIn}
        <p class="text-content-secondary text-small me-1">{rule.effect.standIn}</p>
      {/if}
      {#if rule.effect.maySay}
        <p class="text-content-secondary text-small me-1">{rule.effect.maySay}</p>
      {/if}
      {#if !fixed}
        <button type="button" class={BUTTON} aria-expanded={wording} onclick={openWords}>
          <Icon name="pencil" size={14} />
          {rule.effect.standIn || rule.effect.maySay ? 'Change' : 'Topic and words for its place'}
        </button>
      {/if}
    </div>
    {#if wording && !fixed}
      <form
        class="flex flex-wrap items-center gap-1.5 ps-1 pb-1"
        onsubmit={(e) => {
          e.preventDefault();
          saveWords();
        }}
      >
        <input
          class={FIELD}
          placeholder="The topic"
          aria-label="The topic, in your own words"
          bind:value={topic}
          disabled={busy}
        />
        <input
          class={FIELD}
          placeholder="Words in its place"
          aria-label="Words written in its place"
          bind:value={standIn}
          disabled={busy}
        />
        <input
          class={FIELD}
          placeholder="May still say, such as a date"
          aria-label="Details that may still be said, separated by commas"
          bind:value={maySay}
          disabled={busy}
        />
        <button type="submit" class={BUTTON} disabled={busy}>
          <Icon name="check" size={14} /> Save
        </button>
      </form>
    {/if}
    {#if last && !fixed}
      <div>
        <button
          type="button"
          class={BUTTON}
          disabled={busy}
          onclick={() => last && void save(last, true)}
        >
          <Icon name="undo" size={14} /> Undo that change
        </button>
      </div>
    {/if}
  </div>
{/if}
