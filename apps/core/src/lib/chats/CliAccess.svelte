<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import { cliOverrides, type Credential, type CliSettings } from '../credentials.ts';
  import CliActions from './CliActions.svelte';
  import CliVariables from './CliVariables.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { folderTree } from './folder-tree.ts';
  import type { ChatFolder } from './folders.svelte.ts';

  let { folder, connected, project }: { folder: ChatFolder; project: string; connected: boolean } =
    $props();
  let data = $state<{
    rows: Credential[];
    folders: ChatFolder[];
    chats: { id: string; title: string }[];
  }>();
  let chat = $state('');
  const options = $derived([
    { value: '', label: 'Folder default' },
    ...(data?.chats ?? []).map((c) => ({ value: c.id, label: 'Chat · ' + (c.title || 'Untitled') }))
  ]);
  const scope = $derived(
    chat ? (options.find((o) => o.value === chat)?.label ?? 'Chat unavailable') : folder.name
  );
  const path = $derived([
    folder.id,
    ...(
      folderTree(data?.folders ?? []).find((e) => e.f.id === folder.id)?.ancestors ?? []
    ).toReversed()
  ]);
  const groups = $derived(cliOverrides(data?.rows ?? [], path, chat || undefined));
  let edit = $state<{ row?: Credential; source?: Credential }>(),
    removing = $state(''),
    error = $state(''),
    message = $state('');
  async function load() {
    try {
      data = await get('/api/credentials?folder=' + encodeURIComponent(folder.id));
      error = '';
    } catch {
      error = 'Couldn’t load CLI access. Reopen this tab to try again.';
    }
  }
  onMount(() => {
    void load();
  });
  async function save(input: CliSettings) {
    const result = await send<{ ok: boolean }>('/api/credentials', 'POST', { cliVariables: input });
    if (!result.ok) return false;
    edit = undefined;
    message = 'Saved variables for ' + scope + '.';
    await load();
    return true;
  }
  async function remove(id: string) {
    const result = await send<{ ok: boolean }>('/api/credentials', 'POST', {
      remove: true,
      id
    }).catch(() => null);
    removing = '';
    if (!result?.ok) {
      error = 'Couldn’t confirm removal from Keychain.';
      return;
    }
    message = 'Variables removed. Future commands use the next available sign-in.';
    await load();
  }
</script>

