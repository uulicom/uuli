<script lang="ts">
  import { onMount } from 'svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Microphone from '#lib/voice/Microphone.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import VoiceKeys from './VoiceKeys.svelte';
  import {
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
  const modifiers = [
    'Control+Alt',
    'Control+Shift',
    'Alt+Shift',
    'Command+Shift',
    'Control+Command',
    'Alt+Command',
    'Control+Alt+Shift',
    'Control',
    'Alt',
    'Command'
  ].map((value) => ({ value, label: shortcutLabel(value) }));
  const keyOptions = [
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Space',
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  ].map((k) => ({
    value: k.length > 1 ? k : (/\d/.test(k) ? 'Digit' : 'Key') + k,
    label: shortcutLabel(k)
  }));
  let modifier = $state('Command');
  let key = $state('ArrowDown');
  const selection = $derived(modifier + '+' + key);
  // The recorder can capture more modifiers than the picker lists.
  const modifierOptions = $derived(
    modifiers.some((m) => m.value === modifier)
      ? modifiers
      : [...modifiers, { value: modifier, label: shortcutLabel(modifier) }]
  );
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
        error = 'Choose a modifier and a letter, number, arrow or Space.';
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
    const saved = settings?.[name];
    const parts =
      (name === 'cancel' && (!saved || saved === 'Escape') ? 'Control+Shift+KeyX' : saved)?.split(
        '+'
      ) ?? [];
    key = parts.pop() ?? (name === 'voice' ? 'ArrowDown' : 'ArrowUp');
    modifier = parts.join('+') || 'Command';
    recording = recording === name ? null : name;
  }

  function record(e: KeyboardEvent) {
    if (!recording) return;
    if (
      e.key === 'Tab' ||
      (e.target instanceof HTMLElement &&
        e.target.closest('[role=combobox],[role=listbox]') &&
        ((!e.altKey && !e.metaKey && !e.ctrlKey) ||
          e.target.getAttribute('aria-expanded') === 'true')) ||
      (e.key === 'Enter' && e.target instanceof HTMLButtonElement)
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat || ['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return;
    if (e.key === 'Escape') {
      recording = null;
      error = '';
      return;
    }
    const voice = voiceShortcut(e);
    if (!voice) {
      error = 'Hold Command, Control or Option and press a letter, number, arrow or Space.';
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
    window.addEventListener('keydown', record, true);
    window.addEventListener('blur', cancel);
    return () => {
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
    {@const agent = name === 'voice'}
    {@const cancel = name === 'cancel'}
    {@const title = cancel ? 'Cancel' : agent ? 'Ask Uuli' : 'Dictation'}
    {@const keys = settings?.[name] ?? (cancel ? 'Escape' : null)}
    {@const choosing = recording === name}
    {@const suggestion = agent ? 'Command+ArrowDown' : 'Command+ArrowUp'}
    {@const suggested =
      guided && settings && !keys && settings[agent ? 'dictation' : 'voice'] !== suggestion}
    {@const shownKeys = choosing ? selection : suggested ? suggestion : keys}
    {@const active = cancel || (agent ? settings?.active : settings?.dictationActive)}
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
              Press a shortcut for {title}, or choose the keys below.
            </p>
            <div class="mt-3 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2">
              <Dropdown
                size="sm"
                label="{title} modifiers"
                options={modifierOptions}
                bind:value={modifier}
              />
              <span class="text-content-muted">+</span>
              <Dropdown size="sm" label="{title} key" options={keyOptions} bind:value={key} />
            </div>
          {:else}
            <p class="text-content-secondary text-small mt-1 max-w-[34rem]">
              {cancel
                ? 'Stop Ask Uuli or Dictation and dismiss the pill, even while another app has focus.'
                : agent
                  ? `In another app, hold to speak and draw on the window. Release to ask Uuli. ${cancelLabel} cancels.`
                  : 'Hold to speak. Release to type at your cursor and copy your words to the clipboard. Typing requires Accessibility.'}
            </p>
            {#if keys && !active}
              <p class="text-small text-status-caution-label mt-1 font-medium">
                Unavailable. Choose a different shortcut.
              </p>
            {/if}
          {/if}
        </div>
        {#if shownKeys}
          <div
            class="shortcut-panel bg-surface-page border-border-control rounded-12 border"
            role="group"
            aria-label="{title} shortcut"
          >
            <div class="flex flex-wrap items-center justify-center gap-3 px-2 py-3">
              {#if suggested && !choosing}
                <span class="text-content-muted text-small">Suggested</span>
              {/if}
              <VoiceKeys size="lg" label={shortcutLabel(shownKeys)} />
            </div>
            <div class="actions border-border-subtle grid border-t">
              {#if choosing}
                <Button
                  variant="quiet"
                  size="sm"
                  aria-label={`Cancel for ${title}`}
                  onclick={() => choose(name)}
                >
                  Cancel
                </Button>
                <Button
                  variant="quiet"
                  class="text-accent-label!"
                  size="sm"
                  onclick={() => saveShortcut(selection)}
                >
                  Save shortcut
                </Button>
              {:else if suggested}
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={saving}
                  aria-label={`Choose keys for ${title}`}
                  onclick={() => choose(name)}
                >
                  Choose keys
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
                  aria-label={`Change shortcut for ${title}`}
                  onclick={() => choose(name)}
                >
                  Change shortcut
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
            aria-label={`Set shortcut for ${title}`}
            onclick={() => choose(name)}
          >
            Set shortcut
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
