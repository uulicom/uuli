<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { send } from '#lib/api.ts';
  import { projectPath, projectSlug, matchesProject } from './projects.ts';
  import { library, projectAction, refreshProjects, projectHref } from './projects.svelte.ts';
  import WorkflowDialog from './WorkflowDialog.svelte';
  import ProjectIcon from './ProjectIcon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  let {
    start = 'choose',
    suggestion = '',
    choose,
    close,
    discover,
    codeOnly = false,
    current = '',
    previous = '',
    detach
  }: {
    start?: 'choose' | 'create' | 'open';
    suggestion?: string;
    choose: (id: string) => Promise<void>;
    close: () => void;
    discover?: () => void;
    codeOnly?: boolean;
    current?: string;
    previous?: string;
    detach?: () => Promise<void>;
  } = $props();
  let step = $state(untrack(() => start));
  let name = $state(untrack(() => suggestion.trim().slice(0, 80)));
  let path = $state(''),
    busy = $state(false),
    problem = $state(''),
    query = $state('');
  const options = $derived(
    library.projects.filter((p) => (!codeOnly || p.code) && matchesProject(query, p.name, p.path))
  );
  onMount(() => {
    void refreshProjects();
  });
  async function browse() {
    busy = true;
    problem = '';
    try {
      const r = await send<{ project?: string; message?: string }>('/api/live-writes', 'POST', {
        chooseProject: true
      });
      if (r.project) path = r.project;
      problem = r.message ?? '';
    } catch {
      problem = 'Enter the full working folder path.';
    } finally {
      busy = false;
    }
  }
  async function unlink() {
    if (!detach || busy) return;
    busy = true;
    problem = '';
    try {
      await detach();
    } catch (e) {
      problem = e instanceof Error ? e.message : 'Couldn’t unlink this project.';
    } finally {
      busy = false;
    }
  }
  async function save(id?: string) {
    if (busy) return;
    busy = true;
    problem = '';
    try {
      const target =
        id ??
        (await projectAction(
          step === 'create'
            ? { action: 'create', name }
            : { action: 'import', paths: [path.trim()] }
        ));
      step = 'choose';
      query = '';
      await choose(target);
    } catch (e) {
      problem = e instanceof Error ? e.message : 'Couldn’t open this project.';
    } finally {
      busy = false;
    }
  }
</script>

<WorkflowDialog
  title={step === 'choose'
    ? 'Choose a project'
    : step === 'create'
      ? 'New project'
      : 'Open an existing folder'}
  {close}
  locked={busy}
  bodyClass={step === 'choose' ? 'flex flex-col max-h-[34rem]' : ''}
>
  <div class="flex min-h-0 flex-col gap-4 p-5">
    {#if step === 'choose'}
      {#if previous}
        <p class="text-small text-content-secondary wrap-anywhere">
          This chat keeps its mode. Files and project permissions stay with <bdi class="font-mono">
            {previous}
          </bdi>.
        </p>
      {/if}
      {#if current && detach}
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3"
        >
          <a
            class="inline-flex items-center gap-1 text-accent-label hover:underline"
            href={projectHref(current)}
          >
            Open project <Icon name="arrow-right" size={15} />
          </a>
          <Button variant="quiet" onclick={unlink} disabled={busy}>Unlink from chat</Button>
        </div>
      {/if}
      <input
        type="search"
        class="field h-9 shrink-0 px-3"
        placeholder="Search by name or path…"
        aria-label="Search projects"
        bind:value={query}
      />
      <div class="grid min-h-0 grid-cols-1 gap-1 overflow-y-auto overscroll-contain">
        {#each options as p (p.id)}
          <button
            class="flex items-center gap-3 rounded-10 p-2 text-start hover:bg-surface-inset"
            disabled={busy}
            onclick={() => save(p.id)}
          >
            <ProjectIcon name={p.name} icon={p.icon || p.repoIcon} size={32} /><span
              class="min-w-0 flex-1"
            >
              <b class="block truncate font-semibold">{p.name}</b><span
                class="block truncate text-small text-content-secondary"
              >
                {p.path}
              </span>
            </span>{#if current === p.id}Current{/if}
          </button>
        {:else}<p class="text-content-secondary">
            {library.problem ||
              (query
                ? 'No matching projects.'
                : codeOnly
                  ? 'Choose a Git folder or create a local project.'
                  : 'Open a working folder or start a project here.')}
          </p>{/each}
      </div>
    {:else}
      <form
        class="grid grid-cols-1 gap-4"
        onsubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {#if step === 'create'}
          <label class="grid grid-cols-1 gap-2">
            <b class="font-semibold">Project name</b><input
              class="field h-9 px-3"
              bind:value={name}
              maxlength="80"
              placeholder="Christmas survey"
            />
          </label>
          <div class="flex items-center gap-3">
            <ProjectIcon name={name || 'Project'} size={36} />
            <div class="min-w-0">
              <p class="font-medium">Working folder</p>
              <p class="font-mono text-small wrap-anywhere text-content-secondary">
                {projectPath(name)}
              </p>
            </div>
          </div>
          <p class="text-small text-content-secondary">
            Uuli will create a local Git repository with an empty first commit. Nothing is
            published.
          </p>
        {:else}
          <label class="grid grid-cols-1 gap-2">
            Working folder<input
              class="field h-9 px-3"
              bind:value={path}
              placeholder="Full folder path"
              spellcheck="false"
            />
          </label>
          <div class="flex flex-wrap gap-2">
            <Button class="flex-1" variant="secondary" onclick={browse} disabled={busy}>
              <Icon name="folder" />Browse…
            </Button>
            {#if discover}
              <Button class="flex-1" variant="secondary" onclick={discover} disabled={busy}>
                <Icon name="search" />Find on computer
              </Button>
            {/if}
          </div>
          <p class="text-small text-content-secondary">
            Review any repository settings before applying them. No commands will run.
          </p>
        {/if}
        <div class="flex flex-wrap items-center justify-end gap-2">
          <Button
            variant="quiet"
            onclick={() => {
              step = 'choose';
              problem = '';
            }}
            disabled={busy}
          >
            All projects
          </Button><Button
            {busy}
            type="submit"
            disabled={step === 'create' ? !projectSlug(name) : !path.trim()}
          >
            {step === 'create' ? 'Create project' : 'Open folder'}
          </Button>
        </div>
      </form>
    {/if}
    {#if problem}<p role="alert" class="text-status-danger-label">{problem}</p>{/if}
  </div>
  {#snippet footer()}
    {#if step === 'choose'}
      <div
        class="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border-subtle px-5 py-4"
      >
        <Button
          variant="secondary"
          onclick={() => {
            step = 'open';
            problem = '';
          }}
        >
          <Icon name="folder" />Open folder
        </Button><Button
          onclick={() => {
            step = 'create';
            problem = '';
          }}
        >
          <Icon name="plus" />New project
        </Button>
      </div>
    {/if}
  {/snippet}
</WorkflowDialog>
