<script lang="ts">
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { folders } from '#lib/chats/folders.svelte.ts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { get, send } from '#lib/api.ts';
  import Page from '#lib/ui/Page.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import BatchLauncher from '#lib/chats/BatchLauncher.svelte';
  import WorkflowEditor from '#lib/chats/WorkflowEditor.svelte';
  import MissionControl from '#lib/chats/MissionControl.svelte';
  import type { AgentDefinition, WorkflowDefinition } from '@uuli/contract';
  import type { ChatProfile } from '#lib/chats/models.ts';

  let editing = $state(false);
  let updating = $state(false);
  let launching = $state(false);
  let template = $state<WorkflowDefinition>();
  let revision = $state(0);
  type Library = {
    project?: string;
    maxWorkers: number;
    agents: AgentDefinition[];
    profiles: ChatProfile[];
    workflows: WorkflowDefinition[];
  };
  let library = $state<Library>();
  let tab = $state('Pipelines');
  const options = ['Pipelines', 'Agents', 'Workflows'].map((id) => ({ id, label: id }));
  const folder = $derived(page.url.searchParams.get('folder') || '');
  let creating = $state(false);
  let current = $state<AgentDefinition>();
  let limit = $state(3);
  let mode = $state('plan');
  function openAgent(agent?: AgentDefinition, copy = false) {
    current = copy ? undefined : agent;
    name = agent ? agent.name + (copy ? ' copy' : '') : '';
    instructions = agent?.instructions ?? '';
    profileId = agent?.target.profileId ?? library?.profiles[0]?.id ?? '';
    model = agent?.target.model ?? '';
    effort = agent?.target.effort ?? '';
    local = !!agent?.folderId;
    mode = agent?.target.mode ?? 'plan';
    creating = true;
  }
  let name = $state('');
  let instructions = $state('');
  let profileId = $state('');
  let model = $state('');
  let effort = $state('');
  let local = $state(false);
  let busy = $state(false);
  let problem = $state('');
  const profile = $derived(library?.profiles.find((p) => p.id === profileId));
  const endpoint = $derived('/api/agents?library&folder=' + encodeURIComponent(folder));
  $effect(() => {
    void revision;
    editing = launching = false;
    const path = endpoint;
    const requested = page.url.searchParams.get('workflow');
    const first = revision === 0;
    library = undefined;
    creating = false;
    problem = '';
    let stale = false;
    get<Library>(path)
      .then((v) => {
        if (!stale) {
          library = v;
          limit = v.maxWorkers;
          if (requested && first && v.project) {
            template = v.workflows.find((w) => w.id === requested);
            launching = !!template;
          }
          profileId = v.profiles[0]?.id ?? '';
        }
      })
      .catch(() => {
        if (!stale) problem = 'Couldn’t load your agents.';
      });
    return () => {
      stale = true;
    };
  });

  async function save() {
    if (busy) return;
    busy = true;
    problem = '';
    const path = endpoint;
    try {
      await send('/api/agents', 'POST', {
        name,
        agentId: current?.id,
        mode,
        instructions,
        profileId,
        model,
        effort,
        folder: local && folder ? folder : null,
        slug: name
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-')
      });
      creating = false;
      name = instructions = '';
      const result = await get<Library>(path);
      if (path === endpoint) library = result;
    } catch {
      problem = 'Check your agent list, name and profile before trying again.';
    } finally {
      busy = false;
    }
  }
</script>

<Page
  title="Agents"
  width="wide"
  lede={library
    ? library.agents.length +
      (library.agents.length === 1 ? ' agent · ' : ' agents · ') +
      library.workflows.length +
      (library.workflows.length === 1 ? ' workflow' : ' workflows')
    : undefined}
