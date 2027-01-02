<script lang="ts">
  import { cliTarget } from '../credentials.ts';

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

  let {
    folder,
    connected,
    project,
    developerIdentity,
    onConnections
  }: {
    folder: ChatFolder;
    project: string;
    connected: boolean;
    developerIdentity?: string;
    onConnections: (keys: string[]) => void;
  } = $props();
  let data = $state<{
    githubLogin: string;
    rows: Credential[];
    folders: ChatFolder[];
    chats: { id: string; title: string }[];
  }>();
  type Account = { login: string; active: boolean };
  let accounts = $state<Account[]>(),
    loading = $state(false),
    githubError = $state(''),
    githubMessage = $state('');
  const logins = $derived([
    { value: '', label: 'Use active login' },
    ...(accounts ?? []).map((a) => ({
      value: a.login,
      label: '@' + a.login + (a.active ? ' (active)' : '')
    })),
    ...(data?.githubLogin && !accounts?.some((a) => a.login === data?.githubLogin)
      ? [
          {
            value: data.githubLogin,
            label: '@' + data.githubLogin + (accounts ? ' (unavailable)' : '')
          }
        ]
      : [])
  ]);
  async function github(login?: string) {
    if (!data || loading) return;
    const id = folder.id;
    loading = true;
    githubError = githubMessage = '';
    try {
      const r = await send<{ ok: boolean; accounts?: Account[] }>('/api/credentials', 'POST', {
        github: login === undefined ? 'list' : 'select',
        folder: id,
        login
      });
      if (id !== folder.id) return;
      if (!r.ok) throw new Error();
      if (login === undefined) {
        accounts = r.accounts ?? [];
        if (!accounts.length)
          githubError = 'No logins found. Sign in with gh auth login, then refresh.';
      } else {
        data.githubLogin = login;
        githubMessage = login
          ? 'Using @' + login + ' for new work in ' + folder.name + '.'
          : 'Using the active GitHub CLI login for new work.';
      }
    } catch {
      githubError =
        login === undefined
          ? 'Couldn’t check GitHub CLI. Check your connection and gh auth status.'
          : 'Couldn’t verify or save this login. Your previous choice still applies.';
    } finally {
      loading = false;
    }
  }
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
    const identity = !input.chat && connected ? developerIdentity : undefined;
    const result = await send<{ ok: boolean; connections?: string[] }>('/api/credentials', 'POST', {
      cliVariables: input,
      developerIdentity: identity
    });
    if (!result.ok) return false;
    edit = undefined;
    if (result.connections) onConnections(result.connections);
    message =
      'Saved variables for ' +
      scope +
      '.' +
      (identity
        ? result.connections
          ? ' Auto chats in this folder can use this account.'
          : ' Review access in the next Auto chat.'
        : '');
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
    {#if data}
      <div class="grid min-w-0 gap-2 border-b border-border-subtle pb-5">
        <h2 class="text-base font-semibold text-content-primary">GitHub CLI</h2>
        <p class="text-small">
          Choose a github.com login for chats in <strong class="font-medium text-content-primary">
            {folder.name}
          </strong>. Other folders and Terminal keep their own login.
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <div class="min-w-0 flex-1 basis-48">
            <Dropdown
              class="w-full min-w-0"
              label="GitHub CLI login"
              options={logins}
              value={data.githubLogin ?? ''}
              disabled={loading || (!accounts && !data.githubLogin)}
              onchange={(value) => void github(value)}
            />
          </div>
          <Button size="sm" disabled={loading} onclick={() => void github()}>
            {loading ? 'Checking…' : accounts ? 'Refresh' : 'Find logins'}
          </Button>
        </div>
        {#if githubError}<p role="alert" class="text-small text-status-danger-label">
            {githubError}
          </p>
        {:else if githubMessage}<p role="status" class="text-small text-accent-label">
            {githubMessage}
          </p>
        {:else if accounts && data.githubLogin && !accounts.some((a) => a.login === data?.githubLogin)}<p
            role="alert"
            class="text-small text-status-danger-label"
          >
            Sign in again or choose another login.
          </p>
        {:else}<p class="text-caption text-content-muted">
            Checks signed-in accounts with GitHub. Uuli saves only the login name.
          </p>{/if}
      </div>
    {/if}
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
        {#if !chat && connected && developerIdentity}
          <p class="text-small text-content-secondary">
            Saving allows Auto chats in this folder to run any command with this account. Commands
            can change resources or spend money.
          </p>
        {/if}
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
            {const own = $derived(chat ? row.chat === chat : row.folder === folder.id)}
            <div class="p-4 grid gap-2">
              <div class="flex items-center flex-wrap gap-2">
                <div class="flex-1 min-w-0">
                  <p class="font-medium text-content-primary break-words">{row.label}</p>
                  {#each row.variables ?? [cliTarget(row.target)[1]] as variable}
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
