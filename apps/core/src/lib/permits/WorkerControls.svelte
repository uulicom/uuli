<script lang="ts">
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { AI_NAME } from '#lib/chats/progress.ts';
  import { prettyModelLabel } from '#lib/chats/models.ts';
  import { sameProfile, workerPick } from './run-access.ts';
  import type { ChatBatch, WorkerPick } from './types.ts';

  let {
    batch,
    task,
    pick,
    change,
    busy
  }: {
    batch: ChatBatch;
    task: ChatBatch['tasks'][number];
    pick: WorkerPick;
    change: (next: WorkerPick) => void;
    busy: boolean;
  } = $props();

  const profiles = $derived(batch.workerProfiles ?? []);
  const providers = $derived([...new Set(profiles.map((p) => p.cli))]);
  const logins = $derived(profiles.filter((p) => p.cli === pick.cli));
  const active = $derived(logins.find((p) => sameProfile(p, pick)));
  const model = $derived(active?.models.find((m) => m.id === pick.model));
  const efforts = $derived(model?.efforts ?? []);

  function chooseModel(id: string) {
    const next = active?.models.find((m) => m.id === id);
    const effort = active?.model === id ? active.effort : (next?.defaultEffort ?? '');
    change({ ...pick, model: id, effort });
  }
</script>

<div class="@container px-3 pb-3">
  <div class="grid grid-cols-2 @min-[32rem]:grid-cols-[1fr_1fr_1.4fr_1fr] gap-2">
    <label class="grid min-w-0 gap-1">
      <span class="text-caption text-content-secondary">Provider</span>
      <Dropdown
        label={'Provider for ' + task.title}
        size="sm"
        value={pick.cli}
        disabled={busy}
        onchange={(cli) => change(workerPick(batch, task, cli))}
        options={providers.map((cli) => ({ value: cli, label: AI_NAME[cli] }))}
      />
    </label>
    <label class="grid min-w-0 gap-1">
      <span class="text-caption text-content-secondary">Login</span>
      <Dropdown
        label={'Login for ' + task.title}
        size="sm"
        value={pick.profileId}
        disabled={busy}
        onchange={(id) => change(workerPick(batch, task, pick.cli, id))}
        options={[
          { value: '', label: 'Choose…', disabled: true },
          ...logins.map((p) => ({ value: p.profileId, label: p.label }))
        ]}
      />
    </label>
    <label class="grid min-w-0 gap-1">
      <span class="text-caption text-content-secondary">Model</span>
      <Dropdown
        label={'Model for ' + task.title}
        size="sm"
        value={pick.model}
        disabled={busy || !active?.models.length}
        onchange={chooseModel}
        options={[
          ...(!active?.model ? [{ value: '', label: active ? 'Default' : 'No login' }] : []),
          ...(active?.models ?? []).map((m) => ({
            value: m.id,
            label: m.label || prettyModelLabel(m.id)
          }))
        ]}
      />
    </label>
    <label class="grid min-w-0 gap-1">
      <span class="text-caption text-content-secondary">Reasoning</span>
      <Dropdown
        label={'Reasoning for ' + task.title}
        size="sm"
        value={pick.effort}
        disabled={busy || !efforts.length}
        onchange={(effort) => change({ ...pick, effort })}
        options={[
          ...(!model?.defaultEffort ? [{ value: '', label: active ? 'Default' : 'No login' }] : []),
          ...efforts.map((v) => ({ value: v, label: prettyModelLabel(v) }))
        ]}
      />
    </label>
  </div>
</div>
