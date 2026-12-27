<script lang="ts">
  import Button from '../ui/Button.svelte';
  import Drawer from '../ui/Drawer.svelte';
  import Icon from '../ui/Icon.svelte';
  import ProjectConfig from './ProjectConfig.svelte';
  import type { Project } from './projects.ts';
  import { library, newProjectChat, refreshProjects } from './projects.svelte.ts';

  let { project, onclose }: { project: Project; onclose: () => void } = $props();
  const chats = $derived(library.chats.filter((c) => c.project === project.id));
  let busy = $state(false);
  let problem = $state('');

  async function create() {
    if (busy) return;
    problem = '';
    busy = true;
    try {
      await newProjectChat(project.id, '', 'actions');
    } catch {
      problem = 'Couldn’t open project actions in a new chat. Check the project folder.';
    } finally {
      busy = false;
    }
  }
</script>

<Drawer title="Project actions" eyebrow={project.name} locked={busy} {onclose}>
  <div class="grid min-w-0 gap-4 text-small">
    <p class="font-mono text-content-secondary wrap-anywhere">{project.path}</p>
    <ProjectConfig path={project.path} name={project.name} showActions ondone={refreshProjects}>
      {#snippet actionList(actions)}
        <ul class="divide-y divide-border-subtle">
          {#each actions as action (action.id)}
            <li class="grid gap-1 py-2">
              <span class="font-semibold">{action.name}</span>
              <code class="wrap-anywhere">{action.command}</code>
              <span class="text-caption text-content-secondary wrap-anywhere">
                {action.cwd ?? '.'} · {action.runIn} · {action.confirm ? 'Ask first' : 'One click'}
                {#if action.shortcut}
                  · <kbd>{action.shortcut}</kbd>{/if}
              </span>
            </li>
          {/each}
        </ul>
        <details>
          <summary class="font-semibold text-accent-label">Choose a chat to run an action</summary>
          <p class="my-2 text-content-secondary">
            Review the working copy and choose an action in that chat. Opening a chat runs nothing.
          </p>
          <div class="grid gap-1">
            {#each chats as chat (chat.id)}
              <a
                href={'/chats/' + encodeURIComponent(chat.id) + '?projectActions=1'}
                class="flex min-w-0 items-center gap-2 rounded-8 px-2 py-2 hover:bg-surface-card-hover"
              >
                <Icon name="chat-bubble" size={16} />
                <span class="flex-1 truncate">{chat.title || 'Untitled chat'}</span>
                <Icon name="chevron-right" size={14} />
              </a>
            {/each}
            <Button variant="secondary" {busy} onclick={create}>
              <Icon name="plus" size={15} />New project chat
            </Button>
          </div>
          {#if problem}<p role="alert" class="mt-2 text-status-caution-label">{problem}</p>{/if}
        </details>
      {/snippet}
    </ProjectConfig>
  </div>
</Drawer>
