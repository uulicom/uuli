<script lang="ts">
  import { library, refreshProjects, projectAction } from './projects.svelte.ts';
  import { work } from './work.svelte.ts';
  import ProjectPicker from './ProjectPicker.svelte';
  import ProjectIcon from './ProjectIcon.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  let {
    chat,
    onactions,
    actionProject
  }: {
    chat: string;
    onactions?: () => void;
    actionProject?: { name: string; path: string };
  } = $props();
  let open = $state(false);
  const prior = $derived(work.chat === chat ? work.view?.project?.shown : undefined);
  const linked = $derived(library.chats.find((c) => c.id === chat)?.project);
  const project = $derived(library.projects.find((p) => p.id === linked));
  const reviewing = $derived(
    !!onactions &&
      !project &&
      work.chat === chat &&
      !!(work.view?.session || work.view?.project?.resume || work.view?.project?.resumeUnavailable)
  );
  const label = $derived(
    reviewing ? (actionProject?.name ?? 'Review project link') : (project?.name ?? 'Add project')
  );
  $effect(() => {
    if (chat) void refreshProjects();
  });
  async function detach() {
    await projectAction({ action: 'link', chat, id: null });
    open = false;
    toast('Project unlinked. Your files are unchanged.');
  }
  async function choose(id: string) {
    if (id !== linked) await projectAction({ action: 'link', id, chat });
    open = false;
    const p = library.projects.find((p) => p.id === id);
    toast('Linked to ' + (p?.name ?? 'project') + '.');
  }
</script>

<button
  class="inline-flex max-w-44 shrink-0 items-center gap-1.5 rounded-8 px-2 h-8 text-small text-accent-label hover:bg-accent-surface"
  aria-label={reviewing
    ? label + ', Project actions'
    : project
      ? 'Change project, ' + project.name
      : 'Add project'}
  title={actionProject?.path ?? project?.path ?? label}
  onclick={() => (reviewing ? onactions?.() : (open = true))}
>
  {#if project}<ProjectIcon
      name={project.name}
      icon={project.icon || project.repoIcon}
      size={21}
    />{:else}<Icon name="box" size={16} />{/if}
  <span class="hidden min-w-0 truncate @min-[40rem]:inline">
    {label}
  </span><Icon name="chevron-down" size={12} />
</button>
{#if open}<ProjectPicker
    {choose}
    {detach}
    current={linked}
    previous={project?.path ?? prior}
    close={() => (open = false)}
  />{/if}
