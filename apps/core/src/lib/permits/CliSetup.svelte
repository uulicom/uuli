<script lang="ts">
  import { untrack } from 'svelte';
  import type { CliProposal } from '../credentials.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import type { PermitAsk } from './types.ts';
  import { answer } from './permits.svelte.ts';

  let { ask, setup, cancel }: { ask: PermitAsk; setup: CliProposal; cancel: () => void } = $props();
  let project = $state('');
  let label = $state(untrack(() => setup.executable.split('/').at(-1) ?? ''));
  const canUseFolder = $derived(!!setup.folder && !setup.folderTaken);
  let scope = $derived<'chat' | 'folder'>(canUseFolder ? 'folder' : 'chat');
  let error = $state(''),
    busy = $state(false);
  const inputs: HTMLInputElement[] = [];
  const fullPath = $derived(
    (setup.needsProject && project.trim() ? project.trim().replace(/\/$/, '') + '/' : '') +
      setup.executable
  );
  async function save(verify = false, useNow = false) {
    if (busy) return;
    if (setup.existing) {
      if (!verify || !setup.check) return;
      busy = true;
      try {
        await answer(ask, true, false, undefined, undefined, { verify: true });
      } catch {
        error = 'Couldn’t confirm your choice. Check the chat before trying again.';
      } finally {
        busy = false;
      }
      return;
    }
    if (setup.needsProject && !/^~?\//.test(project.trim())) {
      error = 'Enter a project folder starting with / or ~/.';
      return;
    }
    const values = inputs.map((input) => input.value);
    const missing = setup.names.findIndex((key, i) => !values[i] && !setup.optional?.includes(key));
    if (!label.trim() || missing >= 0) {
      error = 'Enter a label and the required values.';
      inputs[missing]?.focus();
      return;
    }
    if (values.some((v) => v.length >= 6 && label.includes(v))) {
      error = 'Keep values out of the account label.';
      return;
    }
    busy = true;
    try {
      await answer(ask, true, false, undefined, undefined, {
        scope,
        ...(verify ? { verify: true } : {}),
        ...(useNow ? { useNow: true } : {}),
        label: label.trim(),
        values,
        ...(setup.needsProject ? { project: project.trim() } : {})
      });
    } catch {
      error = 'Couldn’t confirm your choice. Check CLI access before trying again.';
    } finally {
      for (const input of inputs) if (input) input.value = '';
      busy = false;
    }
  }
</script>

<div class="grid min-w-0 gap-4 text-small text-content-primary">
  <div class="grid min-w-0 gap-2">
    {#if setup.needsProject}
      <label class="grid min-w-0 gap-1 font-medium">
        Source repository
        <input
          class="field h-9 min-w-0 w-full px-3"
          autocomplete="off"
          placeholder="~/Projects/my-app"
          oninput={() => (error = '')}
          bind:value={project}
        />
      </label>
    {/if}
    <code class="rounded-8 bg-surface-inset px-3 py-2 wrap-anywhere">
      {#each fullPath.split('/') as part, i}{#if i}/{/if}<wbr />{part}{/each}
    </code>
    {#if setup.projectTool && !setup.existing && !setup.native}
      <p class="text-content-secondary">
        Only use a project you trust. Future commands with Mac access need separate approval.
      </p>
    {/if}
  </div>
  {#if !setup.existing}
    <label class="grid min-w-0 gap-1 font-medium">
      Account label
      <input
        class="field h-9 min-w-0 w-full px-3"
        maxlength="48"
        autocomplete="off"
        bind:value={label}
      />
    </label>
    {#each setup.names as name, i}
      <label class="grid min-w-0 gap-1">
        <span class="flex flex-wrap items-baseline gap-x-2">
          <span class="font-mono break-all">{name}</span>
          {#if setup.optional?.includes(name)}
            <span class="text-caption font-sans text-content-secondary">Optional</span>{/if}
        </span>
        <input
          class="field h-9 min-w-0 w-full px-3"
          type="password"
          autocomplete="new-password"
          placeholder="Enter value"
          spellcheck="false"
          bind:this={inputs[i]}
        />
      </label>
    {/each}
    {#if canUseFolder}
      <div class="grid gap-1 min-w-0">
        <span class="font-medium">Use in</span>
        <Dropdown
          class="w-full"
          label="Use in"
          options={[
            { value: 'folder', label: 'All chats in this folder' },
            { value: 'chat', label: 'This chat only' }
          ]}
          bind:value={scope}
        />
        {#if scope === 'folder'}<p class="text-content-secondary break-words">
            Applies to {setup.folder}. Subfolders keep their own settings.
          </p>{/if}
      </div>
    {:else}
      <p class="text-content-secondary">
        This chat only.{#if setup.folderTaken}
          This chat will use its own account. Other chats keep the folder default.{/if}
      </p>
    {/if}
  {/if}
  {#if setup.native}
    <div class="rounded-8 bg-surface-inset p-3 grid gap-1">
      <div class="flex items-center gap-2 font-medium">
        <Icon name="lock" size={16} /> Mac Keychain
      </div>
      <p class="text-content-secondary">
        Save and use lets your AI run any command with this tool {setup.developerFolder &&
        scope === 'folder'
          ? 'in this session and future Auto chats in this folder'
          : 'for this work session'}. The tool and its children can read this checkout and use these
        values and the internet. Your AI receives filtered results. Commands can change your account
        or spend money.
      </p>
    </div>
  {:else if setup.check}
    <div class="grid gap-1 rounded-8 bg-surface-inset px-3 py-2">
      <div class="flex items-center gap-2 font-medium">
        <Icon name="lock" size={16} /> One-time connection check
      </div>
      <code class="wrap-anywhere">{setup.check}</code>
      <p class="text-content-secondary">
        This tool and its children get the saved values and internet access in a temporary sandbox.
        Your project stays read-only. Your AI sees only the result.
      </p>
    </div>
  {:else}
    <div class="flex gap-2 items-start text-content-secondary">
      <Icon name="lock" size={16} />
      <p>
        Values go to Mac Keychain. Only this tool and its children receive them on approved runs.
        Your AI sees the save result.
      </p>
    </div>
  {/if}
  {#if error}<p role="alert" class="text-status-danger-label">{error}</p>{/if}
  <div class="flex flex-wrap gap-2 justify-end">
    <Button variant="quiet" disabled={busy} onclick={cancel}>Not now</Button>
    {#if setup.native}
      <Button variant="secondary" disabled={busy} onclick={() => save()}>Save only</Button>
      <Button {busy} onclick={() => save(false, true)}>Save and use</Button>
    {:else if setup.check}
      {#if !setup.existing}<Button variant="secondary" disabled={busy} onclick={() => save()}>
          Save only
        </Button>{/if}
      <Button {busy} onclick={() => save(true)}>
        {setup.existing ? 'Check connection' : 'Save and check'}
      </Button>
    {:else}
      <Button {busy} onclick={() => save()}>Save to Keychain</Button>
    {/if}
  </div>
</div>
