<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { onDestroy } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import { MicrophoneError } from './inputs.ts';
  import { openMicMeter } from './mic-test.ts';

  let { disabled }: { disabled: boolean } = $props();
  let test = $state.raw<AbortController>();
  let level = $state(0);
  let message = $state('');
  let error = $state('');
  let frame: number | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;

  function stop(result = '') {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    clearTimeout(limit);
    test?.abort();
    test = undefined;
    level = 0;
    message = result;
  }
  onDestroy(stop);

  async function start() {
    const controller = new AbortController();
    test = controller;
    error = '';
    message = 'Opening microphone…';
    let heard = false;
    try {
      const read = await openMicMeter(controller.signal);
      if (!read || controller.signal.aborted) return;
      message = 'Speak to move the bar. The test stops after 15 seconds.';
      const started = performance.now();
      const measure = (now: number) => {
        try {
          level = read();
          if (!heard && level > 0) {
            heard = true;
            message = 'Sound detected';
          } else if (!heard && now - started > 2500) {
            message = 'No sound yet. Check that your microphone is unmuted.';
          }
          frame = requestAnimationFrame(measure);
        } catch {
          stop();
          error = 'Microphone disconnected. Choose another input and try again.';
        }
      };
      frame = requestAnimationFrame(measure);
      limit = setTimeout(
        () =>
          stop(
            heard
              ? 'Test finished. Sound detected.'
              : 'No sound detected. Check mute or choose another microphone.'
          ),
        15000
      );
    } catch (reason) {
      if (controller.signal.aborted) return;
      stop();
      error =
        reason instanceof MicrophoneError
          ? reason.message
          : reason instanceof DOMException && reason.name === 'NotAllowedError'
            ? platform.os === 'win32'
              ? 'Allow microphone access for desktop apps in Windows Settings → Privacy & security → Microphone, then try again.'
              : platform.os === 'linux'
                ? 'Check microphone access in your desktop settings and try again.'
                : 'Allow Uuli under System Settings → Privacy & Security → Microphone, then try again.'
            : 'Couldn’t test this microphone. Check the input and try again.';
    }
  }
</script>

<svelte:document
  onvisibilitychange={() => {
    if (document.hidden) stop();
  }}
/>
<Button
  size="sm"
  variant="secondary"
  disabled={!test && disabled}
  onclick={() => (test ? stop() : start())}
>
  {test ? 'Stop test' : 'Test mic'}
</Button>
{#if test || message || error}
  <div class="text-small text-content-secondary grid min-w-0 basis-full gap-2">
    {#if test}
      <div
        class="bg-surface-sunken h-2.5 overflow-hidden rounded-full"
        role="meter"
        aria-label="Microphone input level"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={level}
      >
        <div
          class="bar bg-status-success h-full rounded-full"
          style:transform="scaleX({level / 100})"
        ></div>
      </div>
    {/if}
    {#if error}
      <p class="text-status-danger-label" role="alert">{error}</p>
    {:else}
      <p role="status">{message}</p>
    {/if}
  </div>
{/if}

<style>
  .bar {
    transform-origin: 0% center;
  }
  .bar:dir(rtl) {
    transform-origin: 100% center;
  }
</style>
