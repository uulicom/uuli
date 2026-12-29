<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import ProjectPicker from '#lib/chats/ProjectPicker.svelte';
  import { library, refreshProjects } from '#lib/chats/projects.svelte.ts';
  import {
    handoffName,
    projectBaseBranch,
    projectPath,
    suggestedProjects
  } from '#lib/chats/projects.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import type { Creation } from '#lib/chats/creations.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { LaunchProject } from '../server/projects.ts';
  import type { RunEnvelope } from '../server/workflows/envelope.ts';
  import { suggestedDraft } from './build-review.ts';
  import type { ChatBatch } from './types.ts';

  let {
    batch,
    chat,
    value = $bindable(),
    project = $bindable(),
    busy = $bindable(false),
    checking = $bindable(false)
  }: {
    batch: ChatBatch;
    chat: string;
    value: RunEnvelope;
    project: LaunchProject | undefined;
    busy?: boolean;
    checking?: boolean;
  } = $props();
  let name = $state(
    untrack(() => {
      const parent = chats.list.find((c) => c.id === chat);
      return handoffName(batch.projectName, parent?.private ? undefined : parent?.title);
    })
  );
  const request = $derived(
    chats.lines[chat]?.find((line) => line.id === batch.sourceLine && line.role === 'you')?.text
  );
  const existing = $derived(project && 'id' in project);
  const suggestions = $derived(
    suggestedProjects(
      library.projects.filter((p) => p.code),
      [name, request].filter(Boolean).join(' ')
    ).slice(0, 2)
  );
  let versions = $state<Creation[]>([]);
  let picking = $state(false);
  let problem = $state('');
  let edited = false;
  function useProject(choice?: LaunchProject) {
    problem = '';
    if (choice && !project) {
      value.posture = 'ask';
      value.allowLocalPreviews = true;
    }
    if (!choice) {
      value.posture = 'plan';
      value.allowLocalPreviews = false;
      value.project = undefined;
    } else if ('id' in choice) {
      const saved = library.projects.find((p) => p.id === choice.id && p.code);
      if (!saved) throw Error('Choose an available Git project.');
      value.project = {
        path: saved.path,
        baseBranch: projectBaseBranch(choice.base)
      };
    } else {
      value.project = { path: projectPath(choice.name), baseBranch: 'main' };
    }
    project = choice;
  }
  onMount(() => {
    if (batch.needsProject || batch.projectName) useProject({ name });
    void refreshProjects();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    checking = true;
    void fetch('/api/chats/' + encodeURIComponent(chat) + '/creations', {
      signal: controller.signal
    })
      .then(async (r) => (r.ok ? await r.json() : null))
      .then((data) => {
        versions = data?.versions ?? [];
        if (!edited && batch.sourceLine && project && !existing) {
          const match = suggestedDraft(versions, name, request);
          if (match) useProject({ name, draft: match.id });
        }
      })
      .catch(() => {
        /* A new project can still start empty. */
      })
      .finally(() => {
        clearTimeout(timer);
        checking = false;
      });
    return () => controller.abort();
  });
  async function choose(id: string) {
    edited = true;
    busy = true;
    try {
      const result = await fetch('/api/projects?review=' + encodeURIComponent(id));
      const data = await result.json().catch(() => null);
      if (!result.ok || !['main', 'local', 'head'].includes(data?.base))
        throw Error(data?.message || 'Choose a Git project with at least one commit.');
      useProject({ id, base: data.base });
      picking = false;
    } catch (e) {
      if (picking) throw e;
      problem = e instanceof Error ? e.message : 'Choose another project.';
    } finally {
      busy = false;
    }
  }
</script>

<div class="grid min-w-0 gap-2">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h4 class="font-semibold">
      {existing ? 'Link an existing project' : project ? 'Create a project' : 'No project'}
    </h4>
    <div class="flex flex-wrap gap-1 text-accent-label">
      {#if !project || existing}
        <Button
          size="sm"
          variant="quiet"
          onclick={() => {
            edited = true;
            useProject({ name });
          }}
        >
          New project
        </Button>
      {/if}
      <Button size="sm" variant="quiet" onclick={() => (picking = true)}>
        {existing ? 'Change project' : 'Use existing project'}
      </Button>
      {#if project && !batch.needsProject}
        <Button
          size="sm"
          variant="quiet"
          onclick={() => {
            edited = true;
            useProject();
          }}
        >
          Plan without files
        </Button>
      {/if}
    </div>
  </div>
  {#if project && 'name' in project}
    <input
      aria-label="Project name"
      class="field h-9 min-w-0 px-2.5"
      value={name}
      maxlength="80"
      oninput={(e) => {
        edited = true;
        name = e.currentTarget.value;
        useProject({ name: name.trim() });
      }}
    />
    {#if suggestions.length}
      <div class="flex flex-wrap gap-1 items-center text-caption text-content-secondary">
        Already in your projects
        {#each suggestions as p}
          <Button size="sm" variant="quiet" onclick={() => choose(p.id)}>
            {p.name}
          </Button>
        {/each}
      </div>
    {/if}
    {#if checking}
      <span role="status" class="text-caption text-content-secondary">
        Checking this chat for drafts…
      </span>
    {:else if versions.length}
      <div class="flex items-center gap-2 min-w-0">
        <span class="shrink-0">Start with</span>
        <Dropdown
          label="Start with"
          value={project.draft ?? ''}
          onchange={(draft) => useProject({ name: name.trim(), draft: draft || undefined })}
          options={[
            { value: '', label: 'Empty project' },
            ...versions.map((v) => ({
              value: v.id,
              label: 'Copy ' + v.name + ' · Version ' + v.version + (v.current ? ' · Current' : '')
            }))
          ]}
        />
      </div>
    {/if}
  {/if}
  {#if project}<p class="text-caption text-content-secondary">
      Approval links this project to the chat.{project && 'draft' in project && project.draft
        ? ' The original draft stays here.'
        : ''}
    </p>{/if}
  {#if problem}<p role="alert" class="text-status-danger-label">{problem}</p>{/if}
</div>
{#if picking}<ProjectPicker codeOnly {choose} close={() => (picking = false)} />{/if}
