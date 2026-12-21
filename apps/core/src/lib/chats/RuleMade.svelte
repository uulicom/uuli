<script lang="ts">
  import ActionCard from '#lib/chats/ActionCard.svelte';
  // The rules a chat answer made, changed or removed when the user asked, each saying what it does
  // in its lines (who it is kept from and who may still know, the words for its place, what may
  // still be said), each line a switch with Undo (`lib/settings/RuleLines.svelte`), and Undo for
  // the whole change. A change the AI offered waits with "Do it" and "Not now". A draft the AI
  // wrote around a rule says so: "Left out: the topic (kept from the reader)".
  // Decision: docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md.
  import type { Guardrail, ReaderGroup, RuleEffect } from '@uuli/contract';
  import { api } from '#lib/api.ts';
  import RuleLines from '#lib/settings/RuleLines.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  interface Shape {
    id: string;
    phrase: string;
    kind?: Guardrail['kind'];
    people?: string[];
    except?: string[];
    groups?: ReaderGroup[];
    standIn?: string;
    maySay?: string[];
    effect?: RuleEffect;
  }
  interface Made extends Shape {
    offer?: true;
    act?: 'made' | 'changed' | 'removed';
    before?: Shape;
    /** A draft left this rule's topic out for this reader. */
    left?: { who: string; to?: string };
  }
  type Rule = Guardrail & { effect?: RuleEffect };

  import { noteCard } from './store.svelte.ts';
  let {
    rules,
    chat,
    line,
    actions
  }: { rules: Made[]; chat: string; line: string; actions: { key: string }[] } = $props();

  /** Each card as it stands here: the rule as saved now, whether it was taken back or let be. */
  let now = $state<Record<number, { rule?: Rule; undone?: boolean; done?: boolean; no?: boolean }>>(
    {}
  );
  let pending = $state<number>();
  const busy = $derived(pending !== undefined);

  // Once a suggestion is answered it must not ask again on reopen. Live cards retain Undo.
  const cards = $derived(
    rules
      .map((r, i) => ({ r, i }))
      .filter(
        ({ r, i }) =>
          !r.left &&
          (now[i] ||
            !actions.some(
              (a) =>
                a.key.startsWith('ruleUndo:' + i + ':') ||
                (r.offer &&
                  /^rule(Kept|Changed|Removed|No)$/.test(a.key.split(':')[0]) &&
                  a.key.split(':')[1] === String(i))
            ))
      )
  );
  const lefts = $derived(rules.map((r, i) => ({ r, i })).filter(({ r }) => !!r.left));

  /** A card's rule as a save sends it: every answer, so the rule stored is the one shown. */
  const sent = (r: Shape): Partial<Guardrail> => ({
    ...(r.id ? { id: r.id } : {}),
    phrase: r.phrase,
    people: r.people ?? [],
    except: r.except ?? [],
    groups: r.groups ?? [],
    standIn: r.standIn ?? '',
    maySay: r.maySay ?? []
  });

  /** The rule as the card shows it: as saved here, else as the answer made it. */
  const ruleOf = (i: number): Rule =>
    now[i]?.rule ?? ({ ...rules[i], builtin: false, enabled: true } as Rule);

  /** A rule offered for a tap, made with exactly the answers shown. */
  async function keep(i: number) {
    pending = i;
    try {
      const saved = await api.saveGuardrail(sent(rules[i]));
      now[i] = { rule: saved.guardrail as Rule, done: true };
      await noteCard(chat, line, 'ruleKept', i);
    } catch {
      toast("Couldn't add that rule. You can add it in Settings, Your rules.");
    } finally {
      pending = undefined;
    }
  }

  /** An offered change or removal, done now. */
  async function doIt(i: number) {
    pending = i;
    const r = rules[i];
    try {
      if (r.act === 'removed') {
        await api.deleteGuardrail(r.id);
        now[i] = { done: true };
      } else {
        const saved = await api.saveGuardrail(sent(r));
        now[i] = { rule: saved.guardrail as Rule, done: true };
      }
      await noteCard(chat, line, r.act === 'removed' ? 'ruleRemoved' : 'ruleChanged', i);
    } catch {
      toast("Couldn't change that rule. Try Settings, Your rules.");
    } finally {
      pending = undefined;
    }
  }

  /**
   * Undo: a made rule goes, a changed one goes back to how it was, a removed one comes back. An
   * offer done here goes back the same way.
   */
  async function undo(i: number) {
    pending = i;
    const r = rules[i];
    try {
      if ((r.act === 'changed' || r.act === 'removed') && r.before)
        await api.saveGuardrail(sent(r.before));
      else await api.deleteGuardrail(now[i]?.rule?.id || r.id);
      now[i] = { ...now[i], undone: true };
      await noteCard(chat, line, 'ruleUndo', i);
    } catch {
      toast("Couldn't take that back. You can change it in Settings, Your rules.");
    } finally {
      pending = undefined;
    }
  }

  const BUTTON =
    'text-content-muted hover:text-content-primary hover:bg-surface-card-hover text-small pressable flex h-7 items-center gap-1.5 rounded-8 px-2 font-medium';
