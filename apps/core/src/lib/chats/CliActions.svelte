<script lang="ts">
  import { cliTarget } from '../credentials.ts';

  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { accountVariable } from '../credentials.ts';
  import type { Credential } from '../credentials.ts';
  import { actionOptions, actionSpec, type ActionKind } from '../cli-actions.ts';

  let {
    row,
    project,
    name,
    load
  }: { row: Credential; project: string; name: string; load: () => Promise<void> } = $props();
  let open = $state(false),
    busy = $state(false),
    error = $state(''),
    destination = $state(''),
    directory = $state(''),
    kind = $state<ActionKind>('preview');
  const extra = $derived(
    row.variables?.some((n) => n !== cliTarget(row.target)[1] && n !== accountVariable(row.target))
  );
  const missingAccount = $derived(accountVariable(row.target) && !row.accountHash);
  const options = $derived(actionOptions(row.target!));
  const input = $derived({ kind, destination: destination.trim(), directory: directory.trim() });
  const spec = $derived(actionSpec(row.target!, input));
  async function change(revoke?: string) {
    if (busy || (!revoke && (!spec || !project))) return;
    busy = true;
    error = '';
    try {
      const r = await send<{ ok: boolean }>('/api/credentials', 'POST', {
        cliAction: true,
        id: row.id,
        folder: row.folder,
        project,
        ...(revoke ? { revoke } : { action: input })
      });
      if (!r.ok) throw Error();
      open = false;
      await load();
    } catch {
      error = revoke
        ? 'Couldn’t confirm removal. Reload to check access.'
        : 'Couldn’t save. Check the installed tool, project directory and deployment config, or remove an existing match.';
    } finally {
      busy = false;
    }
  }
</script>

{#if options}
  <div class="grid min-w-0 gap-3 border-t border-border-subtle pt-3 mt-1 text-small">
    <div class="flex items-center gap-2 flex-wrap justify-between">
      <h4 class="font-medium text-content-primary">Always allow in Auto</h4>
      {#if !open && project && !missingAccount && !extra}
        <Button
          size="sm"
          variant="secondary"
          onclick={() => {
            open = true;
            kind = options?.deploy ? 'preview' : 'read';
            destination = '';
            directory = '';
            error = '';
          }}
        >
          Add action
        </Button>
      {/if}
    </div>
    {#each row.actions ?? [] as action (action.id)}
      <div class="grid gap-1 min-w-0">
        <div class="flex gap-2 items-center justify-between">
          <strong
            class={action.kind === 'production'
              ? 'text-status-danger-label'
              : 'text-content-primary'}
          >
            {action.kind === 'production'
              ? 'Production'
              : action.kind === 'preview'
                ? 'Preview'
                : 'Read'} · <span class="break-all">{action.destination}</span>
          </strong>
          <Button size="sm" variant="danger" disabled={busy} onclick={() => change(action.id)}>
            Revoke
          </Button>
        </div>
        <code class="break-all text-caption">
          {action.project}{action.directory ? '/' + action.directory : ''}
        </code>
        <code class="break-all text-caption">
          {options.tool}
          {actionSpec(row.target!, action)?.args.join(' ')}
        </code>
        <p class="text-caption">
          {action.project === project
            ? 'Ask “' + actionSpec(row.target!, action)?.prompt + '”'
            : 'Inactive for this project'}
        </p>
      </div>
    {/each}
    {#if extra}<p>
        This set has extra variables that could change the destination. Review each command before
        it runs.
      </p>{:else if missingAccount}<p>
        Add {accountVariable(row.target)} in Manage before trusting a deployment.
      </p>
    {:else if !project}
      <p>Save a project in General before adding actions.</p>
    {:else if open}
      <div class="grid min-w-0 gap-3">
        {#if options.deploy}
          <Dropdown
            class="w-full"
            label="Environment"
            options={[
              { value: 'preview', label: 'Preview deployment' },
              { value: 'production', label: 'Production deployment' }
            ]}
            bind:value={kind}
          />
        {/if}
        <div class="grid gap-3 @lg:grid-cols-2">
          <label class="grid gap-1 min-w-0">
            {options.label}<input
              class="field min-w-0 w-full h-9 px-3"
              autocomplete="off"
              spellcheck="false"
              bind:value={destination}
              placeholder={options.example}
            />
          </label>
          <label class="grid gap-1 min-w-0">
            Subfolder (optional)<input
              class="field min-w-0 w-full h-9 px-3"
              autocomplete="off"
              spellcheck="false"
              bind:value={directory}
              placeholder="Project root"
            />
          </label>
        </div>
        {#if spec}
          <div class="grid gap-2 rounded-8 bg-surface-inset p-3">
            <code class="break-all text-caption">
              {project}{input.directory ? '/' + input.directory : ''}
            </code>
            <code class="break-all text-content-primary">
              {cliTarget(row.target)[0]}
              {spec.args.join(' ')}
            </code>
            <p>Ask “{spec.prompt}” in {name}.</p>
          </div>
        {:else if destination.trim()}<p class="text-status-danger-label">
            Use a destination like {options.example} and a relative subfolder.
          </p>{/if}
        {#if kind === 'preview'}<p>
            Previews may be public and share live resources. Check your project settings first.
          </p>{/if}
        {#if kind === 'production'}<p class="font-medium text-status-danger-label">
            This can publish live changes without another click.
          </p>{/if}
        <p>
          Only in this folder, including its worktrees. The tool and its children can use {row.label},
          run project code as you and spend money. Trust only projects you control.
        </p>
        <div class="flex flex-wrap gap-2 justify-end">
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            onclick={() => {
              open = false;
              error = '';
            }}
          >
            Cancel
          </Button>
          <Button size="sm" disabled={!spec || busy} onclick={() => change()}>
            Always allow {kind === 'read' ? 'this read' : kind}
          </Button>
        </div>
      </div>
    {:else if !row.actions?.length}
      <p class="text-caption">Ask each time. Add a specific action to skip the command review.</p>
    {/if}
    {#if error}<p class="text-status-danger-label" role="alert">{error}</p>{/if}
  </div>
{/if}
