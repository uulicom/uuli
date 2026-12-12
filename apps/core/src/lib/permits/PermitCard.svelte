<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { answer } from './permits.svelte.ts';
  import type { PermitAsk } from './types.ts';

  /**
   * One of the user's own tools, waiting for their yes before it runs: the service, the tool and
   * exactly what it would be sent, as plain text. Allow lets that tool run for the rest of the chat
   * (or this one request); Not now refuses this call only. No answer in time counts as no.
   * docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
   */
  let { ask, where = false }: { ask: PermitAsk; where?: boolean } = $props();

  /** A value longer than this shows cut, with Show all. */
  const SHORT = 400;

  let busy = $state(false);
  let whole = $state<Record<string, boolean>>({});
  let now = $state(Date.now());

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(t);
  });

  const minutes = $derived(Math.max(0, Math.ceil((ask.until - now) / 60_000)));
  const allowWords = $derived(ask.chat ? 'Allow in this chat' : 'Allow for this request');

  async function reply(allow: boolean) {
    busy = true;
    try {
      await answer(ask, allow);
    } catch {
      toast('That ask is no longer waiting, so nothing ran.');
    }
    busy = false;
  }
</script>

<div
  class="card border-accent-line flex flex-col gap-2 border px-3.5 py-3"
  role="group"
  aria-label="Your AI asks to use a tool"
>
  <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
    <Icon name="key" size={14} />
    <p class="text-small font-semibold">
      Your AI wants to use {ask.tool} on {ask.server}
    </p>
    <span class="text-content-muted text-caption ms-auto">
      {minutes > 0 ? `Counts as no in ${minutes} min` : 'Counts as no now'}
    </span>
  </div>
  {#if where}<p class="text-content-muted text-caption">From: {ask.where}</p>{/if}
  {#if ask.fields.length}
    <p class="text-content-muted text-caption">What it would send:</p>
    <dl class="text-caption flex flex-col gap-1.5">
      {#each ask.fields as f (f.name)}
        {@const long = f.value.length > SHORT}
        <div class="flex flex-col gap-0.5">
          <dt class="text-content-muted">{f.name}</dt>
          <dd>
            <pre
              class="bg-surface-inset max-h-80 overflow-auto rounded-8 px-2 py-1.5 font-mono break-words whitespace-pre-wrap">{long &&
              !whole[f.name]
                ? `${f.value.slice(0, SHORT)}…`
                : f.value}</pre>
            {#if long}
              <button
                type="button"
                class="pressable text-content-muted hover:text-content-primary text-caption mt-0.5 rounded-4"
                aria-expanded={!!whole[f.name]}
                onclick={() => (whole[f.name] = !whole[f.name])}
              >
                {whole[f.name] ? 'Show less' : `Show all ${f.value.length} characters`}
              </button>
            {/if}
          </dd>
        </div>
      {/each}
    </dl>
    {#if ask.cut}
      <p class="text-content-muted text-caption">
        It is longer than a card can show. The rest is not shown here.
      </p>
    {/if}
  {:else}
    <p class="text-content-muted text-caption">It would send nothing.</p>
  {/if}
  <p class="text-content-muted text-caption">
    Allow it only if it is what you asked for. Words from messages or pages can try to steer your
    AI.
  </p>
  <div class="flex flex-wrap gap-2">
    <Button size="sm" disabled={busy} onclick={() => void reply(true)}>{allowWords}</Button>
    <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
      Not now
    </Button>
  </div>
</div>
