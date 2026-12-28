<script lang="ts">
  import type { Snippet } from 'svelte';
  import Confirm from '#lib/ui/Confirm.svelte';

  let {
    project,
    direct = false,
    connectionsOff = false,
    firstChat = false,
    busy = false,
    onconfirm,
    oncancel,
    children
  }: {
    project: string;
    direct?: boolean;
    connectionsOff?: boolean;
    firstChat?: boolean;
    busy?: boolean;
    onconfirm: () => void | Promise<void>;
    oncancel: () => void;
    children?: Snippet;
  } = $props();
</script>

<Confirm
  title="Enable Developer Mode for this folder?"
  confirm="Enable and save"
  danger={false}
  wide
  contained
  {busy}
  {onconfirm}
  {oncancel}
>
  <div class="flex min-h-0 flex-col gap-2 overflow-y-auto">
    <p class="font-medium wrap-anywhere">{project}</p>
    {@render children?.()}
    <p>
      {firstChat ? 'This chat and new chats' : 'New chats'} here and in inheriting subfolders use Auto
      with any compatible AI profile.
      {#if direct}Direct checkout edits the files in this folder, including any nested projects.
        Chats share those changes.
      {:else}Each chat starts in an isolated Git worktree.{/if}
    </p>
    <p>
      Auto lets your provider review commands automatically. It can use project settings and MCP
      servers and may save session history.
      {#if connectionsOff}Uuli connections stay off. Your provider’s settings still apply.{/if}
    </p>
    <p>
      Your AI’s commands can run as your Mac user, read files, use signed-in accounts and change
      remote resources. Files and output can go straight to your AI without Uuli’s filters or Undo.
    </p>
    <p>
      Preview servers keep their own permissions.{#if !firstChat}
        This also saves your other folder changes.{/if}
    </p>
  </div>
</Confirm>