>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <Segmented label="Agents view" {options} bind:value={tab} />
    <Dropdown
      label="Pipeline folder"
      value={folder}
      options={[
        { value: '', label: 'All folders' },
        ...folders.list.map((f) => ({ value: f.id, label: f.name }))
      ]}
      onchange={(v) => void goto(v ? '/agents?folder=' + encodeURIComponent(v) : '/agents')}
    />
    {#if tab === 'Pipelines' && library?.project && !launching}
      <Button
        onclick={() => {
          template = undefined;
          launching = true;
        }}
      >
        Launch batch...
      </Button>
    {:else if tab === 'Workflows' && !editing}
      <Button
        onclick={() => {
          template = undefined;
          updating = false;
          editing = true;
        }}
      >
        New workflow
      </Button>
    {/if}
    {#if tab === 'Agents' && !creating}
      <Button onclick={() => openAgent()}>New agent</Button>
    {/if}
  </div>
  {#if problem}<p role="alert" class="text-status-danger-label">{problem}</p>{/if}
  {#if tab === 'Pipelines'}
    {#if launching && library}
      <BatchLauncher
        {library}
        {folder}
        initial={template?.id}
        close={() => (launching = false)}
        started={() => {
          launching = false;
          revision++;
        }}
      />
    {:else if library && !library.project}
      <p class="text-small text-content-secondary">
        {folder
          ? 'Choose a folder with a project to launch a batch.'
          : 'Select a project folder above to launch a batch.'}
      </p>
    {/if}
    {#if !launching}{#key revision}<MissionControl {folder} />{/key}{/if}
  {:else if library && tab === 'Agents'}
    <a class="text-content-link text-small" href="/settings#profiles">Manage provider profiles</a>
    <details class="py-3 text-small">
      <summary class="cursor-pointer">
        Worker limit · {library.maxWorkers} across all folders
      </summary>
      <label>
        Maximum simultaneous workers <input type="number" min="1" max="16" bind:value={limit} />
      </label>
      <Button
        variant="quiet"
        disabled={busy || limit === library.maxWorkers}
        onclick={async () => {
          busy = true;
          const next = limit;
          try {
            await send('/api/agents', 'POST', { action: 'worker-limit', limit: next });
            if (library) library.maxWorkers = next;
          } catch {
            problem = 'Choose a worker limit from 1 to 16.';
          } finally {
            busy = false;
          }
        }}
      >
        Save limit
      </Button>
    </details>
    {#if creating}
      <div class="card grid gap-3 p-4">
        <input
          class="rounded-8 bg-surface-inset p-2"
          aria-label="Agent name"
          placeholder="Agent name"
          bind:value={name}
        />
        <textarea
          class="rounded-8 bg-surface-inset p-2"
          rows="5"
          aria-label="Instructions"
          placeholder="What should this agent do and check?"
          bind:value={instructions}></textarea>
        <h3 class="font-semibold">Provider, model and effort</h3>
        <div class="flex flex-wrap gap-3">
          <Dropdown
            label="Profile"
            value={profileId}
            onchange={(v) => {
              profileId = v;
              model = effort = '';
            }}
            options={library.profiles.map((p) => ({ value: p.id, label: p.cli + ' · ' + p.label }))}
          />
          <Dropdown
            label="Model"
            value={model}
            onchange={(v) => {
              model = v;
              effort = '';
            }}
            options={[
              { value: '', label: 'Default model' },
              ...(profile?.models ?? []).map((m) => ({ value: m.id, label: m.label ?? m.id }))
            ]}
          />
          <Dropdown
            label="Effort"
            bind:value={effort}
            options={[
              { value: '', label: 'Default effort' },
              ...(profile?.models.find((m) => m.id === model)?.efforts ?? []).map((e) => ({
                value: e,
                label: e
              }))
            ]}
          />
        </div>
        <label>
          Preferred mode <Dropdown
            bind:value={mode}
            label="Preferred mode"
            options={[
              { value: 'plan', label: 'Plan' },
              { value: 'ask', label: 'Ask' },
              { value: 'auto', label: 'Auto' }
            ]}
          />
        </label>
        <p class="text-small text-content-secondary">
          Review permissions before launch. Auto starts at Ask me until you select Auto for a stage.
        </p>
        {#if folder && !current}<label>
            <input type="checkbox" bind:checked={local} /> Only in this folder
          </label>{/if}
        <div class="flex flex-wrap gap-2">
          <Button {busy} disabled={!profile || !name.trim() || !instructions.trim()} onclick={save}>
            Save agent
          </Button>
          <Button variant="quiet" onclick={() => (creating = false)}>Cancel</Button>
        </div>
      </div>
    {/if}
    {#each library.agents as agent (agent.id)}
      <article class="border-b border-border-subtle py-4 wrap-anywhere">
        <h2 class="font-display text-heading">{agent.name}</h2>
        <p class="text-small text-content-secondary">
          {agent.target.cli} · {library.profiles.find((p) => p.id === agent.target.profileId)
            ?.label ?? 'Unavailable'} · {agent.target.model || 'Default model'} · {agent.target
            .effort || 'Default effort'} · Prefers {agent.target.mode}
        </p>
        <details class="text-small">
          <summary class="cursor-pointer">Instructions</summary>
          <p class="copyable mt-2 whitespace-pre-wrap wrap-anywhere">{agent.instructions}</p>
        </details>
        {#if !creating}
          <Button variant="quiet" onclick={() => openAgent(agent)}>Edit</Button>
          <Button variant="quiet" onclick={() => openAgent(agent, true)}>Duplicate</Button>
        {/if}
      </article>
    {:else}
      <p>Connect an AI profile to use starter agents.</p>
    {/each}
  {:else if library}
    {#if editing}
      {#key template?.id + String(updating)}<WorkflowEditor
          {updating}
          {folder}
          agents={library.agents}
          {template}
          close={() => (editing = false)}
          done={() => revision++}
        />{/key}
    {/if}
    {#each library.workflows as flow (flow.id)}
      <h2 class="font-display text-heading">{flow.name} · /{flow.slug}</h2>
      <p>{flow.stages.map((s) => s.name).join(' → ')}</p>
      <div class="flex flex-wrap gap-2">
        {#if library.project}<Button
            variant="secondary"
            onclick={() => {
              template = flow;
              tab = 'Pipelines';
              launching = true;
            }}
          >
            Launch batch...
          </Button>{/if}
        {#if (flow.folderId ?? '') === folder}
          <Button
            variant="quiet"
            onclick={() => {
              template = flow;
              updating = true;
              editing = true;
            }}
          >
            Edit
          </Button>
        {/if}
        <Button
          variant="quiet"
          onclick={() => {
            template = flow;
            updating = false;
            editing = true;
          }}
        >
          Duplicate
        </Button>
      </div>
    {:else}
      <p>You have no saved workflows yet.</p>
    {/each}
  {/if}
</Page>
