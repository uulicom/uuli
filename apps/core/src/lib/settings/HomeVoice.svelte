<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import VoiceKeys from './VoiceKeys.svelte';
  import {
    activeShortcut,
    voiceBridge,
    type Binding,
    type VoicePreferences
  } from './voice-shortcut.ts';

  const actions: Binding[] = ['dictation', 'voice'];
  let settings = $state<VoicePreferences>();
  const dictate = $derived(activeShortcut(settings, 'dictation'));
  const agent = $derived(activeShortcut(settings, 'voice'));
  const assigned = $derived(!!(settings?.voice || settings?.dictation));
  const both = $derived(!!(dictate && agent));

  onMount(() => {
    if (!voiceBridge) return;
    let revision = 0;
    async function read() {
      const id = ++revision;
      const value = await voiceBridge?.invoke('pill_settings', {}).catch(() => undefined);
      if (revision === id) settings = value;
    }
    void read();
    window.addEventListener('focus', read);
    window.addEventListener('uuli-pill-settings', read);
    return () => {
      revision++;
      window.removeEventListener('focus', read);
      window.removeEventListener('uuli-pill-settings', read);
    };
  });
</script>

<section aria-labelledby="other-apps" class="text-small text-content-secondary grid min-w-0 gap-3">
  <h2 id="other-apps" class="text-body text-content-primary flex items-center gap-2 font-semibold">
    <Icon name="mic" size={16} class="text-content-muted" />
    Voice in other apps
  </h2>
  {#if assigned}
    <ul class="flex flex-wrap gap-x-6 gap-y-2">
      {#each actions as key}
        {const label = $derived(key === 'dictation' ? dictate : agent)}
        <li class="flex flex-wrap items-center gap-2">
          {#if label}
            Hold <VoiceKeys {label} />
            {key === 'dictation' ? 'to dictate' : 'to ask Uuli'}
          {:else}
            {key === 'dictation' ? 'Dictation' : 'Ask Uuli'}
            <span class="text-content-muted">
              {settings?.[key] ? 'Unavailable' : 'Not set'}
            </span>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p>Type faster with dictation or ask Uuli about something you point to on screen.</p>
  {/if}
  <a
    href="/home/voice"
    class="text-accent-label inline-flex w-fit items-center gap-1.5 font-semibold hover:underline"
  >
    {both ? 'Voice walkthrough' : assigned ? 'Finish voice setup' : 'Set up voice'}
    <Icon name="arrow-right" size={15} />
  </a>
</section>
