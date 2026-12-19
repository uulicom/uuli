<script lang="ts">
  import { cliTarget } from '../credentials.ts';

  import { untrack } from 'svelte';
  import {
    cliVariable,
    validExecutable,
    type Credential,
    type CliSettings
  } from '../credentials.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  let {
    initial,
    source,
    folder,
    chat,
    save,
    cancel
  }: {
    initial?: Credential;
    source?: Credential;
    folder: string;
    chat: string;
    save: (input: CliSettings) => Promise<boolean>;
    cancel: () => void;
  } = $props();
  const base = untrack(() => initial ?? source);
  const names = base?.variables ?? [cliTarget(base?.target)[1] ?? ''];
  let label = $state(untrack(() => initial?.label ?? '')),
    executable = $state(cliTarget(base?.target)[0] ?? ''),
    children = $state(untrack(() => !!initial?.children));
  let fields = $state(
    names.map((name) => ({
      name,
      original: name,
      element: undefined as HTMLInputElement | undefined
    }))
  );
  let busy = $state(false),
    error = $state('');
  async function submit() {
    if (busy) return;
    const variables = fields.map((f) => ({
      name: f.name.trim(),
      value: f.element?.value || undefined
    }));
    if (!label.trim() || !validExecutable(executable.trim())) {
      error = 'Name the account and enter the absolute path to the installed tool, without spaces.';
      return;
    }
    if (variables.some((v) => !cliVariable(v.name))) {
      error = 'Use service variable names. Shell, runtime and network controls are reserved.';
      return;
    }
    if (new Set(variables.map((v) => v.name)).size !== variables.length) {
      error = 'Each variable name must be unique.';
      return;
    }
    if (variables.some((v, i) => !v.value && (!initial || v.name !== fields[i].original))) {
      error = 'Enter a value for each new variable.';
      return;
    }
    busy = true;
    try {
      if (
        !(await save({
          folder,
          ...(chat ? { chat } : {}),
          id: initial?.id,
          executable: executable.trim(),
          label: label.trim(),
          children: !chat && children,
          variables
        }))
      )
        error =
          'Check the variable names and values. Only one set per executable can be saved in this scope.';
    } catch {
      error = 'Couldn’t confirm the save. Reopen CLI access to check.';
    } finally {
      for (const field of fields) if (field.element) field.element.value = '';
      busy = false;
    }
  }
</script>

<div class="grid gap-4 text-small min-w-0">
  <div class="grid gap-3 @lg:grid-cols-[2fr_3fr] min-w-0">
    <label class="grid min-w-0 gap-1">
      Account label<input
        class="field min-w-0 w-full h-9 px-3"
        placeholder="My service"
        maxlength="48"
        autocomplete="off"
        bind:value={label}
      />
    </label>
    <label class="grid min-w-0 gap-1">
      Executable path<input
        class="field min-w-0 w-full h-9 px-3"
        placeholder="/usr/local/bin/tool"
        autocomplete="off"
        disabled={!!initial}
        spellcheck="false"
        bind:value={executable}
      />
    </label>
  </div>
  <div class="grid min-w-0 gap-2">
    <div class="flex items-center gap-2 justify-between">
      <h4 class="font-medium">Environment variables</h4>
      <Button
        size="sm"
        variant="secondary"
        onclick={() => fields.push({ name: '', original: '', element: undefined })}
      >
        Add variable
      </Button>
    </div>
    {#each fields as field, i (field)}
      <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-center">
        <div class="grid min-w-0 gap-2 @lg:grid-cols-2">
          <input
            class="field w-full min-w-0 h-9 px-3 font-mono"
            aria-label={'Variable name ' + (i + 1)}
            bind:value={field.name}
            placeholder={i === 0 ? 'SERVICE_API_TOKEN' : 'SERVICE_ACCOUNT_ID'}
            autocomplete="off"
            spellcheck="false"
          />
          <input
            class="field w-full min-w-0 h-9 px-3"
            aria-label={'Variable value ' + (i + 1)}
            type="password"
            bind:this={field.element}
            placeholder={initial && field.original && field.name === field.original
              ? 'Keep saved value'
              : 'Enter value'}
            autocomplete="new-password"
            spellcheck="false"
          />
        </div>
        <Button
          size="sm"
          variant="quiet"
          disabled={fields.length === 1}
          aria-label={'Remove variable ' + (i + 1)}
          onclick={() => fields.splice(i, 1)}
        >
          <Icon name="trash" size={16} />
        </Button>
      </div>
    {/each}
    <p class="flex gap-2 items-center text-caption text-content-secondary">
      <Icon name="lock" size={15} />Values stay in Mac Keychain. Only this tool and its children
      receive them.
    </p>
  </div>
  {#if !chat}<label class="flex items-center gap-2">
      <input
        class="size-4 accent-(--color-accent)"
        type="checkbox"
        bind:checked={children}
      />Include subfolders
    </label>{/if}
  {#if initial?.actions?.length}<p>Saving a new set clears its trusted actions.</p>{/if}
  {#if source}<p>This replaces the inherited set. Enter every value the tool needs.</p>{/if}
  {#if error}<p role="alert" class="text-status-danger-label">{error}</p>{/if}
  <div class="flex justify-end gap-2">
    <Button size="sm" variant="quiet" disabled={busy} onclick={cancel}>Cancel</Button><Button
      size="sm"
      {busy}
      onclick={submit}
    >
      Save to Keychain
    </Button>
  </div>
</div>
