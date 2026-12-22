<script lang="ts">
  import { goto } from '$app/navigation';
  import { DropdownMenu } from 'bits-ui';
  import { get } from '#lib/api.ts';
  import ParallelChats from '#lib/chats/ParallelChats.svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import type { ChatFolder } from '#lib/chats/folders.svelte.ts';
  import type { ChatChoice } from '#lib/chats/models.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import { agentsLink, agentChoice, roleLabel, type TeamLibrary } from '#lib/chats/team.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { chatStarters } from './chat-agents.ts';

  let {
    folder,
    start,
    disabled,
    class: triggerClass
  }: {
    folder?: ChatFolder;
    start: (folder?: string, agent?: { id: string; choice: ChatChoice }) => Promise<void>;
    disabled: boolean;
    class: string;
  } = $props();
  let open = $state(false);
  let library = $state.raw<TeamLibrary>();
  let launching = $state.raw<TeamLibrary>();
  let failed = $state(false);
  const keys = $derived(platform.shortcut);
  const agents = $derived(library ? chatStarters(library.agents, chats.list, folder?.id) : []);
  const item =
    'flex min-h-9 cursor-default items-center gap-2.5 px-2.5 py-1.5 rounded-8 data-highlighted:bg-surface-inset';

  $effect(() => {
    if (!open) return;
    failed = false;
    library = undefined;
    let stale = false;
    get<TeamLibrary>('/api/agents?library&folder=' + encodeURIComponent(folder?.id ?? ''))
      .then((data) => {
        if (!stale) library = data;
      })
      .catch(() => {
        if (!stale) failed = true;
      });
    return () => {
      stale = true;
      library = undefined;
    };
  });
</script>

<DropdownMenu.Root bind:open>
  <DropdownMenu.Trigger
    class="{triggerClass} data-[state=open]:opacity-100 data-[state=open]:bg-surface-inset"
    {disabled}
    aria-label={folder ? 'New chat in ' + folder.name : 'New chat'}
    aria-keyshortcuts={folder ? undefined : keys.aria('N')}
    title={folder ? 'New chat here' : 'New chat (' + keys.label('N') + ')'}
  >
    <Icon name="plus" size={15} />
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <DropdownMenu.Content
      side="right"
      align="start"
      sideOffset={7}
      collisionPadding={10}
      class="z-[70] w-72 max-w-[90vw] overflow-auto overscroll-contain rounded-14 border border-border-control bg-surface-card p-1.5 text-body text-content-primary shadow-2"
      style="max-block-size:min(30rem,var(--bits-dropdown-menu-content-available-height,80vh))"
    >
      {#if folder}<div class="truncate px-2.5 py-1 text-caption font-medium text-content-muted">
          {folder.name}
        </div>{/if}
      <DropdownMenu.Item class={item} onSelect={() => void start(folder?.id)}>
        <Icon name="chat" size={19} />New chat
        {#if !folder}<span class="ms-auto text-caption text-content-muted">
            {keys.label('N')}
          </span>{/if}
      </DropdownMenu.Item>
      {#if folder && library?.project && library.agents.length}
        <DropdownMenu.Item class={item} onSelect={() => (launching = library)}>
          <Icon name="layers" size={19} />Start parallel chats…
        </DropdownMenu.Item>
      {/if}
      <DropdownMenu.Separator class="mx-1 my-1.5 border-t border-border-subtle" />
      <DropdownMenu.Group>
        <DropdownMenu.GroupHeading class="px-2.5 py-1 text-caption font-medium text-content-muted">
          Chat with an agent
        </DropdownMenu.GroupHeading>
        {#each agents as agent (agent.id)}
          {@const profile = library?.profiles.find((p) => p.id === agent.target.profileId)}
          <DropdownMenu.Item
            textValue={agent.name}
            class={item}
            onSelect={() =>
              profile
                ? void start(folder?.id, { id: agent.id, choice: agentChoice(agent, profile) })
                : void goto(
                    agentsLink(folder?.id ?? '') +
                      (folder ? '&' : '?') +
                      'agent=' +
                      encodeURIComponent(agent.id)
                  )}
          >
            <AgentFace {agent} size={30} />
            <span class="min-w-0 truncate font-medium">{agent.name}</span>
            <span class="ms-auto max-w-[48%] truncate text-caption text-content-muted">
              {profile ? roleLabel(agent) : 'Choose profile'}
            </span>
          </DropdownMenu.Item>
        {:else}
          <p role="status" class="px-2.5 py-2 text-small text-content-muted">
            {failed
              ? 'Couldn’t load agents.'
              : library
                ? 'No agents available.'
                : 'Loading agents…'}
          </p>
        {/each}
      </DropdownMenu.Group>
      <DropdownMenu.Separator class="mx-1 my-1.5 border-t border-border-subtle" />
      <DropdownMenu.Item
        class="{item} text-accent-label"
        onSelect={() => void goto(agentsLink(folder?.id ?? ''))}
      >
        <Icon name="people" />All agents <Icon name="chevron-right" size={15} class="ms-auto" />
      </DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>

{#if launching && folder}
  <ParallelChats folder={folder.id} library={launching} close={() => (launching = undefined)} />
{/if}
