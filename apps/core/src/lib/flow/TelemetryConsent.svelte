<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  let {
    choose,
    busy = false,
    daily
  }: { choose: (enabled: boolean) => void; busy?: boolean; daily?: 'preview' | 'live' } = $props();
  let prompt: HTMLDialogElement;
  let question: HTMLHeadingElement;
  onMount(() => {
    prompt.showModal();
    question.focus({ preventScroll: true });
    return () => prompt.close();
  });
</script>

<dialog
  bind:this={prompt}
  aria-labelledby="report-title"
  aria-describedby="report-info"
  oncancel={(e) => {
    e.preventDefault();
    if (!busy) choose(false);
  }}
  class="bg-surface-card text-content-primary border-border-subtle shadow-3 rounded-16 m-auto w-[min(29rem,94vw)] border p-6"
>
  <div
    class="bg-accent-surface text-accent-label mb-4 inline-flex size-11 items-center justify-center rounded-full"
  >
    <Icon name="activity" size={23} />
  </div>
  <h2 bind:this={question} tabindex="-1" id="report-title" class="text-title font-semibold">
    {daily ? 'Include this device in Uuli’s daily active count?' : 'Help us make Uuli better?'}
  </h2>
  <div id="report-info" class="text-reading text-content-secondary mt-2 grid gap-3">
    {#if daily}
      <p>
        This update adds an optional count of how many installations are used each day. It’s off
        until you say yes.
      </p>
      <p>
        {daily === 'preview'
          ? 'Dev records the day on this device only. Nothing is sent.'
          : 'Uuli verifies its version, build and platform with telemetry.uuli.com to count daily use. No device ID or personal content is sent.'}
        Counting pauses in Private mode.
      </p>
    {:else}
      <p>
        When Uuli or an AI run fails, automatically send Uuli a report with the error code, timing
        and device details.
      </p>
      <p>
        Reports leave out your name, chats, files and paths. We don’t track you across sessions.
      </p>
    {/if}
    <p class="text-small text-content-muted">
      {daily ? 'Change this anytime' : 'View the last report or change this'} in Settings → Diagnostics.
    </p>
  </div>
  <div class="mt-6 flex flex-wrap justify-end gap-2">
    {#if daily}
      <Button variant="secondary" class="flex-1" disabled={busy} onclick={() => choose(false)}>
        Keep off
      </Button>
      <Button variant="secondary" class="flex-1" disabled={busy} onclick={() => choose(true)}>
        Turn on
      </Button>
    {:else}
      <Button variant="secondary" disabled={busy} onclick={() => choose(false)}>No thanks</Button>
      <Button
        class="bg-accent! text-content-inverted! hover:brightness-110"
        disabled={busy}
        onclick={() => choose(true)}
      >
        Yes, help improve Uuli
      </Button>
    {/if}
  </div>
</dialog>

<style>
  h2:focus {
    outline: none;
  }

  dialog::backdrop {
    background: color-mix(in srgb, var(--color-surface-window) 70%, transparent);
    backdrop-filter: blur(5px);
  }
</style>
