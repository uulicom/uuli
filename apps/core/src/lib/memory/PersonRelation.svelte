<script lang="ts">
  import { PRIVATE_ITEM } from '#lib/keepers/types.ts';
  import { saySlot, undoTruth } from '#lib/truth/fix.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * Who one person is to the user, on Memory's card for them: the user's own word, or what the
   * reveal read from their words, with the words it read it from. A reading stays a guess until
   * "Yes, that's right" is pressed, which keeps it as the user's own word, by the person's id.
   * Undo takes the yes back. A relation a covering rule names shows as "Private item" until it is
   * clicked. docs/decisions/2026-12-08_who-someone-is-read-from-their-words.md,
   * docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
   */
  let { id, onsaved }: { id: string; onsaved?: () => void } = $props();

  type Held = {
    relation: string | null;
    mine?: boolean;
    subject?: string;
    said?: string;
    covered?: true;
  };
  let held = $state<Held | null>(null);
  /** The covered relation was clicked open. */
  let unveiled = $state(false);
  let busy = $state(false);
  let change = $state<number | null>(null);

  $effect(() => {
    const person = id;
    let stale = false;
    held = null;
    change = null;
    unveiled = false;
    fetch(`/api/people/relation?id=${encodeURIComponent(person)}`)
      .then((r) => (r.ok ? (r.json() as Promise<Held>) : null))
      .then((h) => {
        if (!stale) held = h;
      })
      .catch(() => {});
    return () => (stale = true);
  });

  async function yes() {
    if (!held?.relation || !held.subject) return;
    busy = true;
    const got = await saySlot(held.subject, 'person.relation', { relation: held.relation });
    busy = false;
    if (!got) return toast('That was not saved. Try again.');
    change = got.change;
    held = { ...held, mine: true };
    onsaved?.();
  }

  async function undo() {
    if (!change) return;
    busy = true;
    const ok = await undoTruth(change);
    busy = false;
    if (!ok) return toast('That did not undo.');
    change = null;
    held = held ? { ...held, mine: false } : held;
    onsaved?.();
  }
</script>

{#if held?.relation && held.covered && !unveiled}
  <button
    type="button"
    class="text-body text-content-secondary pressable self-start text-start"
    aria-label="Show this private item"
    onclick={() => (unveiled = true)}
  >
    {PRIVATE_ITEM}
  </button>
{:else if held?.relation}
  <div class="flex flex-col gap-1">
    <p class="text-body text-content-primary">
      Your {held.relation}{held.mine ? '' : ', Uuli reads'}
    </p>
    {#if !held.mine && held.said}
      <p class="text-content-muted text-small copyable">From their words: "{held.said}"</p>
    {/if}
    {#if change}
      <p class="text-caption text-content-muted">You said this is right</p>
      <Button variant="quiet" size="sm" class="-ms-2.5 self-start" {busy} onclick={undo}>
        Undo
      </Button>
    {:else if !held.mine}
      <Button
        variant="quiet"
        size="sm"
        class="-ms-2.5 self-start"
        {busy}
        onclick={() => void yes()}
      >
        Yes, that's right
      </Button>
    {/if}
  </div>
{/if}
