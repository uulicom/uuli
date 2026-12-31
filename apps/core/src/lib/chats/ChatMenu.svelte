<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import ToolbarMenu from './ToolbarMenu.svelte';
  import Icon from '../ui/Icon.svelte';
  let {
    open = $bindable(false),
    attach,
    forgetPages,
    coordination,
    tools = [],
    preview,
    servers,
    extra,
    find,
    save,
    read,
    archive,
    archived,
    remove,
    speaking,
    saving,
    source,
    task
  }: {
    open?: boolean;
    attach?: () => void;
    coordination?: () => void;
    forgetPages?: { label: string; run: () => Promise<void> };
    tools?: import('#lib/ui/commands.ts').Command[];
    preview?: () => void;
    servers?: () => void;
    extra?: import('svelte').Snippet;
    find: () => void;
    save: () => void;
    read: () => void;
    archive?: () => void;
    archived: boolean;
    remove: () => void;
    speaking: boolean;
    saving: boolean;
    source?: string;
    task?: string;
  } = $props();

  const item = 'flex w-full min-h-9 items-center gap-2.5 px-2.5 rounded-8 hover:bg-surface-inset';
  function choose(action: () => void) {
    open = false;
    action();
  }
</script>

<ToolbarMenu label="Chat options" bind:open class="size-8 rounded-8 shrink-0" width="w-64">
  {#snippet trigger()}<Icon name="dots" size={21} stroke={3.2} />{/snippet}
  {#if attach}<button class={item} onclick={() => choose(attach!)}>
      <Icon name="box" size={17} />Attach project…
    </button>{/if}
  {#if extra}{@render extra()}{/if}
  {#if preview}<button class={item} onclick={() => choose(preview!)}>
      <Icon name="eye" size={17} />Preview
    </button>{/if}
  {#if servers}<button class={item} onclick={() => choose(servers!)}>
      <Icon name="server" size={17} />Servers
    </button>{/if}
  {#each tools as option}
    <button class={item + ' text-start'} onclick={() => choose(() => void option.run())}>
      <Icon name={option.icon ?? 'bolt'} size={17} />{option.label}
    </button>
  {/each}
  {#if coordination}<button class={item} onclick={() => choose(coordination!)}>
      <Icon name="chat" size={17} />Chat coordination…
    </button>{/if}
  {#if forgetPages}<button
      class={item + ' text-start'}
      onclick={() => choose(() => void forgetPages?.run())}
    >
      <Icon name="lock" size={17} />{forgetPages.label}
    </button>{/if}
  <button class={item} onclick={() => choose(find)}>
    <Icon name="search" size={17} />Find in chat<kbd
      class="ms-auto text-content-muted text-caption"
    >
      {platform.shortcut.label('F')}
    </kbd>
  </button>
  <button class={item} aria-expanded={saving} onclick={() => choose(save)}>
    <Icon name="folder" size={17} />Automatic file saving<Icon
      name="chevron-right"
      class="ms-auto"
      size={14}
    />
  </button>
  <button class={item} aria-pressed={speaking} onclick={() => choose(read)}>
    <Icon name="speaker" size={17} />Read replies aloud<span
      class="ms-auto text-content-muted text-caption"
    >
      {speaking ? 'On' : 'Off'}
    </span>
  </button>
  {#if source}<a class={item} href={'/chats/' + encodeURIComponent(source)}>
      <Icon name="chat" size={17} />Source chat
    </a>{/if}
  {#if task}<a class={item} href={'/list#item=' + encodeURIComponent(task)}>
      <Icon name="list" size={17} />Back to task
    </a>{/if}
  <hr class="my-1 border-border-subtle" />
  {#if archive}
    <button class={item} onclick={() => choose(archive)}>
      <Icon name={archived ? 'undo' : 'archive'} size={17} />{archived ? 'Bring back' : 'Archive'}
    </button>
  {/if}
  <button
    class="{item} text-status-danger-label hover:bg-status-danger-surface"
    onclick={() => choose(remove)}
  >
    <Icon name="trash" size={17} />Delete chat…
  </button>
</ToolbarMenu>
