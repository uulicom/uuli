<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from '#lib/api.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { teamProfiles } from '#lib/permits/run-access.ts';
  import { AI_NAME } from './progress.ts';
  import {
    modelOf,
    withPin,
    defaultEfforts,
    prettyModelLabel,
    type ModelChoice,
    type ChatModels
  } from './models.ts';

  let {
    models,
    value = $bindable(),
    choices = $bindable({}),
    compact = false
  }: {
    models?: ChatModels;
    value: Record<string, string>;
    choices?: Record<string, ModelChoice>;
    compact?: boolean;
  } = $props();
  let loaded = $state.raw<ChatModels>();
  onMount(() => {
    if (!models)
      void get<ChatModels>('/api/chat-models')
        .then((data) => (loaded = data))
        .catch(() => {});
  });
  const logins = $derived(teamProfiles((models ?? loaded)?.profiles ?? []));
  const groups = $derived(
    Object.entries(AI_NAME).flatMap(([cli, name]) => {
      const choices = logins.filter((p) => p.cli === cli);
      const missing = !!value[cli] && !choices.some((p) => p.profileId === value[cli]);
      return choices.length > 1 || missing || (choices.length && !compact)
        ? [{ cli, name, choices, missing }]
        : [];
    })
  );
  function chooseLogin(cli: string, id: string) {
    delete choices[cli];
    if (id) value[cli] = id;
    else delete value[cli];
  }
  function configure(cli: string, id: string, model: string, effort: string) {
    value[cli] = id;
    if (model || effort) choices[cli] = { model, effort };
    else delete choices[cli];
  }
</script>

{#if groups.length}
  <div class="grid min-w-0 gap-2">
    <h3 class="font-semibold">{compact ? 'Team logins' : 'Team defaults'}</h3>
    <p class="text-small text-content-secondary">
      Choose defaults for unnamed teammates in this folder. You can change them when you approve a
      team.
    </p>
    {#each groups as group (group.cli)}
      {const login = $derived(
        value[group.cli] || (group.choices.length === 1 ? group.choices[0].profileId : '')
      )}
      {const active = $derived(
        models?.profiles.find((p) => p.cli === group.cli && p.id === login && !group.missing)
      )}
      {const pick = $derived(choices[group.cli])}
      {const model = $derived(active && modelOf(active, pick?.model ? pick : active.saved))}
      <div class="grid min-w-0 gap-2">
        <label class="grid min-w-0 items-center grid-cols-[7rem_minmax(0,1fr)] gap-2">
          {group.name}
          <Dropdown
            label={group.name + ' team login'}
            value={value[group.cli] ?? ''}
            onchange={(id) => chooseLogin(group.cli, id)}
            options={[
              {
                value: '',
                label:
                  group.choices.length === 1
                    ? 'Use ' + group.choices[0].label + ' when available'
                    : 'Ask when multiple logins are available'
              },
              ...group.choices.map((p) => ({ value: p.profileId, label: p.label })),
              ...(group.missing
                ? [{ value: value[group.cli], label: 'Unavailable login', disabled: true }]
                : [])
            ]}
          />
        </label>
        {#if !compact && active && (active.models.length || model?.efforts.length || pick?.model || pick?.effort)}
          <div class="grid grid-cols-2 gap-2 min-w-0">
            <label class="grid min-w-0 gap-1">
              <span class="text-caption text-content-secondary">Model</span>
              <Dropdown
                label={group.name + ' team model'}
                size="sm"
                value={pick?.model ?? ''}
                onchange={(id) => configure(group.cli, login, id, '')}
                options={[
                  { value: '', label: 'Default' },
                  ...active.models.map((m) => ({
                    value: m.id,
                    label: m.label || prettyModelLabel(m.id)
                  })),
                  ...(pick?.model && !model
                    ? [{ value: pick.model, label: pick.model + ' (not listed)', disabled: true }]
                    : [])
                ]}
              />
            </label>
            <label class="grid min-w-0 gap-1">
              <span class="text-caption text-content-secondary">Reasoning</span>
              <Dropdown
                label={group.name + ' team reasoning'}
                size="sm"
                value={pick?.effort ?? ''}
                disabled={!pick?.effort && (!model || !defaultEfforts(model).length)}
                onchange={(level) =>
                  configure(group.cli, login, pick?.model || model?.id || '', level)}
                options={[
                  { value: '', label: 'Default' },
                  ...withPin(
                    (model ? defaultEfforts(model) : []).map((level) => ({
                      value: level,
                      label: prettyModelLabel(level)
                    })),
                    pick?.effort
                  )
                ]}
              />
            </label>
          </div>
        {/if}
      </div>
    {/each}
  </div>
{/if}
