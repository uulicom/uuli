<script lang="ts">
  import { library, refreshProjects, projectAction } from './projects.svelte.ts';
  import { workFor } from './work.svelte.ts';
  import ProjectPicker from './ProjectPicker.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  let { chat }: { chat: string } = $props();
  const work = $derived(workFor(chat));
  let open = $state(false);
  export function chooseProject() {
    open = true;
  }
  const prior = $derived(work.chat === chat ? work.view?.project?.shown : undefined);
  const linked = $derived(library.chats.find((c) => c.id === chat)?.project);
  const project = $derived(library.projects.find((p) => p.id === linked));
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

{#if open}<ProjectPicker
    {choose}
    {detach}
    current={linked}
    previous={project?.path ?? prior}
    close={() => (open = false)}
  />{/if}
