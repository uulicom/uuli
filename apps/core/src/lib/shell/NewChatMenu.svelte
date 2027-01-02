<script lang="ts">
  import { goto } from '$app/navigation';
  import { DropdownMenu } from 'bits-ui';
  import { get } from '#lib/api.ts';
  import ParallelChats from '#lib/chats/ParallelChats.svelte';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import { folders, type ChatFolder } from '#lib/chats/folders.svelte.ts';
  import type { ChatChoice } from '#lib/chats/models.ts';
  import { chats } from '#lib/chats/store.svelte.ts';
  import { agentsLink, agentChoice, roleLabel, type TeamLibrary } from '#lib/chats/team.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { chatStarters } from './chat-agents.ts';

  let {
    folder: initial,
    destination,
    primary = false,
    start,
    disabled,
    class: triggerClass
  }: {
    folder?: ChatFolder;
    destination?: string;
    primary?: boolean;
    start: (folder?: string, agent?: { id: string; choice: ChatChoice }) => Promise<void>;
    disabled: boolean;
    class: string;
  } = $props();
  import { folderTree } from '#lib/chats/folder-tree.ts';
  import FolderAccess from './FolderAccess.svelte';
  import { watch } from './watch.svelte.ts';
  import { chatSetupAction } from '#lib/no-ai.ts';
  const setup = $derived(chatSetupAction(watch.view?.chatSetup));
  import { palette } from './palette.svelte.ts';
  let open = $state(false);
  let dest = $state<string>();
  let choosing = $state(false);
  let launching = $state.raw<TeamLibrary>();
  let inspect = $state(false);
  const tree = $derived(open || launching ? folderTree(folders.list) : []);
  const target = $derived(tree.find((e) => e.f.id === dest));
  const folder = $derived(target?.f);
  const missing = $derived(!!dest && !folder);
  function change(next: boolean) {
    if (next) {
      choosing = false;
      dest = initial?.id ?? destination;
      inspect = false;
    }
    // Keep a shortcut-opened menu mounted on screens with a folded sidebar.
    if (!next && primary && !launching) palette.newChat = false;
    open = next;
  }
  $effect(() => {
    if (primary && palette.newChat && !open && !launching) {
      if (disabled) palette.newChat = false;
      else change(true);
    }
  });

  let library = $state.raw<TeamLibrary>();
  let failed = $state(false);
  const keys = $derived(platform.shortcut);
  const agents = $derived(library ? chatStarters(library.agents, chats.list, folder?.id) : []);
  const item =
    'flex min-h-9 cursor-default items-center gap-2.5 px-2.5 py-1.5 rounded-8 data-highlighted:bg-surface-inset';

  $effect(() => {
    if (!open || missing || setup) return;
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

<DropdownMenu.Root {open} onOpenChange={change}>
  <DropdownMenu.Trigger
    class="{triggerClass} data-[state=open]:opacity-100 data-[state=open]:bg-surface-inset"
    {disabled}
    aria-label={initial ? 'New chat in ' + initial.name : 'New chat'}
    aria-keyshortcuts={primary ? keys.aria('N') : undefined}
    title={initial ? 'New chat in ' + initial.name : 'New chat (' + keys.label('N') + ')'}
  >
    <Icon name="plus" size={15} />{#if primary}New chat{/if}
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <DropdownMenu.Content
      side={primary ? 'bottom' : 'right'}
      align={primary ? 'end' : 'start'}
      sideOffset={7}
      collisionPadding={10}
      class="z-[70] w-72 max-w-[90vw] overflow-auto overscroll-contain rounded-14 border border-border-control bg-surface-card p-1.5 text-body text-content-primary shadow-2"
      style="max-block-size:min({inspect
        ? '40rem'
        : '30rem'},var(--bits-dropdown-menu-content-available-height,80vh))"
    >
      <div class="px-2.5 py-1.5 text-caption text-content-muted font-medium">New chat in</div>
      <DropdownMenu.Sub bind:open={choosing}>
        <DropdownMenu.SubTrigger class="{item} font-semibold" aria-label="Change destination">
          <Icon name="chat-folder" size={17} /><span class="min-w-0 flex-1 break-words">
            {target?.path ?? (missing ? 'Choose a folder' : 'Outside folders')}
          </span><Icon name="chevron-right" size={14} />
        </DropdownMenu.SubTrigger>
        <DropdownMenu.Portal>
          <DropdownMenu.SubContent
            collisionPadding={8}
            class="z-[71] w-64 max-w-[90vw] max-h-[65dvh] overflow-auto rounded-12 border border-border-control bg-surface-card p-1 text-small text-content-primary shadow-2"
          >
            {#each [{ f: undefined, path: 'Outside folders' }, ...tree] as entry (entry.f?.id ?? '')}
              <DropdownMenu.Item
                class={item}
                onSelect={(e) => {
                  e.preventDefault();
                  dest = entry.f?.id;
                  inspect = false;
                  choosing = false;
                }}
              >
                <Icon name={entry.f ? 'chat-folder' : 'chat-bubble'} size={16} /><span
                  class="min-w-0 flex-1 break-words"
                >
                  {entry.path}
                </span>
                {#if entry.f?.id === dest}<Icon name="check" size={15} />{/if}
              </DropdownMenu.Item>
            {/each}
          </DropdownMenu.SubContent>
        </DropdownMenu.Portal>
      </DropdownMenu.Sub>
      {#if folder}
        <DropdownMenu.Item
          class="{item} text-content-secondary text-small"
          onSelect={(e) => {
            e.preventDefault();
            inspect = !inspect;
          }}
        >
          <Icon name="shield" size={16} />Folder access<Icon
            name="chevron-right"
            class={inspect ? 'ms-auto rotate-90' : 'ms-auto'}
            size={14}
          />
        </DropdownMenu.Item>
        {#if inspect}<FolderAccess id={folder.id} inline={false} />
          <DropdownMenu.Item
            class="{item} text-accent-label"
            onSelect={() => void goto('/folders/' + encodeURIComponent(folder!.id))}
          >
            Folder settings…
          </DropdownMenu.Item>
        {/if}
      {/if}
      <DropdownMenu.Separator class="mx-1 my-1.5 border-t border-border-subtle" />
      {#if setup}
        {const action = $derived(setup)}
        <DropdownMenu.Item class={item} onSelect={() => void goto(action.href)}>
          <Icon name="settings" size={19} />{action.label}
        </DropdownMenu.Item>
      {:else if !missing}
        <DropdownMenu.Item class={item} onSelect={() => void start(folder?.id)}>
          <Icon name="chat-bubble" size={19} />New chat
          {#if primary}<span class="ms-auto text-caption text-content-muted">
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
          <DropdownMenu.GroupHeading
            class="px-2.5 py-1 text-caption font-medium text-content-muted"
          >
            Chat with an agent
          </DropdownMenu.GroupHeading>
          {#each agents as agent (agent.id)}
            {const profile = $derived(
              library?.profiles.find((p) => p.id === agent.target.profileId)
            )}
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
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>

{#if launching && folder}
  <ParallelChats
    folder={folder.id}
    library={launching}
    close={() => {
      launching = undefined;
      if (primary) palette.newChat = false;
    }}
  />
{/if}
