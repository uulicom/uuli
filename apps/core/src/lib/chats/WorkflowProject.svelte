<script lang="ts">
  import { goto } from '$app/navigation';
  import { get } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { agentsLink } from './team.ts';
  import { createFolder, folders } from './folders.svelte.ts';
  import { folderTree } from './folder-tree.ts';
  import WorkflowDialog from './WorkflowDialog.svelte';

  let {
    folder,
    workflow,
    name,
    scoped,
    close
  }: {
    folder: string;
    workflow: string;
    name?: string;
    scoped: boolean;
    close: () => void;
  } = $props();

  const choices = $derived(
    folderTree(folders.list).map(({ f, path }) => ({ value: f.id, label: path }))
  );
  let picked = $state('');
  const selected = $derived(picked || folder || choices[0]?.value);
  let newName = $state('');
  let project = $state('');
  let checking = $state(false);
  let busy = $state(false);
  let failed = $state(false);
  let retry = $state(0);
  $effect(() => {
    retry;
    const id = selected;
    project = '';
    failed = checking = false;
    if (!id || id === folder) return;
    const controller = new AbortController();
    const { signal } = controller;
    checking = true;
    void get<{ project?: string; inherited?: { project: string } }>(
      '/api/chats/folders/' + encodeURIComponent(id),
      signal
    )
      .then((defaults) => {
        if (!signal.aborted) project = defaults.project || defaults.inherited?.project || '';
      })
      .catch(() => {
        if (!signal.aborted) failed = true;
      })
      .finally(() => {
        if (!signal.aborted) checking = false;
      });
    return () => controller.abort();
  });

  async function proceed() {
    if (busy || checking) return;
    busy = true;
    try {
      const id = selected || (await createFolder(newName.trim()))?.id;
      if (!id) return;
      await goto(
        project
          ? agentsLink(id, 'workflows', workflow)
          : '/folders/' + encodeURIComponent(id) + '?workflow=' + encodeURIComponent(workflow)
      );
    } finally {
      busy = false;
    }
  }
</script>

<WorkflowDialog title={scoped ? 'Set up a project' : 'Choose a project'} {close} locked={busy}>
  <div class="grid gap-4 p-6">
    <p class="wrap-anywhere">
      To run <strong>{name || 'a workflow'}</strong>, choose a Git project. Your agents will work in
      an isolated copy.
    </p>
    {#if selected}
      {#if !scoped}
        <div class="grid gap-2">
          <span class="text-small font-semibold">Folder</span>
          <Dropdown
            label="Project folder"
            options={choices}
            value={selected}
            disabled={busy}
            onchange={(id) => (picked = id)}
          />
        </div>
      {/if}
      <div role="status" class="text-small text-content-secondary wrap-anywhere">
        {#if checking}Checking this folder…
        {:else if failed}Couldn’t check this folder.
        {:else if project}<span class="copyable">{project}</span>
        {:else}<strong>{choices.find((c) => c.value === selected)?.label || 'This folder'}</strong> has
          no project yet. Choose or create one in Folder settings. You’ll return to this workflow before
          anything runs.{/if}
      </div>
    {:else}
      <label class="grid gap-2 text-small font-semibold">
        New folder name
        <input
          class="field px-3 py-2"
          placeholder="Personal"
          bind:value={newName}
          maxlength="100"
          disabled={busy}
        />
      </label>
      <p class="text-small text-content-secondary">
        Next, choose or create a project in Folder settings.
      </p>
    {/if}
  </div>
  {#snippet footer()}
    <div
      class="flex flex-wrap items-center justify-end gap-3 border-t border-border-subtle px-6 py-4"
    >
      <Button variant="quiet" disabled={busy} onclick={close}>Cancel</Button>
      {#if failed}
        <Button onclick={() => retry++}>Try again</Button>
      {:else}
        <Button {busy} disabled={checking || (!selected && !newName.trim())} onclick={proceed}>
          {!selected ? 'Create folder' : project ? 'Continue' : 'Set up project'}
          <Icon name="arrow-right" size={16} />
        </Button>
      {/if}
    </div>
  {/snippet}
</WorkflowDialog>
