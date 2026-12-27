<script lang="ts" module>
  /** The tools lines of a row's details; the words are held for the designer. */
  export const TOOLS_USED = 'Tools used';
  export const TOOLS_NONE_USED = 'On, none used';
  export const TOOLS_UNKNOWN = 'On, Uuli could not tell which';
</script>

<script lang="ts">
  import { dateWords, type ToolUse } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { slide } from 'svelte/transition';
  import { api, EGRESS_PAGE, READ_FAILED, type EgressAnswer, type EgressRow } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { isProvider, providers } from '#lib/chats/providers.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { leftLine, plural, ranACommand, size } from './words.ts';

  /**
   * "What left this {computer}": the last seven days in one sentence, then every request Uuli sent,
   * newest first, each opening to what it carried in counts. `heldName` names a guardrail
   * category the way the rules section above does.
   */
  let { heldName }: { heldName: (category: string) => string } = $props();

  let answer = $state<EgressAnswer | null>(null);
  let rows = $state<EgressRow[]>([]);
  /** Whether the last page was full, so there may be older rows to show. */
  let more = $state(false);
  let loading = $state(false);
  let failed = $state(false);
  let open = $state<Record<string, boolean>>({});

  /** Loads the first page, or with `before` (the last shown row's id) the next, added at the end. */
  async function load(before?: string) {
    loading = true;
    try {
      const page = await api.egress(before);
      answer = page;
      rows = before ? [...rows, ...page.rows] : page.rows;
      more = page.rows.length === EGRESS_PAGE;
      failed = false;
    } catch {
      failed = true;
    } finally {
      loading = false;
    }
  }
  onMount(() => load());

  const duration = (n: number) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);

  const headline = $derived.by(() => {
    if (!answer) return '';
    const week = { calls: 0, bytes: 0, held: 0 };
    for (const w of answer.week) {
      // Local on-device inference never leaves this computer; exclude it from outbound totals.
      if (isProvider(w.to) && providers[w.to].isLocal) continue;
      week.calls += w.calls;
      week.bytes += w.bytes;
      week.held += w.withheld;
    }
    return leftLine(platform.words, week);
  });

  /** What a row opens to: each line a label and its value, counts only. */
  function details(r: EgressRow): [string, string][] {
    if (r.purpose === 'telemetry')
      return [
        ['Request', r.pieces ? 'Diagnostic report' : 'Check release'],
        ['Diagnostic events', String(r.pieces ?? 0)],
        ['Bytes', r.bytes.toLocaleString()],
        ['Status', r.ok === null ? 'Sending' : r.ok ? 'Sent' : 'No answer']
      ];
    const lines: [string, string][] = [
      ['Tokens', r.tokens === null ? 'Not reported' : r.tokens.toLocaleString()],
      [
        'Held back',
        r.withheld.length
          ? r.withheld.map((w) => `${heldName(w.category)}: ${w.count}`).join(', ')
          : 'Nothing'
      ]
    ];
    if (r.costUsd !== undefined)
      lines.push([
        'Reported cost',
        r.costUsd.toLocaleString(undefined, {
          style: 'currency',
          currency: 'USD',
          maximumFractionDigits: 6
        })
      ]);
    if (r.inputTokens !== undefined) lines.push(['Input tokens', r.inputTokens.toLocaleString()]);
    if (r.outputTokens !== undefined)
      lines.push(['Output tokens', r.outputTokens.toLocaleString()]);
    if (r.pieces !== null) lines.push(['Memory drawn on', plural(r.pieces, 'piece', 'pieces')]);
    lines.push(...toolLines(r));
    if (r.model) lines.push(['Model', r.model]);
    if (r.ms !== null) lines.push(['Took', duration(r.ms)]);
    if (r.ok === false) lines.push(['Answer', 'No answer']);
    return lines;
  }

  /** A command Codex ran on this Mac, as the server reads it from Codex's events. */
  const isCommand = (t: ToolUse) => t.server === 'builtin' && t.tool === 'command_execution';

  /**
   * Which tools the AI app said it ran, by name and count only. A command shows whether tools
   * were on or not, since Codex can run one either way.
   */
  function toolLines(r: EgressRow): [string, string][] {
    const command = r.toolsUsed?.find(isCommand);
    const others = r.toolsUsed?.filter((t) => !isCommand(t)) ?? [];
    const lines: [string, string][] = [];
    if (others.length)
      lines.push([TOOLS_USED, others.map((t) => `${t.server}, ${t.tool} (${t.n})`).join('; ')]);
    if (command) lines.push(['Tools', `${ranACommand(platform.words)} (${command.n})`]);
    else if (!r.tools) lines.push(['Tools', 'Off']);
    else if (r.toolsUsed === null) lines.push(['Tools', TOOLS_UNKNOWN]);
    else if (!others.length) lines.push(['Tools', TOOLS_NONE_USED]);
    return lines;
  }
</script>

{#if answer}
  <div>
    <p class="text-body">{headline}</p>
    <p class="text-content-muted text-small mt-0.5">
      Kept for {answer.keepDays} days. Uuli records how much it sent, never the words.
    </p>
  </div>
{/if}
{#if failed}
  <p class="text-status-danger-label text-small" role="alert">
    {READ_FAILED}
  </p>
{/if}
{#if rows.length}
  <div class="card divide-border-subtle divide-y overflow-hidden">
    {#each rows as r (r.id)}
      <div>
        <button
          type="button"
          class="hover:bg-surface-card-hover ease-out-soft flex w-full items-center gap-4 px-4 py-3 text-start transition-colors duration-(--motion-fast)"
          aria-expanded={!!open[r.id]}
          onclick={() => (open[r.id] = !open[r.id])}
        >
          <span class="min-w-0 flex-1">
            <span class="text-body block font-medium">{r.label}</span>
            <span class="text-content-muted text-small mt-0.5 block truncate">{r.toLabel}</span>
          </span>
          <span class="text-content-muted text-caption shrink-0 text-end tabular-nums">
            <span class="block">{dateWords(r.at)}</span>
            <span class="block">{size(r.bytes)}</span>
          </span>
          <Icon
            name="chevron-right"
            size={16}
            class="text-content-muted shrink-0 ease-out-soft transition-[rotate] duration-(--motion-fast) {open[
              r.id
            ]
              ? 'rotate-90'
              : 'rtl:rotate-180'}"
          />
        </button>
        {#if open[r.id]}
          <dl
            class="text-small grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 px-4 pb-3"
            transition:slide={{ duration: ms(200) }}
          >
            {#each details(r) as [label, value] (label)}
              <dt class="text-content-muted">{label}</dt>
              <dd class="text-content-secondary">{value}</dd>
            {/each}
          </dl>
        {/if}
      </div>
    {/each}
  </div>
{/if}
{#if more}
  <div>
    <Button size="sm" variant="secondary" busy={loading} onclick={() => load(rows.at(-1)?.id)}>
      Show more
    </Button>
  </div>
{/if}
