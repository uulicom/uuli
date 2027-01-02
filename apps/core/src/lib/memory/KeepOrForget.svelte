<script lang="ts">
  import type { Guardrail, RuleEffect } from '@uuli/contract';
  import { api, get, send } from '#lib/api.ts';
  import RuleLines from '#lib/settings/RuleLines.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * "Keep private" and "Forget" on one thing, named by id: a Memory node, a claim, or a page on
   * Your day (docs/decisions/2026-12-07_held-never-missing.md). The core works out what it is.
   * - Keep private makes a topic rule about it by its name (a page's whole site with "Keep
   *   {host} private"), kept from anyone the user writes to until they change who. Their AI still
   *   reads it and leaves it out of what it writes for those people. The rule's lines show here
   *   with Change, and Undo takes it back
   *   (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
   * - Forget: a line Uuli worked out goes everywhere, with Undo; a page or its whole site goes with
   *   no Undo, so Forget asks.
   * A mark kept before rules were topics holds nothing: it offers "Make it a rule" or "Let it out".
   * `compact` shows one small button that opens the choices, for a row of Your day.
   */
  let {
    target,
    compact = false,
    onchanged = undefined
  }: {
    target: { node: string } | { claim: string } | { moment: string };
    compact?: boolean;
    /** Something was forgotten or put back: the page reads again. */
    onchanged?: () => void;
  } = $props();

  type Kind = 'line' | 'thing' | 'file' | 'page' | 'site';
  type Rule = Guardrail & { effect?: RuleEffect };
  type Seen = {
    kind: Kind;
    label: string;
    host: string | null;
    /** A line the user told Uuli: its row's Remove forgets it. */
    mine: boolean;
    /** A mark kept before rules were topics. */
    mark: string | null;
    siteMark: string | null;
    /** The rule of the user's own about it, and about its site, with their lines. */
    rule: Rule | null;
    siteRule: Rule | null;
  };
  /** A rule as it was before Keep private changed it, for Undo. */
  type Before = Pick<
    Guardrail,
    'id' | 'phrase' | 'people' | 'except' | 'groups' | 'standIn' | 'maySay'
  >;

  let seen = $state<Seen | null>(null);
  let open = $state(false);
  let asking = $state<null | { site: boolean }>(null);
  let busy = $state(false);

  const query = $derived(
    'node' in target
      ? `node=${encodeURIComponent(target.node)}`
      : 'claim' in target
        ? `claim=${encodeURIComponent(target.claim)}`
        : `moment=${encodeURIComponent(target.moment)}`
  );

  async function load() {
    try {
      seen = (await get<{ target: Seen | null }>(`/api/item-privacy?${query}`)).target;
    } catch {
      seen = null;
    }
  }
  $effect(() => {
    void query;
    if (!compact || open) void load();
  });

  const short = (s: string) => (s.length > 60 ? `${s.slice(0, 57)}…` : s);

  /** Puts a rule back as it was, or takes it away when there was none before. */
  async function putBack(rule: string, before: Before | undefined) {
    if (before)
      await api.saveGuardrail({
        id: before.id,
        phrase: before.phrase,
        people: before.people ?? [],
        except: before.except ?? [],
        groups: before.groups ?? [],
        standIn: before.standIn ?? '',
        maySay: before.maySay ?? []
      });
    else await api.deleteGuardrail(rule);
  }

  /** Keep private: a topic rule about it, or with `site`, about its whole site. */
  async function keep(site: boolean) {
    busy = true;
    try {
      const r = await send<{ rule: string; before?: Before }>('/api/item-privacy', 'POST', {
        action: 'private',
        ...target,
        site
      });
      await load();
      toast(
        site && seen?.host
          ? `Added ${seen.host} to Your rules. Your AI leaves it out of what it writes for anyone else.`
          : 'Added to Your rules. Your AI leaves it out of what it writes for anyone else.',
        async () => {
          await putBack(r.rule, r.before);
          await load();
        }
      );
    } catch {
      toast('That did not save. Try again.');
    } finally {
      busy = false;
    }
  }

  /** Takes the rule about it away, with Undo that puts it back. */
  async function removeRule(rule: Rule) {
    busy = true;
    try {
      await api.deleteGuardrail(rule.id);
      await load();
      toast('Taken out of Your rules.', async () => {
        await api.saveGuardrail({
          phrase: rule.phrase,
          people: rule.people ?? [],
          except: rule.except ?? [],
          groups: rule.groups ?? [],
          standIn: rule.standIn ?? '',
          maySay: rule.maySay ?? []
        });
        await load();
      });
    } catch {
      toast('That did not save. Try again.');
    } finally {
      busy = false;
    }
  }

  async function letOut(id: string) {
    busy = true;
    try {
      await send('/api/item-privacy', 'POST', { action: 'let-out', id });
      await load();
      toast('No longer kept private.');
    } catch {
      toast('That did not save. Try again.');
    } finally {
      busy = false;
    }
  }

  /** An old mark becomes a topic rule, with Undo that keeps the mark again. */
  async function makeRule(id: string) {
    busy = true;
    try {
      const r = await send<{ rule: string; mark: unknown }>('/api/item-privacy', 'POST', {
        action: 'make-rule',
        id
      });
      await load();
      toast(
        'Added to Your rules. Your AI leaves it out of what it writes for anyone else.',
        async () => {
          await send('/api/item-privacy', 'POST', {
            action: 'mark-again',
            rule: r.rule,
            mark: r.mark
          });
          await load();
        }
      );
    } catch {
      toast('That did not save. Try again.');
    } finally {
      busy = false;
    }
  }

  async function forget(site: boolean) {
    busy = true;
    try {
      const r = await send<{ change?: number | null; forgot?: { visits: number } }>(
        '/api/item-privacy',
        'POST',
        { action: 'forget', ...target, site }
      );
      asking = null;
      onchanged?.();
      if (r.change !== undefined && r.change !== null) {
        const change = r.change;
        toast('Forgotten.', async () => {
          await send('/api/truth', 'POST', { action: 'undo', change });
          onchanged?.();
        });
      } else
        toast(
          site && seen?.host
            ? `Uuli forgot ${seen.host} and will not keep it again.`
            : 'Uuli forgot that page and will not keep it again.'
        );
    } catch {
      toast('That was not forgotten. Try again.');
    } finally {
      busy = false;
    }
  }
</script>

{#snippet choices(s: Seen)}
  {#if s.rule}
    <span class="text-content-secondary text-small inline-flex items-center gap-1.5">
      <Icon name="lock" size={13} /> In Your rules
    </span>
    <Button variant="quiet" size="sm" disabled={busy} onclick={() => s.rule && removeRule(s.rule)}>
      Take it out of Your rules
    </Button>
    <span class="basis-full">
      <RuleLines bind:rule={s.rule} />
    </span>
  {:else if s.mark}
    <span class="text-content-secondary text-small inline-flex items-center gap-1.5">
      <Icon name="lock" size={13} /> Kept private before
    </span>
    <Button variant="secondary" size="sm" disabled={busy} onclick={() => makeRule(s.mark!)}>
      Make it a rule
    </Button>
    <Button variant="quiet" size="sm" disabled={busy} onclick={() => letOut(s.mark!)}>
      Let it out
    </Button>
  {:else}
    <Button variant="secondary" size="sm" disabled={busy} onclick={() => keep(false)}>
      <Icon name="lock" size={14} />
      {s.kind === 'page' ? 'Keep this page private' : 'Keep private'}
    </Button>
  {/if}
  {#if s.kind === 'page' && s.host}
    {#if s.siteRule}
      <Button
        variant="quiet"
        size="sm"
        disabled={busy}
        onclick={() => s.siteRule && removeRule(s.siteRule)}
      >
        Take {s.host} out of Your rules
      </Button>
    {:else if s.siteMark}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => letOut(s.siteMark!)}>
        Let {s.host} out
      </Button>
    {:else}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => keep(true)}>
        Keep {s.host} private
      </Button>
    {/if}
  {/if}
  {#if s.kind === 'line'}
    {#if !s.mine}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => forget(false)}>
        Forget
      </Button>
    {/if}
  {:else if s.kind === 'page' || s.kind === 'site'}
    <Button variant="quiet" size="sm" disabled={busy} onclick={() => (asking = { site: false })}>
      {s.kind === 'page' ? 'Forget this page' : `Forget ${s.host}`}
    </Button>
    {#if s.kind === 'page' && s.host}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => (asking = { site: true })}>
        Forget {s.host}
      </Button>
    {/if}
  {/if}
{/snippet}

{#if compact}
  <span class="relative inline-flex">
    <button
      type="button"
      class="text-content-muted hover:text-content-primary hover:bg-surface-inset pressable flex size-7 shrink-0 items-center justify-center rounded-6"
      aria-expanded={open}
      aria-label="Keep private or forget"
      title="Keep private or forget"
      onclick={() => (open = !open)}
      onkeydown={(e) => {
        if (e.key === 'Escape') open = false;
      }}
    >
      <Icon name="dots" size={14} />
    </button>
    {#if open && seen}
      <!-- The choices float under the button, so a row keeps its own layout. -->
      <div
        class="card absolute end-0 top-full z-20 mt-1 flex w-max max-w-80 flex-col items-start gap-1 p-2"
        role="group"
        aria-label="Keep private or forget"
      >
        {@render choices(seen)}
      </div>
    {/if}
  </span>
{:else if seen}
  <div class="flex flex-wrap items-center gap-1.5">
    {@render choices(seen)}
  </div>
{/if}

{#if asking && seen}
  {const site = $derived(asking.site || seen.kind === 'site')}
  <Confirm
    title={site ? `Forget everything from ${seen.host}?` : `Forget the page ${short(seen.label)}?`}
    confirm={site ? `Forget ${seen.host}` : 'Forget this page'}
    {busy}
    onconfirm={() => forget(site)}
    oncancel={() => (asking = null)}
  >
    <p class="text-content-secondary text-small">
      Its visits, its text and what Memory holds of it go now, and Uuli will not keep it again. This
      cannot be undone.
    </p>
  </Confirm>
{/if}
