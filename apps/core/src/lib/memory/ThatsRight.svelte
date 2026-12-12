<script lang="ts">
  import { sayStillRight, targetOf, undoTruth } from '#lib/truth/fix.ts';
  import Button from '#lib/ui/Button.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * "Yes, that's right" on one of Uuli's guesses in Memory, bound to it by id (eval 12: a line
   * asking "Is Hollins Cross Library where you work?" had no way to say yes). A reveal line whose
   * AI said it asks yes or no is answered Yes, so its answer becomes something the user told Uuli
   * (the server knows the question by the line's id); any other line is marked as still right. A
   * guess stays a guess until this is pressed. Undo takes it back.
   */
  let {
    node,
    onsaved
  }: {
    /** The Memory node the card shows. */
    node: string;
    onsaved?: () => void;
  } = $props();

  let busy = $state(false);
  /** What the press did: the told line an answer became, or the change a "still right" made. */
  let done = $state<{ told: string; undo: () => Promise<boolean> } | null>(null);

  async function yes() {
    busy = true;
    try {
      const t = await targetOf({ node });
      if (!t || !('claim' in t)) return toast('Uuli has nothing here to confirm yet.');
      // Answers 404 when the line asks no yes-or-no question: then it is marked still right.
      const r = await fetch('/api/reveal/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ line: t.claim, button: 'yes' })
      }).catch(() => null);
      const j = r?.ok
        ? ((await r.json().catch(() => null)) as { ok?: boolean; id?: string; words?: string })
        : null;
      if (j?.ok && j.id && j.words) {
        const id = j.id;
        done = {
          told: j.words,
          undo: async () =>
            !!(
              await fetch('/api/reveal/answer', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undo: id })
              }).catch(() => null)
            )?.ok
        };
        onsaved?.();
        return;
      }
      const got = await sayStillRight(t.claim, true);
      if (!got) return toast('That was not saved. Try again.');
      const change = got.change;
      done = {
        told: '',
        undo: async () => (change ? undoTruth(change) : true)
      };
      onsaved?.();
    } finally {
      busy = false;
    }
  }

  async function undo() {
    if (!done) return;
    busy = true;
    const ok = await done.undo();
    busy = false;
    if (!ok) return toast('That did not undo.');
    done = null;
    onsaved?.();
  }
</script>

{#if done}
  <div class="flex flex-col gap-1">
    <div class="bg-accent-surface rounded-12 flex flex-col gap-1 px-3 py-2">
      <p class="text-caption text-content-muted">
        {done.told ? 'You answered' : 'You said this is right'}
      </p>
      {#if done.told}<p class="text-body text-content-primary">{done.told}</p>{/if}
    </div>
    <Button variant="quiet" size="sm" class="-ms-2.5 self-start" {busy} onclick={undo}>Undo</Button>
  </div>
{:else}
  <Button variant="quiet" size="sm" class="-ms-2.5 self-start" {busy} onclick={() => void yes()}>
    Yes, that's right
  </Button>
{/if}
