<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { onMount, tick } from 'svelte';
  import { send } from '#lib/api.ts';
  import Button, { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import HeadsUpDisplay from '#lib/settings/HeadsUpDisplay.svelte';
  import PillSees from '#lib/settings/PillSees.svelte';
  import DrawingPractice from '#lib/settings/DrawingPractice.svelte';
  import VoiceKeys from '#lib/settings/VoiceKeys.svelte';
  import {
    activeShortcut,
    shortcutLabel,
    voiceBridge,
    type VoicePreferences
  } from '#lib/settings/voice-shortcut.ts';

  let settings = $state<VoicePreferences>();
  let editing = $state(false);
  let practice = $state(false);
  let access = $state<boolean | null>();
  let openFailed = $state(false);
  let main: HTMLElement;
  let heading = $state<HTMLHeadingElement>();
  const dictate = $derived(activeShortcut(settings, 'dictation'));
  const agent = $derived(activeShortcut(settings, 'voice'));

  onMount(() => {
    if (platform.os === 'linux' || !voiceBridge) return;
    let revision = 0;
    async function check() {
      const request = ++revision;
      const result = await send<{ allowed: boolean | null }>('/api/pill', 'POST', {
        action: 'typing-access'
      }).catch(() => null);
      if (request === revision) access = result?.allowed ?? null;
    }
    void check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  });

  async function openAccess() {
    const result = await send<{ ok: boolean }>('/api/setup', 'POST', {
      open: 'accessibility'
    }).catch(() => null);
    openFailed = !result?.ok;
  }

  async function changeStep(next: boolean) {
    practice = next;
    await tick();
    main.scrollTop = 0;
    heading?.focus({ preventScroll: true });
  }
</script>

<svelte:head><title>Voice setup | Uuli</title></svelte:head>

<main bind:this={main} class="h-full overflow-y-auto">
  <div class="mx-auto grid max-w-[46rem] gap-4 px-6 pt-7 pb-8 md:px-9">
    <div class="text-content-secondary text-small flex items-center justify-between">
      <a href="/home" class="hover:text-content-primary inline-flex items-center gap-1.5">
        <Icon name="arrow-right" class="rotate-180" size={15} /> Home
      </a>
      {#if platform.os !== 'linux'}<div class="flex items-center gap-2">
          Step {practice ? 2 : 1} of 2
          <span class="progress bg-accent rounded-full"></span>
          <span class="progress rounded-full {practice ? 'bg-accent' : 'bg-border-control'}"></span>
        </div>{/if}
    </div>
    {#if platform.os === 'linux'}
      <header>
        <h1 class="text-title font-bold">Speak in a chat</h1>
        <p class="text-content-secondary text-reading mt-1">
          Uuli uses your computer’s default microphone and transcribes your words here.
        </p>
      </header>
      <ol class="text-body grid list-decimal gap-2 ps-5">
        <li>In a chat, press the microphone. Allow access until you quit Uuli.</li>
        <li>Hold the microphone while you speak. Let go to review your words.</li>
        <li>Add the words to your message, edit them and send when you’re ready.</li>
      </ol>
      <a class="text-accent-label text-small font-semibold hover:underline" href="/settings#speech">
        Voice settings
      </a>
    {:else}
      <header>
        <h1 bind:this={heading} tabindex="-1" class="text-title font-bold outline-none">
          {practice ? 'Speak, point and draw' : 'Set up voice shortcuts'}
        </h1>
        <p class="text-content-secondary text-reading mt-1">
          {practice
            ? 'Use these shortcuts while you’re working in another app.'
            : voiceBridge
              ? 'Choose a microphone and a different shortcut for each action. Changes save as you go.'
              : 'Open Uuli on your Mac to choose your microphone and shortcuts. You can preview the gestures here.'}
        </p>
      </header>
      {#if !practice}
        {#if voiceBridge}
          <div class="card divide-border-subtle divide-y">
            <HeadsUpDisplay guided bind:settings bind:editing />
          </div>
          <section class="grid gap-1">
            <h2 class="text-body font-semibold">Before you speak</h2>
            <p class="text-content-secondary text-small">
              Allow microphone access when macOS asks. Wait for the listening sound before you
              speak.
            </p>
            {#if access === true}
              <p class="text-status-success-label text-small flex items-center gap-1.5">
                <Icon name="check" size={15} /> Accessibility is on for typing in other apps.
              </p>
            {:else if access !== undefined}
              <p class="text-content-secondary text-small">
                {access === null ? 'Uuli couldn’t check Accessibility.' : 'Accessibility is off.'} To
                type at your cursor, enable Uuli in System Settings under Privacy &amp; Security → Accessibility.
              </p>
              <div class="mt-1">
                <Button size="sm" variant="secondary" onclick={openAccess}>
                  Open Accessibility
                </Button>
              </div>
              {#if openFailed}<p role="alert" class="text-small text-status-danger-label">
                  Couldn’t open System Settings. Follow the steps above.
                </p>{/if}
            {/if}
          </section>
        {/if}
      {:else}
        <div class="card divide-border-subtle divide-y">
          <section class="grid gap-2 p-4">
            <h2 class="text-heading flex flex-wrap items-center gap-2 font-semibold">
              <Icon name="mic" size={17} /> Dictate {#if dictate}<VoiceKeys label={dictate} />{/if}
            </h2>
            {#if !dictate}<p class="text-small text-content-muted">
                Set a Dictation shortcut on your Mac to try this.
              </p>{/if}
            <p class="text-body text-content-secondary">
              Click in Notes. Hold your shortcut, wait for the sound and speak. Release to type. If
              the cursor moves, paste your words with <VoiceKeys size="sm" label="Command + V" />.
            </p>
          </section>
          <section class="grid gap-2 p-4">
            <h2 class="text-heading flex flex-wrap items-center gap-2 font-semibold">
              <Icon name="sparkle" size={17} /> Ask Uuli {#if agent}<VoiceKeys label={agent} />{/if}
            </h2>
            {#if !agent}<p class="text-small text-content-muted">
                Set an Ask Uuli shortcut on your Mac to try this.
              </p>{/if}
            <p class="text-body text-content-secondary">
              Hold your shortcut and ask after the sound. While holding, click to point or drag to
              circle, underline or cross something out. Release to send. {shortcutLabel(
                settings?.cancel ?? 'Escape'
              )} cancels.
            </p>
            <DrawingPractice />
          </section>
          {#if voiceBridge}
            <PillSees />
          {/if}
        </div>
        <p class="text-small text-content-secondary">
          Ask Uuli needs <a class="text-accent-label underline" href="/settings#connect">
            an AI connection
          </a>. To ask about your screen, your AI also needs
          <a class="text-accent-label underline" href="/settings#access">full text access</a>.
        </p>
      {/if}
      <footer class="flex flex-wrap items-center justify-between gap-3">
        {#if practice}
          <Button variant="secondary" onclick={() => changeStep(false)}>Back to shortcuts</Button>
          <a
            class="pressable inline-flex h-8.5 items-center rounded-10 px-3.5 {LOOK.primary}"
            href="/home"
          >
            Done
          </a>
        {:else}
          <a class="text-accent-label text-small hover:underline" href="/settings#pill">
            All voice settings
          </a>
          <Button
            disabled={editing}
            variant={editing ? 'secondary' : 'primary'}
            onclick={() => changeStep(true)}
          >
            {dictate && agent ? 'Try it out' : 'Preview the gestures'}
            <Icon name="arrow-right" size={16} />
          </Button>
        {/if}
      </footer>
    {/if}
  </div>
</main>

<style>
  .progress {
    block-size: 0.25rem;
    inline-size: 2rem;
  }
</style>