</script>

{#each lefts as { r, i } (i)}
  <p class="text-content-muted text-caption">
    Left out: {r.phrase} (kept from {r.left?.to ?? r.left?.who}).
  </p>
{/each}
{#each cards as { r, i } (i)}
  {@const waiting = !!r.offer && !now[i]?.done && !now[i]?.no}
  <ActionCard
    busy={pending === i}
    icon="shield"
    label="Privacy rule"
    title={waiting
      ? r.act === 'removed'
        ? 'Remove this rule?'
        : r.act === 'changed'
          ? 'Change this rule?'
          : 'Save this rule?'
      : 'Your rules'}
    tone={waiting ? (r.act === 'removed' ? 'danger' : 'review') : 'neutral'}
  >
    <div class="action-footer">
      <p class="text-content-secondary text-small w-full" aria-live="polite">
        {#if now[i]?.undone}
          {r.offer && r.act === 'made'
            ? `Taken back: "${r.phrase}" is no longer one of your rules.`
            : r.act === 'removed'
              ? `Taken back: "${r.phrase}" is one of your rules again.`
              : r.act === 'changed'
                ? `Taken back: "${r.phrase}" is as it was.`
                : `Taken back: "${r.phrase}" is no longer one of your rules.`}
        {:else if now[i]?.no}
          Left as it is: "{r.phrase}".
        {:else if waiting && r.act === 'removed'}
          Remove your rule "{r.phrase}"?
        {:else if waiting && r.act === 'changed'}
          Change your rule "{r.phrase}" to this?
        {:else if waiting}
          Keep "{r.phrase}" private like this?
        {:else if r.act === 'removed'}
          Removed from <a class="underline" href="/settings#rules">Your rules</a>: "{r.phrase}".
        {:else}
          {r.act === 'changed' ? 'Changed in' : 'In'}
          <a class="underline" href="/settings#rules">Your rules</a>: "{r.phrase}".
        {/if}
      </p>
      {#if now[i]?.undone || now[i]?.no}
        <!-- Nothing more to do. -->
      {:else if waiting}
        <button
          type="button"
          class="action-primary pressable"
          disabled={busy}
          onclick={() => void (r.act === 'made' || !r.act ? keep(i) : doIt(i))}
        >
          {r.act === 'removed' ? 'Remove rule' : r.act === 'changed' ? 'Update rule' : 'Save rule'}
        </button>
        <button
          type="button"
          class={BUTTON}
          disabled={busy}
          onclick={() => {
            now[i] = { no: true };
            void noteCard(chat, line, 'ruleNo', i);
          }}
        >
          Not now
        </button>
      {:else}
        <button type="button" class={BUTTON} disabled={busy} onclick={() => void undo(i)}>
          <Icon name="undo" size={14} /> Undo
        </button>
      {/if}
    </div>
    {#if !now[i]?.no && r.act !== 'removed' && (r.effect || now[i]?.rule?.effect)}
      {#if waiting || now[i]?.undone}
        <div class="flex flex-col gap-0.5 ps-1">
          {#each [r.effect?.people, r.effect?.standIn, r.effect?.maySay].filter(Boolean) as line (line)}
            <p class="text-content-secondary text-small">{line}</p>
          {/each}
        </div>
      {:else if now[i]?.rule}
        <div class="ps-1">
          <RuleLines
            onsaved={(undo) => void noteCard(chat, line, undo ? 'ruleEditUndo' : 'ruleChanged', i)}
            bind:rule={now[i].rule!}
          />
        </div>
      {:else}
        <div class="ps-1">
          <RuleLines
            onsaved={(undo) => void noteCard(chat, line, undo ? 'ruleEditUndo' : 'ruleChanged', i)}
            rule={ruleOf(i)}
          />
        </div>
      {/if}
    {/if}
  </ActionCard>
{/each}
