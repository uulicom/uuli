<script lang="ts">
  // "What this turn saw": every part one chat turn sent to the AI, each line with why it came, and
  // what was cut, held and done after. A field the trace lacks shows nothing.
  // Decision: docs/decisions/2026-12-09_a-chat-turn-shows-what-it-saw.md.
  import type { Snippet } from 'svelte';
  import { slide } from 'svelte/transition';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { took } from './progress.ts';
  import type { TracedCall, TurnTrace } from './turn-trace.ts';
  import {
    answerCall,
    argsText,
    budgetBar,
    callNote,
    callText,
    chars,
    countWords,
    cutWords,
    heldWords,
    partsView,
    poolWords,
    requestText,
    sentChars,
    tokensOf,
    usageFor,
    whyWords
  } from './turn-trace-view.ts';

  let { trace }: { trace: TurnTrace } = $props();

  let open = $state<Record<string, boolean>>({});
  // Which Copy said Copied: the raw prompt's, or a timeline row's by its key.
  let copied = $state<string | null>(null);

  const usage = $derived(usageFor(trace.calls ?? []));
  const parts = $derived(partsView(trace.parts));
  // The AI call that wrote the answer: an older trace file may lack it.
  const shown = $derived(answerCall(trace));
  const rawText = $derived(shown ? requestText(shown) : '');

  async function copy(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      toast('Uuli could not copy it. Select the words and copy them yourself.');
      return;
    }
    copied = key;
    setTimeout(() => (copied = copied === key ? null : copied), 1600);
  }
</script>

