<script lang="ts">
  import { get, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * Things kept private one at a time before rules were topics, from Memory, Your day or What you
   * told Uuli. They hold nothing now: "Make it a rule" turns one into a topic rule, kept from
   * anyone the user writes to until they change who, with Undo; "Let it out" takes one back.
   * docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
   */
  let { onmade }: { onmade?: () => void } = $props();

  type Mark = { id: string; kind: 'line' | 'thing' | 'page' | 'site'; label: string };
  let marks = $state<Mark[] | null>(null);

  const KIND: Record<Mark['kind'], string> = {
    line: 'A line',
    thing: 'A name',
    page: 'A page',
    site: 'A whole site'
  };

  async function load() {
    try {
      marks = (await get<{ marks: Mark[] }>('/api/item-privacy')).marks;
    } catch {
      marks = null;
    }
  }
  $effect(() => void load());

  async function letOut(m: Mark) {
    try {
      await send('/api/item-privacy', 'POST', { action: 'let-out', id: m.id });
      await load();
      toast('No longer kept private.');
    } catch {
      toast('That did not save. Try again.');
    }
  }

  async function makeRule(m: Mark) {
    try {
      const r = await send<{ rule: string; mark: unknown }>('/api/item-privacy', 'POST', {
        action: 'make-rule',
        id: m.id
      });
      await load();
      onmade?.();
      toast('Added to Your rules.', async () => {
        await send('/api/item-privacy', 'POST', {
          action: 'mark-again',
          rule: r.rule,
          mark: r.mark
        });
        await load();
        onmade?.();
      });
    } catch {
      toast('That did not save. Try again.');
    }
  }
</script>

{#if marks && marks.length}
  <h3 class="text-body mt-2 font-semibold">Kept private before</h3>
  <p class="text-content-muted text-small">
    These were kept private before rules were topics, and hold nothing now. Make one a rule, and
    your AI leaves it out of what it writes for anyone else.
  </p>
  <div class="card divide-border-subtle divide-y">
    {#each marks as m (m.id)}
      <div class="flex items-center gap-3 px-4 py-2.5">
        <Icon name="lock" size={14} class="text-content-muted shrink-0" />
        <div class="min-w-0 flex-1">
          <p class="text-body copyable truncate" title={m.label}>{m.label}</p>
          <p class="text-content-muted text-caption">{KIND[m.kind]}</p>
        </div>
        <Button size="sm" variant="secondary" onclick={() => makeRule(m)}>Make it a rule</Button>
        <Button size="sm" variant="quiet" onclick={() => letOut(m)}>Let it out</Button>
      </div>
    {/each}
  </div>
{/if}
