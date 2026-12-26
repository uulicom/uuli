<script lang="ts">
  import { onMount } from 'svelte';
  import { send, READ_FAILED } from '#lib/api.ts';
  import { AI_NAME } from '#lib/chats/progress.ts';
  import { prettyModelLabel } from '#lib/chats/models.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { askSettings } from '#lib/server/ask-provider.ts';

  type Settings = Awaited<ReturnType<typeof askSettings>>;
  let data = $state<Settings>();
  let busy = $state(false);
  let error = $state('');
  const profile = $derived(
    data?.profiles.find((p) => p.id === (data?.choice.profile || data?.primary))
  );
  const levels = $derived(profile?.efforts ?? []);
  const primary = $derived(data?.profiles.find((p) => p.id === data?.primary));
  const name = (p: Settings['profiles'][number]) => AI_NAME[p.cli] + ' · ' + p.label;
  onMount(() => {
    void send<Settings>('/api/pill', 'POST', { action: 'providers' })
      .then((s) => (data = s))
      .catch(() => (error = READ_FAILED));
  });
  async function save(profile: string, effort: string) {
    if (!data || busy) return;
    busy = true;
    try {
      const result = await send<{ ok: boolean }>('/api/pill', 'POST', {
        action: 'set-provider',
        profile,
        effort
      });
      if (!result.ok) throw Error();
      data.choice = { profile, effort };
      error = '';
    } catch {
      error = 'Couldn’t save. Check that this profile is connected.';
    } finally {
      busy = false;
    }
  }
</script>

<div class="space-y-3 px-4 py-3" id="ask-provider" tabindex="-1">
  <div>
    <h3 class="text-body font-medium">Ask Uuli</h3>
    <p class="text-content-muted text-small mt-0.5">
      Choose which AI receives your HUD questions and any screenshots you include. Your regular
      chats keep their settings.
    </p>
  </div>
  {#if data?.profiles.length || data?.choice.profile}
    <div class="flex flex-wrap gap-3">
      <div class="min-w-0 flex-1 basis-52">
        <div class="text-small text-content-secondary mb-1">Provider</div>
        <Dropdown
          class="w-full"
          label="Ask Uuli provider"
          value={data.choice.profile}
          disabled={busy}
          options={[
            { value: '', label: primary ? 'Follow primary · ' + name(primary) : 'Follow primary' },
            ...data.profiles.map((p) => ({
              value: p.id,
              label: name(p) + (p.disabled ? ' (sign in)' : ''),
              disabled: p.disabled
            })),
            ...(!profile && data.choice.profile
              ? [{ value: data.choice.profile, label: 'Profile unavailable', disabled: true }]
              : [])
          ]}
          onchange={(v) => save(v, '')}
        />
      </div>
      <div class="min-w-0 flex-1 basis-40">
        <div class="text-small text-content-secondary mb-1">Reasoning</div>
        <Dropdown
          class="w-full"
          label="Ask Uuli reasoning"
          disabled={busy || !levels.length || profile?.disabled}
          value={levels.includes(data.choice.effort) ? data.choice.effort : ''}
          options={[
            {
              value: '',
              label: levels.length
                ? 'Lowest available · ' + prettyModelLabel(levels[0])
                : 'Provider default'
            },
            ...levels.map((value) => ({ value, label: prettyModelLabel(value) }))
          ]}
          onchange={(v) => save(data!.choice.profile, v)}
        />
      </div>
    </div>
    {#if !profile || profile.disabled}<p class="text-small text-content-muted">
        Reconnect this profile or choose another to use Ask Uuli.
      </p>{/if}
  {:else if data}<p class="text-small text-content-muted">
      Connect an AI to choose a provider.
    </p>{/if}
  {#if error}<p role="alert" class="text-small text-content-muted">{error}</p>{/if}
</div>