<div class="grid gap-5 items-start @4xl:grid-cols-[minmax(0,2fr)_minmax(15rem,1fr)]">
  <section class="grid min-w-0 gap-4">
    <div class="flex items-center justify-between gap-2 flex-wrap">
      <h2 class="text-base font-semibold text-content-primary">CLI variables</h2>
      {#if data && !edit}<Button
          size="sm"
          onclick={() => {
            edit = {};
            removing = '';
            message = '';
          }}
        >
          Add override
        </Button>{/if}
    </div>
    {#if data?.chats?.length}
      <div class="grid gap-1 min-w-0 text-small">
        <span class="font-medium text-content-primary">Apply to</span><Dropdown
          label="Apply to"
          class="w-full min-w-0"
          {options}
          value={chat}
          disabled={!!edit}
          onchange={(value) => {
            chat = value;
            removing = '';
            message = '';
            error = '';
          }}
        />
      </div>{/if}
    {#if !connected}<p class="text-status-danger-label">
        Connected tools are off. Enable them in General to use these variables.
      </p>{/if}
    {#if error}<p role="alert" class="text-status-danger-label">{error}</p>
    {:else if message}<p role="status" class="text-small text-accent-label">{message}</p>{/if}
    {#if edit}
      <div
        class="rounded-14 border border-border-subtle bg-surface-card p-5 grid min-w-0 gap-4 text-content-primary"
      >
        <h3 class="font-semibold">
          {edit.row ? 'Manage ' + edit.row.label : 'New override for ' + scope}
        </h3>
        <CliVariables
          initial={edit.row}
          source={edit.source}
          folder={folder.id}
          {chat}
          {save}
          cancel={() => (edit = undefined)}
        />
      </div>
    {:else if data}
      {#each [...groups] as [tool, entries] (tool)}
        <div
          class="rounded-14 border border-border-subtle bg-surface-card divide-y divide-border-subtle"
        >
          <div class="p-4 flex items-center gap-3">
            <span class="rounded-8 bg-accent-surface text-accent-label p-2">
              <Icon name="terminal" size={18} />
            </span>
            <div class="min-w-0">
              <h3 class="font-semibold text-content-primary break-all">{tool.split('/').at(-1)}</h3>
              <code class="break-all text-caption">{tool}</code>
            </div>
          </div>
          {#each entries as row (row.id)}
            {@const own = chat ? row.chat === chat : row.folder === folder.id}
            <div class="p-4 grid gap-2">
              <div class="flex items-center flex-wrap gap-2">
                <div class="flex-1 min-w-0">
                  <p class="font-medium text-content-primary break-words">{row.label}</p>
                  {#each row.variables ?? [row.target?.split(' ')[1]] as variable}
                    <code class="block break-all text-caption">{variable}</code>
                  {/each}
                </div>
                {#if own}
                  {#if row.keychain}<Button
                      variant="secondary"
                      size="sm"
                      onclick={() => {
                        edit = { row };
                        message = '';
                        removing = '';
                      }}
                    >
                      Manage
                    </Button>{/if}
                  <Button
                    variant="danger"
                    size="sm"
                    onclick={() => {
                      removing = row.id;
                      message = '';
                    }}
                  >
                    Remove
                  </Button>
                {:else}
                  <Button
                    variant="secondary"
                    size="sm"
                    onclick={() => {
                      edit = { source: row };
                      message = '';
                      removing = '';
                    }}
                  >
                    Override here
                  </Button>
                {/if}
              </div>
              <p class="text-caption">
                {!row.keychain
                  ? 'Reconnect in Settings → Credentials'
                  : own
                    ? chat
                      ? 'This chat only'
                      : row.children
                        ? 'This folder and subfolders'
                        : 'This folder only'
                    : 'Inherited from ' + data.folders.find((f) => f.id === row.folder)?.name}
              </p>
              {#if !chat && own && row.keychain && removing !== row.id}
                <CliActions {row} {project} {load} name={folder.name} />
              {/if}
              {#if removing === row.id}
                <p>
                  Remove this set of variables from Mac Keychain? An inherited override or the
                  tool’s own account could apply next.
                </p>
                <div class="flex gap-2 justify-end">
                  <Button variant="quiet" size="sm" onclick={() => (removing = '')}>
                    Cancel
                  </Button><Button variant="danger" size="sm" onclick={() => remove(row.id)}>
                    Remove variables
                  </Button>
                </div>
              {/if}
            </div>
          {/each}
          {#if entries.length > 1}<p class="p-4 text-caption">
              Multiple variables are configured. Specify which variable to use for each command.
            </p>{/if}
        </div>
      {:else}
        <div
          class="rounded-14 border border-border-subtle bg-surface-card p-5 flex items-start gap-3"
        >
          <span class="rounded-8 bg-accent-surface text-accent-label p-2">
            <Icon name="terminal" size={18} />
          </span>
          <div class="grid gap-1">
            <h3 class="font-semibold text-content-primary">Use the tool’s sign-in</h3>
            <p>
              Add an override when chats in {folder.name} should use a different account for an installed
              tool.
            </p>
          </div>
        </div>
      {/each}
    {/if}
  </section>
  <aside class="grid gap-3 bg-surface-inset rounded-14 p-5 text-small">
    <h3 class="flex gap-2 items-center text-content-primary font-semibold">
      <Icon name="lock" size={16} />How access works
    </h3>
    <p>
      A chat override replaces all variables for that tool. Otherwise Uuli uses the closest folder’s
      set.
    </p>
    <p>
      Only the selected CLI and its children get the values. Shell scripts and development servers
      have separate settings.
    </p>
    <p>
      Auto can reuse an action you save here on a direct request. Production and preview need
      separate approvals. CLI actions in PR checkouts and unrecognized commands still ask.
    </p>
    <p class="text-caption text-content-muted">
      Changes here take effect immediately for new commands.
    </p>
  </aside>
</div>
