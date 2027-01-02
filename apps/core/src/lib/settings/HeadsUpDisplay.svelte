<script lang="ts">
  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Microphone from '#lib/voice/Microphone.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import VoiceKeys from './VoiceKeys.svelte';
  import {
    ModifierRecorder,
    shortcutLabel,
    voiceShortcut,
    voiceBridge as bridge,
    type Binding,
    type VoicePreferences
  } from './voice-shortcut.ts';
  let {
    guided = false,
    settings = $bindable<VoicePreferences>(),
    editing = $bindable(false)
  }: {
    guided?: boolean;
    settings?: VoicePreferences;
    editing?: boolean;
  } = $props();
  type Shortcut = Binding | 'cancel';
  const bindings: Shortcut[] = ['dictation', 'voice', 'cancel'];
  const cancelLabel = $derived(shortcutLabel(settings?.cancel ?? 'Escape'));
  let modifier = new ModifierRecorder();
  let pressed = $state('');
  let saving = $state(false);
  let recording = $state<Shortcut | null>(null);
  let error = $state('');
  let revision = 0;
  $effect(() => {
    editing = saving || recording !== null;
  });

  async function update(
    args: {
      shown?: boolean;
      voice?: string;
      dictation?: string;
      cancel?: string;
      forgetApp?: string;
    } = {}
  ) {
    if (!bridge) return;
    const request = ++revision;
    saving = true;
    error = '';
    try {
      const result = await bridge.invoke('pill_settings', args);
      if (request === revision) settings = result;
    } catch (reason) {
      if (request !== revision) return;
      if (reason === 'taken') error = 'That shortcut is in use. Try a different combination.';
      else if (reason === 'duplicate')
        error = 'Ask Uuli, Dictation and Cancel each need a different shortcut.';
      else if (reason === 'invalid')
        error = 'Try a modifier by itself, a combination or F1 to F20.';
      else if (reason === 'reserved') error = 'Control + Option + U already opens Ask Uuli.';
      else error = 'Uuli could not load or save these settings. Try again.';
    } finally {
      if (request === revision) saving = false;
    }
  }

  onMount(() => {
    const refresh = () => void update();
    refresh();
    window.addEventListener('uuli-pill-settings', refresh);
    return () => window.removeEventListener('uuli-pill-settings', refresh);
  });

  function choose(name: Shortcut) {
    error = '';
    pressed = '';
    modifier = new ModifierRecorder();
    recording = recording === name ? null : name;
  }

  function record(e: KeyboardEvent) {
    if (!recording) return;
    if (e.key === 'Tab' && !e.metaKey && !e.altKey && !e.ctrlKey) {
      recording = null;
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (e.key === 'Escape') {
      recording = null;
      error = '';
      return;
    }
    const single = modifier.record(e);
    if (single) return saveShortcut(single);
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) {
      pressed = [
        e.ctrlKey && 'Control',
        e.altKey && 'Alt',
        e.shiftKey && 'Shift',
        e.metaKey && 'Command'
      ]
        .filter(Boolean)
        .join('+');
      return;
    }
    if (e.type !== 'keydown') return;
    const voice = voiceShortcut(e);
    if (!voice) {
      error = 'Try a modifier by itself, a combination or F1 to F20.';
      return;
    }
    saveShortcut(voice);
  }

  function saveShortcut(value: string) {
    if (!recording) return;
    void update({ [recording]: value });
    recording = null;
  }

  $effect(() => {
    if (!recording) return;
    const cancel = () => {
      recording = null;
      error = '';
    };
    const existing = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      if (key && [settings?.voice, settings?.dictation].includes(key)) saveShortcut(key);
    };
    const timer = setTimeout(cancel, 30_000);
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest('.listening'))) cancel();
    };
    const listen = (capture: boolean) =>
      void bridge?.invoke('pill_settings', { capture }).catch(() => {});
    listen(true);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('uuli-bound-shortcut', existing);
    window.addEventListener('keyup', record, true);
    window.addEventListener('keydown', record, true);
    window.addEventListener('blur', cancel);
    return () => {
      clearTimeout(timer);
      listen(false);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('uuli-bound-shortcut', existing);
      window.removeEventListener('keyup', record, true);
      window.removeEventListener('keydown', record, true);
      window.removeEventListener('blur', cancel);
    };
  });
