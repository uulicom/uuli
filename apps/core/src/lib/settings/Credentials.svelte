<script lang="ts">
  import { cliTarget } from '../credentials.ts';

  import { onMount } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { services, type Credential } from '../credentials.ts';
  import CredentialForm from './CredentialForm.svelte';
  import { folderTree } from '../chats/folder-tree.ts';
  import type { ChatFolder } from '../chats/folders.svelte.ts';
  import { send } from '#lib/api.ts';
  let rows = $state<Credential[]>([]),
    folders = $state<ChatFolder[]>([]);
  let editing = $state(''),
    removing = $state(''),
    error = $state(''),
    active = $state(false);
  const options = $derived(folderTree(folders).map(({ f, path }) => ({ id: f.id, name: path })));
  async function load() {
    try {
      const response = await fetch('/api/credentials');
      if (!response.ok) return;
      const data = await response.json();
      rows = data.rows;
      folders = data.folders;
      active = true;
    } catch {
      error = 'Unable to load credentials.';
    }
  }
  onMount(() => {
    void load();
  });
  async function update(body: unknown) {
    const result = await send<{ ok: boolean }>('/api/credentials', 'POST', body);
    if (!result.ok) return false;
    error = '';
    editing = '';
    removing = '';
    await load();
    return true;
  }
  async function remove(id: string) {
    if (!(await update({ remove: true, id }).catch(() => false)))
      error = 'Could not confirm removal from the credential store. Try again.';
  }
</script>

{#if active}
  <section class="grid gap-3">
    <div class="flex gap-3 justify-between items-center">
      <h2 class="text-heading font-semibold">Credentials</h2>
      <Button
        size="sm"
        variant="secondary"
        onclick={() => {
          editing = 'new';
          removing = '';
        }}
      >
        Add credential
      </Button>
    </div>
    <p class="text-small text-content-secondary">
      Keep tokens in the system credential store. A folder can share access with its subfolders. A
      closer folder’s settings take priority.
    </p>
    <div class="card divide-y divide-border-subtle">
      {#if editing === 'new'}<div class="p-4">
          <CredentialForm
            folders={options}
            save={(service, target, choice) => update({ service, target, choice })}
            cancel={() => (editing = '')}
          />
        </div>
      {:else if !rows.length}<div class="flex gap-3 p-4 text-content-muted text-small items-center">
          <Icon name="key" />No credentials saved yet
        </div>{/if}
      {#each rows as row (row.id)}
        {const folder = $derived(options.find((f) => f.id === row.folder))}
        <div class="p-4 grid gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <Icon name="key" size={18} />
            <div class="min-w-0 flex-[1_1_14rem]">
              <p class="text-small font-semibold break-words">{row.label}</p>
              <p class="text-caption text-content-secondary break-words">
                {#if !Object.hasOwn(services, row.service)}Inactive · Add this credential again with
                  a specific destination.{:else if !row.keychain}Temporary · Reconnect on the next
                  request or remove and add again.{:else}{services[row.service]} · {folder
                    ? folder.name + (row.children ? ' and subfolders' : '')
                    : row.chat
                      ? 'One chat'
                      : row.folder
                        ? 'Folder unavailable'
                        : 'Ask each time'}{/if}
              </p>
              {#if row.packageScopes}<p class="text-caption text-content-secondary">
                  Packages in {row.packageScopes.join(' and ')} only
                </p>{/if}
              {#if row.target}<code class="text-caption text-content-secondary break-all">
                  {row.variables
                    ? cliTarget(row.target)[0] + ' · ' + row.variables.join(', ')
                    : row.target}
                </code>{/if}
            </div>
            <div class="ms-auto flex flex-wrap gap-1">
              {#if row.variables}<span class="text-caption text-content-secondary">
                  Manage variables in Folder settings
                </span>{:else if row.keychain && Object.hasOwn(services, row.service)}<Button
                  variant="quiet"
                  size="sm"
                  onclick={() => {
                    editing = row.id;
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
                  editing = '';
                }}
              >
                Remove
              </Button>
            </div>
          </div>
          {#if editing === row.id}
            <CredentialForm
              initial={row}
              folders={options}
              cancel={() => (editing = '')}
              save={(service, target, choice) => update({ service, target, choice })}
            />
          {:else if removing === row.id}
            <p class="text-small">
              Remove this token from the credential store and stop future access? The token stays
              valid with the provider.
            </p>
            <div class="flex gap-2 justify-end">
              <Button size="sm" variant="quiet" onclick={() => (removing = '')}>
                Cancel
              </Button><Button size="sm" variant="danger" onclick={() => remove(row.id)}>
                Remove token
              </Button>
            </div>
          {/if}
        </div>
      {/each}
    </div>
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/if}
