<script lang="ts">
  import { INPUT_RULES, type InputHint } from '#lib/input-warning.ts';
  import Button from '#lib/ui/Button.svelte';

  let {
    hint,
    provider,
    thinking,
    busy,
    locate,
    approve
  }: {
    hint: InputHint;
    provider: string;
    thinking: boolean;
    busy: boolean;
    locate: () => void;
    approve: (now: boolean, review: string) => void;
  } = $props();

  function send(now: boolean) {
    if (hint.review && !busy) approve(now, hint.review);
  }
</script>

<div
  class="bg-status-caution-surface text-status-caution-label rounded-10 my-1 flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2"
>
  <div id="draft-warning" role="alert" class="min-w-0 flex-[1_1_18rem]">
    <p class="text-small font-semibold">Not sent. Check for {INPUT_RULES[hint.rule]}.</p>
    <p class="text-caption">
      {#if hint.review}
        Sending shares the full text with {provider}. Uuli won’t save it in chat history.
      {:else}
        Edit the flagged text to send. This draft stays in this window.
      {/if}
    </p>
  </div>
  <div class="flex flex-wrap items-center gap-1">
    <Button size="sm" variant="quiet" class="text-status-caution-label!" onclick={locate}>
      Show match
    </Button>
    {#if hint.review}
      <Button size="sm" variant="secondary" disabled={busy} onclick={() => send(false)}>
        {thinking ? 'Queue anyway' : 'Send anyway'}
      </Button>
      {#if thinking}
        <Button size="sm" variant="secondary" disabled={busy} onclick={() => send(true)}>
          Send now
        </Button>
      {/if}
    {/if}
  </div>
</div>