</script>

{#if !guided}
  <div id="show-pill" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Show Uuli over my apps</div>
      <p class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {#if bridge && import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV}
          The circle with a mint outline belongs to Uuli Dev. You can still use both voice shortcuts
          when it’s hidden.
        {:else if bridge}
          Keep the floating Uuli circle on screen. When it’s off, <VoiceKeys
            size="sm"
            label="Control + Option + U"
          /> still opens Ask Uuli.
        {:else}
          Change the heads-up display and voice shortcut in the installed Uuli app on your Mac.
        {/if}
      </p>
    </div>
    <Toggle
      checked={settings?.shown ?? false}
      disabled={!settings || saving}
      label="Show Uuli over my apps"
      onchange={(shown) => {
        recording = null;
        void update({ shown });
      }}
    />
  </div>
{/if}
{#if bridge}
  <div id="microphone" tabindex="-1"><Microphone /></div>
  {#each bindings.filter((key) => !guided || key !== 'cancel') as name (name)}
    {const agent = $derived(name === 'voice')}
    {const cancel = $derived(name === 'cancel')}
    {const title = $derived(cancel ? 'Cancel' : agent ? 'Ask Uuli' : 'Dictation')}
    {const keys = $derived(settings?.[name] ?? (cancel ? 'Escape' : null))}
    {const choosing = $derived(recording === name)}
    {const suggestion = $derived(agent ? 'Command+ArrowDown' : 'Command+ArrowUp')}
    {const suggested = $derived(
      guided && settings && !keys && settings[agent ? 'dictation' : 'voice'] !== suggestion
    )}
    {const shownKeys = $derived(choosing ? pressed : suggested ? suggestion : keys)}
    {const active = $derived(cancel || (agent ? settings?.active : settings?.dictationActive))}
    <div
      id={cancel ? 'cancel-shortcut' : agent ? 'ask-shortcut' : 'dictation-shortcut'}
      tabindex="-1"
      class="shortcut-row"
    >
      <div class="shortcut grid items-center gap-4 px-4 py-4">
        <div class="min-w-0">
          <h3 class="text-reading font-semibold">{title}</h3>
          {#if choosing}
            <p class="text-small text-content-secondary mt-1" role="status">
              Press a shortcut or release a single modifier to save it. Escape cancels.
            </p>
          {:else}
            <p class="text-content-secondary text-small mt-1 max-w-[34rem]">
              {cancel
                ? 'Stop Ask Uuli or Dictation and dismiss the pill, even while another app has focus.'
                : agent
                  ? `Hold to speak and draw on the window. Release to ask Uuli. ${cancelLabel} cancels.`
                  : 'Hold to speak. Release to type at your cursor and copy your words to the clipboard. Typing requires Accessibility.'}
            </p>
            {#if keys && ['Command', 'Alt', 'Control', 'Shift'].includes(keys)}
              <p class="text-small text-content-secondary mt-1">
                Hold {shortcutLabel(keys)} alone until Uuli responds. Using it with other keys can interrupt
                the hold.
              </p>
            {/if}
            {#if keys && !active}
              <p class="text-small text-status-caution-label mt-1 font-medium">
                Unavailable. Choose a different shortcut.
              </p>
            {/if}
          {/if}
        </div>
        {#if choosing || shownKeys}
          <div
            class={[
              'shortcut-panel bg-surface-page border-border-control rounded-12 border',
              { listening: choosing }
            ]}
            role="group"
            aria-label="{title} shortcut"
          >
            <div class="flex flex-wrap items-center justify-center gap-3 px-2 py-3">
              {#if suggested && !choosing}
                <span class="text-content-muted text-small">Suggested</span>
              {/if}
              {#if shownKeys}
                <VoiceKeys size="lg" label={shortcutLabel(shownKeys)} />
              {:else}
                <span class="text-accent-label grid h-9 place-items-center font-medium">
                  Press keys…
                </span>
              {/if}
            </div>
            <div class="actions border-border-subtle grid border-t">
              {#if choosing}
                <Button
                  variant="quiet"
                  size="sm"
                  aria-label={`Cancel for ${title}`}
                  onclick={() => choose(name)}
                >
                  Cancel recording
                </Button>
              {:else if suggested}
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={saving}
                  aria-label={`Record shortcut for ${title}`}
                  onclick={() => choose(name)}
                >
                  Record shortcut
                </Button>
                <Button
                  variant="quiet"
                  size="sm"
                  class="text-accent-label!"
                  disabled={saving}
                  aria-label={`Use ${shortcutLabel(suggestion)} for ${title}`}
                  onclick={() => update({ [name]: suggestion })}
                >
                  Use shortcut
                </Button>
              {:else}
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={saving || (cancel && keys === 'Escape')}
                  aria-label={cancel ? 'Reset Cancel to Escape' : `Remove ${title} shortcut`}
                  onclick={() => update({ [name]: '' })}
                >
                  {cancel ? 'Reset' : 'Remove'}
                </Button>
                <Button
                  variant="quiet"
                  size="sm"
                  class="text-accent-label!"
                  disabled={saving}
                  aria-label={`Record shortcut for ${title}`}
                  onclick={() => choose(name)}
                >
                  Record shortcut
                </Button>
              {/if}
            </div>
          </div>
        {:else}
          <Button
            variant="secondary"
            size="sm"
            class="justify-self-end"
            disabled={!settings || saving}
            aria-label={`Record shortcut for ${title}`}
            onclick={() => choose(name)}
          >
            Record shortcut
          </Button>
        {/if}
      </div>
    </div>
  {/each}
  {#if !guided && settings?.appChoices?.length}
    <div id="remembered-apps" class="px-4 py-4">
      <h3 class="text-reading font-semibold">Remembered apps</h3>
      <p class="text-small text-content-secondary mt-1">
        Ask Uuli opens these apps when it hears these names. If a closer match appears, it’ll ask
        again.
      </p>
      {#each settings.appChoices as choice (choice.key)}
        <div class="mt-3 flex items-center justify-between gap-3">
          <span class="text-body break-words min-w-0">
            “{choice.heard}” → <strong>{choice.name}</strong>
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={saving}
            onclick={() => update({ forgetApp: choice.key })}
          >
            Forget
          </Button>
        </div>
      {/each}
    </div>
  {/if}
  {#if error}
    <p class="text-status-danger-label text-small px-4 py-3" role="alert">
      {error}
      {#if !settings}<button class="underline" onclick={() => update()}>Try again</button>{/if}
    </p>
  {/if}
{/if}

<style>
  .shortcut-row {
    container-type: inline-size;
  }
  .shortcut {
    grid-template-columns: minmax(0, 1fr) 16.5rem;
    column-gap: 1.5rem;
  }
  .listening {
    border-color: var(--color-accent-label);
  }
  .listening .actions {
    grid-template-columns: 1fr;
  }
  .actions {
    grid-template-columns: 2fr 3fr;
  }
  .actions :global(button) {
    block-size: 2.25rem;
    border-radius: 0;
    outline-offset: -3px;
  }
  .actions :global(button:first-child) {
    border-end-start-radius: var(--radius-12);
  }
  .actions :global(button:last-child) {
    border-inline-start: 1px solid var(--color-border-subtle);
    border-end-end-radius: var(--radius-12);
  }
  @container (max-width: 32rem) {
    .shortcut {
      grid-template-columns: minmax(0, 1fr);
      row-gap: 0.75rem;
    }
  }
</style>
