<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  // The card of urgent steps after acting on a scam, under the answer that made it: the AI's own
  // steps, in its words. A step already in Tasks says so, by its item's id as the item stands
  // now; any other has Add, which puts it on the list for today with Undo (`/api/scam-steps`). A
  // card a later answer replaced says so and shows no Add.
  // Decision: docs/decisions/2026-12-09_the-scam-card-is-the-ais-own-steps.md.
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import type { ScamFollowUp } from './scam-steps.ts';

  import { noteCard } from './store.svelte.ts';
  let { offer, chat, line }: { offer: ScamFollowUp; chat: string; line: string } = $props();

  type ItemState = 'open' | 'done' | 'gone';
  /** The items Add made on this page, by the step's place on the card. */
  let added = $state<Record<number, string>>({});
  /** Each step's list item: the one Add made here, else the one the card kept. */
  const itemOf = (i: number): string | null => added[i] ?? offer.steps[i]?.item ?? null;
  /** Where each item stands now, by id, read from the list. */
  let states = $state<Record<string, ItemState>>({});
  /** The Undo of each step added on this page, by its place on the card. */
  let undos = $state<Record<number, string>>({});
  let busy = $state(-1);
  let dismissed = $state(false);

  /** Reads where the card's items stand now. A step whose item is gone shows Add again. */
  async function readStates() {
    const ids = offer.steps.map((_, i) => itemOf(i)).filter((id): id is string => !!id);
    if (!ids.length) return;
    try {
      const r = await get<{ items: Record<string, ItemState> }>(
        `/api/scam-steps?items=${encodeURIComponent(ids.join(','))}`
      );
      states = r.items;
    } catch {
      // Unread: each step with an item shows as on the list, as the card kept it.
    }
  }

  onMount(() => void readStates());

  /** A step's item when it is on the list now, open or done; null when it shows Add. */
  const onList = (i: number): ItemState | null => {
    const id = itemOf(i);
    if (!id) return null;
    const s = states[id] ?? 'open';
    return s === 'gone' ? null : s;
  };

  async function add(i: number) {
    busy = i;
    try {
      const r = await send<{ ok: boolean; id?: string; undo?: string | null }>(
        '/api/scam-steps',
        'POST',
        { text: offer.steps[i].text }
      );
      if (!r.ok || !r.id) throw new Error('not added');
      added[i] = r.id;
      states[r.id] = 'open';
      if (r.undo) undos[i] = r.undo;
      await noteCard(chat, line, 'stepAdded', i);
    } catch {
      toast("Couldn't add that to your list. Try again.");
    } finally {
      busy = -1;
    }
  }

  async function undo(i: number) {
    const handle = undos[i];
    const id = itemOf(i);
    if (!handle || !id) return;
    busy = i;
    try {
      const r = await send<{ ok: boolean }>('/api/undo', 'POST', { undo: handle });
      if (!r.ok) throw new Error('nothing put back');
      delete undos[i];
      states[id] = 'gone';
      await noteCard(chat, line, 'stepRemoved', i);
    } catch {
      toast("Couldn't take that back. You can clear it in Tasks.");
    } finally {
      busy = -1;
    }
  }
</script>

{#if offer.replaced}
  <p class="text-content-muted text-caption">These steps were updated below.</p>
{:else if !dismissed}
  <ActionCard
    busy={busy !== -1}
    icon="shield"
    label="Defender"
    title="Steps to take today"
    meta="Choose which steps to add to your list."
  >
    <ul class="flex flex-col gap-1">
      {#each offer.steps as step, i (i)}
        {const state = $derived(onList(i))}
        <li class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span class="text-small text-content-secondary me-1">{step.text}</span>
          {#if state}
            <span class="text-content-muted text-caption" aria-live="polite">
              {state === 'done' ? 'Done on your list' : 'On your list'}
            </span>
            {#if undos[i] && state === 'open'}
              <Button
                size="sm"
                variant="quiet"
                type="button"
                disabled={busy !== -1}
                onclick={() => void undo(i)}
              >
                <Icon name="undo" size={14} /> Undo
              </Button>
            {/if}
          {:else}
            <Button
              size="sm"
              variant="secondary"
              type="button"
              disabled={busy !== -1}
              aria-label="Add to your list: {step.text}"
              onclick={() => void add(i)}
            >
              <Icon name="plus" size={14} /> Add
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
    <div class="action-footer">
      <Button
        size="sm"
        variant="quiet"
        disabled={busy !== -1}
        onclick={() => {
          dismissed = true;
          void noteCard(chat, line, 'stepsDismissed');
        }}
      >
        Dismiss
      </Button>
    </div>
  </ActionCard>
{/if}
