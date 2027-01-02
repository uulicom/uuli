<script lang="ts">
  import { onMount } from 'svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { alerts } from './alerts.ts';
  import type { QuietHours } from '@uuli/remote-protocol';
  let { portal }: { portal: HTMLElement } = $props();
  const options = [
    { value: 'grouped', label: 'Decisions and grouped replies' },
    { value: 'decisions', label: 'Decisions only' },
    { value: 'all', label: 'Every final reply' },
    { value: 'off', label: 'Off' }
  ] as const;
  let prefs = $state.raw<Awaited<ReturnType<typeof alerts>>['settings']>();
  const enabled = $derived(prefs?.phones.filter((p) => p.mode !== 'off') ?? []);
  let busy = $state(false);
  let issue = $state('');
  async function save(change: Parameters<typeof alerts>[0]) {
    if (busy) return;
    issue = '';
    busy = true;
    try {
      prefs = (await alerts(change)).settings;
    } catch {
      issue = 'Couldn’t update notifications. Check the phone connection.';
    } finally {
      busy = false;
    }
  }
  function update(hours: QuietHours | null) {
    if (hours && (!hours.start || !hours.end || hours.start === hours.end)) {
      issue = 'Choose different start and end times.';
      return;
    }
    void save({ type: 'alerts.quiet', hours });
  }
  onMount(() => {
    void save({ type: 'settings' });
  });
</script>

<details class="card p-3 text-small">
  <summary class="cursor-pointer text-body font-semibold">Notifications</summary>
  {#if prefs}
    {#each prefs.phones as phone (phone.id)}
      <div class="mt-3 grid gap-1">
        <span class="font-medium"><bdi>{phone.label}</bdi></span>
        {#if phone.mode === 'off'}
          <p class="text-content-secondary">Off. Turn on alerts on this phone.</p>
        {:else}
          <Dropdown
            {portal}
            label={'Notify ' + phone.label + ' about'}
            {options}
            value={phone.mode}
            disabled={busy}
            onchange={(mode) => save({ type: 'mode', deviceId: phone.id, mode })}
          />
          <p class="text-content-secondary">
            Encrypted previews {phone.previews ? 'on' : 'off'}. Change on your phone.
          </p>
        {/if}
      </div>
    {/each}
    {#if prefs.primary && enabled.length > 1}
      <div class="mt-3 grid gap-1">
        <span class="font-medium">Primary phone for sound</span>
        <Dropdown
          {portal}
          label="Primary phone for sound"
          disabled={busy}
          value={prefs.primary}
          options={enabled.map((p) => ({ label: p.label + ' · ' + p.id.slice(-6), value: p.id }))}
          onchange={(deviceId) => save({ type: 'primary', deviceId })}
        />
      </div>
    {/if}
    <div class="mt-3 grid gap-3 border-t border-border-subtle pt-3">
      <div class="flex items-center justify-between gap-2">
        <div>
          Quiet hours
          <p class="text-content-secondary">Computer time · {prefs.zone}</p>
        </div>
        <Toggle
          label="Quiet hours"
          checked={!!prefs.quiet}
          disabled={busy}
          onchange={(on) => update(on ? { start: '22:00', end: '08:00' } : null)}
        />
      </div>
      {#if prefs.quiet}
        {const hours = $derived(prefs.quiet)}
        <div class="flex flex-wrap gap-2">
          <label class="flex-1">
            From <input
              class="field w-full mt-1"
              type="time"
              disabled={busy}
              value={hours.start}
              onchange={(e) => update({ ...hours, start: e.currentTarget.value })}
            />
          </label>
          <label class="flex-1">
            Until <input
              class="field w-full mt-1"
              type="time"
              disabled={busy}
              value={hours.end}
              onchange={(e) => update({ ...hours, end: e.currentTarget.value })}
            />
          </label>
        </div>
      {/if}
      <div class="flex items-center justify-between gap-2">
        <span>Mute until tomorrow at 8 AM</span>
        <Toggle
          label="Mute until tomorrow"
          disabled={busy}
          checked={!!prefs.pausedUntil}
          onchange={(paused) => save({ type: 'alerts.pause', paused })}
        />
      </div>
      <p class="text-content-secondary">Muted requests still appear in Inbox.</p>
    </div>
  {/if}
  {#if issue}<p role="status" class="mt-2">{issue}</p>{/if}
</details>
