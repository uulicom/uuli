<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import MicTest from './MicTest.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { MicrophoneError, voiceInputs, webInputs, selectedInput, type Inputs } from './inputs.ts';

  let { onpick, chatOnly = false }: { chatOnly?: boolean; onpick?: (name: string) => void } =
    $props();
  let devices = $state.raw<Inputs>();
  let selected = $derived(devices?.selected);
  let current = $derived(devices && selectedInput(devices));
  let system = $derived(devices?.inputs.find((d) => d.system));
  let choices = $derived([
    { uid: '', name: system ? 'System Default (' + system.name + ')' : 'System Default' },
    ...(devices?.inputs ?? [])
  ]);
  let error = $state('');
  let saving = $state(false);
  let list: HTMLDivElement | undefined = $state();
  let revision = 0;
  async function refresh(uid?: string, allow = false) {
    if (saving) return;
    const request = ++revision;
    saving = allow || uid !== undefined;
    try {
      const result = await (allow ? webInputs(undefined, true) : voiceInputs(uid));
      if (!result || !Array.isArray(result.inputs)) throw new Error();
      if (revision !== request) return;
      const initial = !devices;
      devices = result;
      error = '';
      if (saving) onpick?.(result.selected?.name ?? 'System Default');
      if (initial && onpick) {
        await tick();
        list?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
      }
    } catch (reason) {
      if (revision !== request) return;
      error =
        reason instanceof MicrophoneError
          ? reason.message
          : reason === 'disconnected'
            ? 'That microphone disconnected. Choose another input.'
            : saving
              ? 'Could not save the microphone. Try again.'
              : 'Could not list microphones.';
    } finally {
      if (revision === request) saving = false;
    }
  }
  onMount(() => {
    const reload = () => void refresh();
    reload();
    window.addEventListener('uuli-microphone', reload);
    window.addEventListener('focus', reload);
    navigator.mediaDevices?.addEventListener('devicechange', reload);
    return () => {
      revision++;
      window.removeEventListener('uuli-microphone', reload);
      window.removeEventListener('focus', reload);
      navigator.mediaDevices?.removeEventListener('devicechange', reload);
    };
  });
</script>

<div class={onpick ? 'px-2.5 py-2' : 'flex flex-wrap items-center gap-3 px-4 py-3'}>
  <div class={onpick ? 'mb-1 px-2' : 'min-w-0 flex-1 basis-48'}>
    <div class={onpick ? 'text-small text-content-muted font-medium' : 'text-body font-medium'}>
      Microphone
    </div>
    {#if !onpick}
      <p class="text-content-muted text-small mt-0.5">
        {chatOnly
          ? 'Choose an input for your next chat recording.'
          : 'Used for Dictation, Ask Uuli and chats. Applies to your next recording.'}
      </p>
    {/if}
    {#if chatOnly && devices?.needsAccess}
      <button
        type="button"
        disabled={saving}
        class="text-accent-label text-small underline"
        onclick={() => refresh(undefined, true)}
      >
        Allow microphone access to list inputs
      </button>
    {/if}
    {#if error}
      <p class="text-status-danger-label text-small" role="alert">
        {error}
        <button type="button" class="underline" onclick={() => refresh()}>Refresh</button>
      </p>
    {:else if devices && !current && (!chatOnly || selected)}
      <p class="text-status-danger-label text-small" role="status">
        {selected
          ? selected.name + ' is disconnected. Choose another input or reconnect it.'
          : 'No default input available.'}
        <button type="button" class="underline" onclick={() => refresh()}>Refresh</button>
      </p>
    {/if}
  </div>
  {#if onpick}
    <div
      class="max-h-[15rem] overflow-y-auto"
      bind:this={list}
      role="group"
      aria-label="Microphone"
    >
      {#each choices as choice (choice.uid)}
        {const active = $derived(choice.uid === (selected?.uid ?? ''))}
        <button
          type="button"
          class="text-small hover:bg-surface-card-hover rounded-8 flex w-full items-center justify-between gap-2 px-2 py-1.5 text-start {active
            ? 'bg-surface-inset font-medium'
            : ''}"
          aria-pressed={active}
          disabled={saving || !devices}
          onclick={() => refresh(choice.uid)}
        >
          <span class="truncate" title={choice.name}>{choice.name}</span>
          {#if active}<Icon name="check" size={15} class="text-accent" />{/if}
        </button>
      {/each}
    </div>
  {:else}
    <Dropdown
      label="Microphone"
      class="sm:max-w-72"
      disabled={saving || !devices}
      value={selected?.uid ?? ''}
      options={[
        ...(selected && !current
          ? [{ value: selected.uid, label: selected.name + ' (disconnected)', disabled: true }]
          : []),
        ...choices.map(({ uid, name }) => ({ value: uid, label: name }))
      ]}
      onchange={(uid) => void refresh(uid)}
    />
    {#key selected?.uid}
      <MicTest disabled={saving || (!current && (!chatOnly || !!selected))} />
    {/key}
  {/if}
</div>
