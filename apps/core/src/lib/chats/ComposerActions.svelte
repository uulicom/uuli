<script lang="ts">
  import { DropdownMenu } from 'bits-ui';
  import Icon from '#lib/ui/Icon.svelte';

  let {
    attach,
    invite,
    workflow,
    project,
    linked,
    disabled
  }: {
    attach: () => void;
    invite?: () => void;
    workflow?: () => void;
    project?: () => void;
    linked: boolean;
    disabled: boolean;
  } = $props();

  const item =
    'flex min-h-9 gap-2.5 items-center px-2.5 py-1.5 text-start rounded-8 data-highlighted:bg-surface-inset';
  let follow = false;
  // A menu action may focus the message or open a second dialog.
  function run(action: () => void) {
    follow = true;
    action();
  }
</script>

<DropdownMenu.Root
  onOpenChange={(open) => {
    if (open) follow = false;
  }}
>
  <DropdownMenu.Trigger
    type="button"
    {disabled}
    aria-label="Add to message"
    title="Add to message"
    class="pressable text-content-muted hover:text-content-primary hover:bg-surface-card-hover grid size-9 shrink-0 place-items-center rounded-10 data-[state=open]:bg-accent-surface data-[state=open]:text-accent-label @max-[470px]:w-7.5"
  >
    <Icon name="plus" size={20} />
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <DropdownMenu.Content
      side="top"
      align="start"
      collisionPadding={10}
      sideOffset={5}
      onCloseAutoFocus={(event) => {
        if (follow) event.preventDefault();
      }}
      class="z-50 w-52 max-h-[var(--bits-dropdown-menu-content-available-height)] overflow-y-auto rounded-12 border border-border-subtle bg-surface-card p-1 text-small text-content-primary shadow-2"
    >
      <DropdownMenu.Item class={item} onSelect={attach}>
        <Icon name="file" size={16} />Attach files
      </DropdownMenu.Item>
      {#if invite}
        <DropdownMenu.Item class={item} onSelect={() => invite && run(invite)}>
          <Icon name="at" size={16} />Invite agent <span class="ms-auto text-content-muted">@</span>
        </DropdownMenu.Item>
      {/if}
      {#if workflow}
        <DropdownMenu.Item class={item} onSelect={() => workflow && run(workflow)}>
          <Icon name="flow" size={16} />Run workflow
          <span class="ms-auto text-content-muted">/</span>
        </DropdownMenu.Item>
      {/if}
      {#if project}
        <DropdownMenu.Item class={item} onSelect={() => project && run(project)}>
          <Icon name="folder-plus" size={16} />{linked ? 'Switch project…' : 'Attach project'}
        </DropdownMenu.Item>
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>