{#snippet bar(used: number | undefined, budget: number | undefined)}
  {const b = $derived(budgetBar(used, budget))}
  {#if b}
    <div class="flex items-center gap-2">
      <div class="bg-surface-inset h-1.5 w-32 shrink-0 overflow-hidden rounded-full">
        <div
          class="h-full rounded-full {b.over ? 'bg-status-caution' : 'bg-accent'}"
          style:inline-size="{b.fill}%"
        ></div>
      </div>
      <span class="text-content-muted text-caption">
        {b.words} characters used of budget{b.over ? ', over' : ''}
      </span>
    </div>
  {/if}
{/snippet}

{#snippet copyButton(key: string, text: string)}
  <div>
    <button
      type="button"
      class="text-content-muted hover:text-content-primary hover:bg-surface-card-hover text-small pressable -ms-2 flex h-7 items-center gap-1.5 rounded-8 px-2 font-medium"
      onclick={() => void copy(key, text)}
    >
      <Icon name="copy" size={14} />
      {copied === key ? 'Copied' : 'Copy'}
    </button>
  </div>
{/snippet}

{#snippet words(head: string, text: string | undefined)}
  {#if text}
    <p class="text-content-secondary text-caption font-medium">{head}</p>
    <pre
      class="bg-surface-inset text-caption max-h-80 overflow-auto rounded-8 px-3 py-2 font-mono break-words whitespace-pre-wrap">{text}</pre>
  {/if}
{/snippet}

{#snippet callRow(key: string, c: TracedCall)}
  {#snippet callBody()}
    <div class="flex flex-col gap-2">
      {@render copyButton(key, callText(c))}
      {@render words('System', c.system)}
      {@render words(c.kind === 'tool' ? 'Arguments' : 'Prompt', c.prompt)}
      {@render words('Response', c.response)}
    </div>
  {/snippet}
  {#if c.system || c.prompt || c.response}
    {@render fold(key, c.label || c.purpose, callNote(c), callBody)}
  {:else}
    <p class="text-small ps-5">
      <span class="font-medium">{c.label || c.purpose}</span>
      <span class="text-content-muted text-caption">{callNote(c)}</span>
    </p>
  {/if}
{/snippet}

{#snippet requestBody(r: Partial<TracedCall>)}
  <div class="flex flex-col gap-2">
    {@render words('System', r.system)}
    {@render words('Prompt', r.prompt)}
  </div>
{/snippet}

{#snippet fold(key: string, title: string, note: string, body: Snippet, extra?: Snippet)}
  <div class="flex flex-col gap-1">
    <button
      type="button"
      class="hover:text-content-primary text-small pressable -ms-1 flex items-center gap-1 rounded-4 px-1 text-start"
      aria-expanded={!!open[key]}
      onclick={() => (open[key] = !open[key])}
    >
      <span
        class="ease-out-soft flex transition-transform duration-(--motion-fast) {open[key]
          ? 'rotate-90'
          : ''}"
      >
        <Icon name="chevron-right" size={12} stroke={2} />
      </span>
      <span class="font-medium">{title}</span>
      {#if note}<span class="text-content-muted text-caption">{note}</span>{/if}
    </button>
    {@render extra?.()}
    {#if open[key]}
      <div class="ps-5" transition:slide={{ duration: ms(200) }}>
        {@render body()}
      </div>
    {/if}
  </div>
{/snippet}

<div class="bg-surface-card flex flex-col gap-4 rounded-12 px-4 py-3">
  <div class="flex flex-col gap-1.5">
    <h3 class="text-body font-semibold">What this turn saw</h3>
    {#if usage.count}
      <section aria-label="Recorded AI calls" class="bg-surface-inset rounded-8 p-3 text-small">
        <div class="font-medium">Recorded AI calls · {usage.count}</div>
        <div class="mt-1 flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
          {#each [['Input', usage.input], ['Output', usage.output], ['Total', usage.total]] as pair}
            {const metric = $derived(pair[1] as typeof usage.total)}
            <span>
              {pair[0]} <strong>{metric.value?.toLocaleString() ?? 'Unknown'}</strong>
              {#if metric.known && metric.known < usage.count}
                ({metric.known} of {usage.count} calls){/if}
            </span>
          {/each}
        </div>
        <p class="text-caption text-content-muted">
          Provider token counts for this trace. Separate tool requests may be missing.
        </p>
      </section>
    {/if}
    {#if parts.length || shown}
      <dl class="text-small grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
        {#if parts.length}
          <dt class="text-content-muted col-span-2 text-caption">
            Parts, counted before the gate sealed them (close, not exact)
          </dt>
        {/if}
        {#each parts as p (p.label)}
          <dt class="text-content-muted">{p.label}</dt>
          <dd>{chars(p.chars)}</dd>
        {/each}
        {#if shown}
          {#if shown.driver}
            <dt class="text-content-muted">Answer driver</dt>
            <dd>{shown.driver === 'codex-app' ? 'Codex App Server' : 'Claude Agent SDK'}</dd>
          {/if}
          <dt class="text-content-muted">Answer request</dt>
          <dd>
            System {chars(shown.system?.length ?? 0)} · Prompt {chars(shown.prompt?.length ?? 0)}
            {#if shown.schemaChars !== undefined}
              · Schema {chars(shown.schemaChars)}{/if}
          </dd>
          <dt class="text-content-muted">Sent</dt>
          <dd>
            {chars(sentChars(shown))}
            <span class="text-content-muted text-caption">(system and prompt, as they went)</span>
          </dd>
          <dt class="text-content-muted">Tokens</dt>
          <dd>
            About {tokensOf(shown).toLocaleString('en-US')}
            <span class="text-content-muted text-caption">
              (an estimate: characters sent divided by 4)
            </span>
          </dd>
          {#if typeof shown.tokens === 'number'}
            <dt class="text-content-muted">Answer tokens used</dt>
            <dd>
              {shown.tokens.toLocaleString('en-US')}
              <span class="text-content-muted text-caption">(as the AI app said)</span>
            </dd>
          {/if}
          {#if shown.model}
            <dt class="text-content-muted">Model</dt>
            <dd>{shown.model}</dd>
          {/if}
          {#if shown.effort}
            <dt class="text-content-muted">Effort</dt>
            <dd>{shown.effort}</dd>
          {/if}
          {#if typeof shown.ms === 'number'}
            <dt class="text-content-muted">The AI call took</dt>
            <dd>{took(shown.ms)}</dd>
          {/if}
        {/if}
        {#if trace.used?.length}
          <dt class="text-content-muted">Cited</dt>
          <dd>{trace.used.join(', ')}</dd>
        {/if}
      </dl>
    {/if}
    {#if trace.pools?.length}
      {#snippet poolList()}
        <ul class="flex flex-col gap-1">
          {#each trace.pools as p (p.pool)}
            <li class="flex flex-col gap-0.5">
              <span class="text-small">
                {poolWords(p.pool)}
                <span class="text-content-muted text-caption">{countWords(p)}</span>
              </span>
              {@render bar(p.chars, p.budget)}
            </li>
          {/each}
        </ul>
      {/snippet}
      {@render fold('pools', 'Budgets', `${trace.pools.length}`, poolList)}
    {/if}
  </div>

  {#if trace.calls?.length}
    <div class="flex flex-col gap-2">
      <h4 class="text-small text-content-secondary font-semibold">Every call, in order</h4>
      {#each trace.calls as c, ci (ci)}
        {@render callRow(`call-${ci}`, c)}
        {#if c.steps?.length}
          <div class="border-border-subtle ms-5 flex flex-col gap-2 border-s ps-3">
            {#each c.steps as step, si (si)}
              {@render callRow(`call-${ci}-${si}`, step)}
            {/each}
          </div>
        {/if}
      {/each}
    </div>
  {/if}

  {#if trace.sections?.length}
    <div class="flex flex-col gap-2">
      <h4 class="text-small text-content-secondary font-semibold">Sections</h4>
      {#each trace.sections as s, si (si)}
        {#snippet sectionBar()}
          <div class="ps-5">{@render bar(s.chars, s.budget)}</div>
        {/snippet}
        {#snippet sectionLines()}
          <ol class="flex flex-col gap-2">
            {#each s.lines ?? [] as l, li (li)}
              <li class="flex flex-col gap-0.5">
                <p class="text-small break-words">
                  {#if typeof l.n === 'number'}
                    <span class="text-content-muted font-mono">[{l.n}]</span>
                  {/if}
                  {l.text}
                </p>
                <p class="text-content-muted text-caption break-all">
                  {[l.label, l.at, l.cite].filter(Boolean).join(' · ')}
                </p>
                <p class="text-content-muted text-caption">
                  {whyWords(l.why)}
                  {#if l.used === true}
                    <span class="text-status-success-label ms-1 font-medium">Used</span>
                  {/if}
                </p>
              </li>
            {/each}
          </ol>
        {/snippet}
        {@render fold(
          `section-${si}`,
          s.heading || s.section,
          [countWords(s), poolWords(s.pool)].filter(Boolean).join(' · '),
          sectionLines,
          sectionBar
        )}
      {/each}
    </div>
  {/if}

  {#if trace.cut?.length || trace.held?.length || trace.duplicates?.length || trace.tools?.length || trace.noted?.length}
    <div class="flex flex-col gap-2">
      {#if trace.cut?.length}
        {#snippet cutLines()}
          <ul class="flex flex-col gap-1.5">
            {#each trace.cut as c, i (i)}
              <li class="flex flex-col gap-0.5">
                <p class="text-small break-words">{c.text}</p>
                <p class="text-content-muted text-caption break-all">
                  {[c.section, cutWords(c.why), c.cite].filter(Boolean).join(' · ')}
                </p>
              </li>
            {/each}
          </ul>
        {/snippet}
        {@render fold('cut', 'Cut', `${trace.cut.length}`, cutLines)}
      {/if}

      {#if trace.held?.length}
        {#snippet heldLines()}
          <ul class="flex flex-col gap-1.5">
            {#each trace.held as h, i (i)}
              <li class="flex flex-col gap-0.5">
                <p class="text-small break-words">{h.text}</p>
                <p class="text-content-muted text-caption">
                  {[h.section, heldWords(h)].filter(Boolean).join(' · ')}
                </p>
              </li>
            {/each}
          </ul>
        {/snippet}
        {@render fold('held', 'Held', `${trace.held.length}`, heldLines)}
      {/if}

      {#if trace.duplicates?.length}
        {#snippet dupLines()}
          <ul class="flex flex-col gap-1.5">
            {#each trace.duplicates as d, i (i)}
              <li class="flex flex-col gap-0.5">
                <p class="text-small break-all">{d.key}</p>
                <p class="text-content-muted text-caption">
                  Same {d.by === 'id' ? 'id' : 'words'}{d.places?.length
                    ? ` in ${d.places.join(', ')}`
                    : ''}
                </p>
              </li>
            {/each}
          </ul>
        {/snippet}
        {@render fold('dups', 'Duplicates', `${trace.duplicates.length}`, dupLines)}
      {/if}

      {#if trace.tools?.length}
        {#snippet toolLines()}
          <ul class="flex flex-col gap-1.5">
            {#each trace.tools as t, i (i)}
              <li class="flex flex-col gap-0.5">
                <p class="text-small">
                  <span class="font-mono">{t.tool}</span>
                  <span class="text-content-muted text-caption">
                    {[
                      typeof t.chars === 'number' ? chars(t.chars) : '',
                      typeof t.ms === 'number' ? `${t.ms.toLocaleString('en-US')} ms` : '',
                      t.error ? 'refused or failed' : ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </p>
                {#if argsText(t.args)}
                  <p class="text-content-muted text-caption font-mono break-all">
                    {argsText(t.args)}
                  </p>
                {/if}
              </li>
            {/each}
          </ul>
        {/snippet}
        {@render fold('tools', 'Tool calls', `${trace.tools.length}`, toolLines)}
      {/if}

      {#if trace.noted?.length}
        {#snippet notedLines()}
          <ul class="flex flex-col gap-0.5">
            {#each trace.noted as line, i (i)}
              <li class="text-small break-words">{line}</li>
            {/each}
          </ul>
        {/snippet}
        {@render fold('noted', 'Noted after the answer', `${trace.noted.length}`, notedLines)}
      {/if}
    </div>
  {/if}

  {#if shown && rawText}
    {#snippet rawBody()}
      <div class="flex flex-col gap-2">
        {@render copyButton('raw', rawText)}
        {#if shown}{@render requestBody(shown)}{/if}
      </div>
    {/snippet}
    {@render fold('raw', 'Raw prompt', chars(sentChars(shown)), rawBody)}
  {/if}
</div>
