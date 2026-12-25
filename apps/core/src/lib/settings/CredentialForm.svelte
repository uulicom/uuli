<script lang="ts">
  import { platform } from '../platform.svelte.ts';
  import { privateVariable } from '../chats/development.ts';
  import { untrack } from 'svelte';
  import {
    registryAddress,
    validCliTarget,
    services,
    credentialUse,
    type Credential,
    type CredentialPrompt,
    type CredentialChoice,
    type Service
  } from '../credentials.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  let {
    initial,
    prompt,
    folders,
    save,
    cancel
  }: {
    initial?: Credential;
    prompt?: CredentialPrompt;
    folders: CredentialPrompt['folders'];
    save: (
      service: Service,
      target: string | undefined,
      choice: CredentialChoice
    ) => Promise<boolean>;
    cancel: () => void;
  } = $props();
  let service = $state<Service>(untrack(() => initial?.service ?? prompt?.service ?? 'api'));
  const reconnect = untrack(() => prompt?.reconnect);
  let label = $state(reconnect?.label ?? ''),
    variable = $state(''),
    path = $state(''),
    scheme = $state('Bearer');
  let selected = $state(
    untrack(
      () => initial?.id ?? prompt?.saved[0]?.id ?? (reconnect && service === 'npm' ? 'npm' : 'new')
    )
  );
  let scope = $state(
    untrack(() =>
      (initial?.folder ?? reconnect?.folder) &&
      folders.some((f) => f.id === (initial?.folder ?? reconnect?.folder))
        ? (initial?.folder ?? reconnect?.folder)!
        : reconnect?.chat
          ? 'chat'
          : 'once'
    )
  );
  let children = $state(untrack(() => !!(initial?.children ?? reconnect?.children)));
  let secret: HTMLInputElement | undefined = $state();
  let busy = $state(false),
    problem = $state('');
  let target = $derived(
    initial?.target ??
      prompt?.target ??
      (service === 'api'
        ? scheme + ' ' + path.trim()
        : service === 'cli'
          ? path.trim() + ' ' + variable.trim()
          : service === 'preview'
            ? variable.trim()
            : registryAddress(path))
  );
  const types = $derived(
    (Object.keys(services) as Service[])
      .filter((value) => platform.os === 'darwin' || value === 'api')
      .map((value) => ({
        value,
        label: services[value]
      }))
  );
  const authOptions = ['Bearer', 'Token', 'X-API-Key'].map((value) => ({ value, label: value }));
  const sources = $derived([
    ...(prompt?.saved ?? []).map((r) => ({ value: r.id, label: r.label })),
    { value: 'new', label: 'Paste token' },
    ...(service === 'npm' ? [{ value: 'npm', label: 'Import from ~/.npmrc' }] : [])
  ]);
  const scopes = $derived([
    ...(service === 'preview'
      ? []
      : [{ value: 'once', label: prompt ? 'Once, then ask each time' : 'Ask each time' }]),
    ...(prompt ? [{ value: 'chat', label: 'This chat' }] : []),
    ...folders.map((f) => ({
      value: f.id,
      label: (service === 'preview' ? 'In ' : '🚀 Always in ') + f.name
    }))
  ]);
  function changeType(value: Service) {
    service = value;
    if (value === 'preview') {
      scope = folders[0]?.id ?? '';
      children = false;
    }
    selected = 'new';
    path = '';
    variable = '';
    scheme = 'Bearer';
    problem = '';
    if (secret) secret.value = '';
  }
  const folder = $derived(folders.find((f) => f.id === scope));
  const ancestor = $derived(!!prompt && !!folder && folder.id !== folders[0]?.id);
  async function submit() {
    if (busy) return;
    problem = '';
    if (service === 'preview' && !folder) {
      problem = 'Choose a chat folder for this variable.';
      return;
    }
    if (service === 'preview' && (!target || !privateVariable(target))) {
      problem =
        'Use a private app variable like SERVICE_TOKEN. Public names and runtime settings are reserved.';
      return;
    }
    if (service === 'npm' && !target) {
      problem = 'Enter the HTTPS registry address, including its path if it has one.';
      return;
    }
    if (service === 'cli' && !validCliTarget(target)) {
      problem =
        'Use an absolute path without spaces and a credential variable such as SERVICE_API_KEY.';
      return;
    }
    if (
      service === 'api' &&
      target &&
      !/^\S+ https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[\w.\/~\-]*$/.test(target)
    ) {
      problem =
        'Use a full HTTPS address with a path, without credentials, query parameters or fragments.';
      return;
    }
    const choice: CredentialChoice = {
      source: selected === 'new' ? 'new' : selected === 'npm' ? 'npm' : 'saved',
      scope: folder ? 'folder' : scope === 'chat' ? 'chat' : 'once',
      ...(folder ? { folder: folder.id, children: ancestor || children } : {}),
      ...(selected === 'new' || selected === 'npm'
        ? {
            label: label.trim(),
            token: secret?.value.trim()
          }
        : { id: selected })
    };
    if (choice.source !== 'saved') {
      if (!choice.label) {
        problem = 'Name this credential so you can find it later.';
        return;
      }
      if (choice.source === 'new' && !/^[!-~]{6,2048}$/.test(choice.token ?? '')) {
        problem = 'Check the token for spaces or missing characters.';
        return;
      }
    }
    busy = true;
    try {
      if (!(await save(service, target, choice)))
        problem =
          'Check the token source and destination. Each folder can have one default per destination. Use a unique name.';
    } catch {
      problem = 'Could not save. Check the request and try again.';
    } finally {
      if (secret) secret.value = '';
      busy = false;
    }
  }
</script>

<div class="@container grid min-w-0 gap-3 text-small">
  {#snippet nameField()}
    <label class="grid min-w-0 gap-1 font-medium">
      Name
      <input
        class="field h-9 min-w-0 w-full px-3"
        placeholder="My service"
        maxlength="48"
        bind:value={label}
        autocomplete="off"
        disabled={busy}
      />
    </label>
  {/snippet}
  {#if !initial && !prompt}
    <fieldset class="grid min-w-0 gap-3 @md:grid-cols-2">
      <legend class="text-content-secondary text-caption font-semibold mb-2">Use with</legend>
      <div class="grid min-w-0 gap-1 font-medium">
        Type
        <Dropdown
          class="w-full min-h-9"
          label="Type"
          options={types}
          value={service}
          onchange={changeType}
          disabled={busy}
        />
      </div>
      {@render nameField()}
    </fieldset>
    {#if service === 'preview'}
      <label class="grid min-w-0 gap-1">
        Private variable
        <input
          class="field min-w-0 h-9 w-full px-3"
          placeholder="SERVICE_TOKEN"
          bind:value={variable}
          autocomplete="off"
          spellcheck="false"
        />
      </label>
    {:else if service === 'cli'}
      <div class="grid gap-3 min-w-0 @md:grid-cols-[3fr_2fr]">
        <label class="grid min-w-0 gap-1">
          Executable path<input
            class="field min-w-0 h-9 w-full px-3"
            placeholder="/usr/local/bin/tool"
            bind:value={path}
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <label class="grid min-w-0 gap-1">
          Token variable<input
            class="field min-w-0 h-9 w-full px-3"
            placeholder="SERVICE_TOKEN"
            bind:value={variable}
            spellcheck="false"
          />
        </label>
      </div>
    {:else if service === 'api'}
      <div class="grid gap-3 min-w-0 @md:grid-cols-[2fr_1fr]">
        <label class="grid min-w-0 gap-1">
          HTTPS endpoint<input
            class="field min-w-0 h-9 w-full px-3"
            placeholder="https://api.example.com/v1/projects"
            bind:value={path}
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <div class="grid min-w-0 gap-1">
          Authentication
          <Dropdown
            class="w-full min-h-9"
            label="Authentication"
            options={authOptions}
            bind:value={scheme}
            disabled={busy}
          />
        </div>
      </div>
    {:else}
      <label class="grid min-w-0 gap-1">
        Registry URL<input
          class="field min-w-0 h-9 w-full px-3"
          placeholder="https://packages.example.com/"
          bind:value={path}
          autocomplete="off"
          spellcheck="false"
        />
      </label>
    {/if}
  {:else if target}
    <code class="bg-surface-inset rounded-8 px-3 py-2 break-all">{target}</code>
  {/if}
  {#if reconnect}
    <p class="text-content-secondary">
      This credential was temporary. Reconnect it to save it in the credential store.
      {#if reconnect.packageScopes}Only packages in {reconnect.packageScopes.join(' and ')} can use it.{/if}
    </p>
  {/if}
  <p class="text-content-secondary">{credentialUse[service]}</p>
  {#if !initial}
    {#if sources.length > 1}
      <div class="grid min-w-0 gap-1">
        Token source
        <Dropdown
          label="Token source"
          class="w-full min-h-9"
          options={sources}
          bind:value={selected}
          disabled={busy}
        />
      </div>
    {/if}
    {#if selected === 'new' || selected === 'npm'}
      {#if prompt}{@render nameField()}{/if}
      {#if selected === 'new'}
        <label class="grid min-w-0 gap-1">
          Token<input
            type="password"
            class="field min-h-9 min-w-0 w-full px-3 py-2"
            bind:this={secret}
            placeholder="Paste token"
            autocomplete="new-password"
            spellcheck="false"
            maxlength="2048"
          />
        </label>
      {:else}
        <p class="text-content-secondary">
          Copy only the token for this registry. Your original file stays as it is.
        </p>
      {/if}
      <p class="text-content-secondary text-caption flex items-center gap-2">
        <Icon name="lock" size={15} />Uuli saves the token in the system credential store, outside
        chat.
      </p>
    {/if}
  {/if}

  <div class="grid min-w-0 gap-1 font-medium border-t border-border-subtle pt-3">
    Allow access
    <Dropdown
      class="w-full min-h-9"
      label="Allow access"
      options={scopes}
      bind:value={scope}
      disabled={busy}
    />
  </div>
  {#if folder && service !== 'preview'}
    {#if ancestor}<p class="text-caption text-content-secondary">
        Includes all chats and subfolders in {folder.name}.
      </p>
    {:else}<label class="flex items-center gap-2">
        <input
          type="checkbox"
          class="size-4 accent-(--color-accent)"
          bind:checked={children}
        />Include subfolders
      </label>{/if}
  {/if}
  {#if problem}<p role="alert" class="text-status-danger-label">{problem}</p>{/if}
  <div class="flex justify-end items-center gap-2">
    <Button size="sm" variant="quiet" disabled={busy} onclick={cancel}>
      {prompt ? 'Not now' : 'Cancel'}
    </Button>
    <Button size="sm" disabled={busy} onclick={submit}>
      {#if folder}<Icon name="rocket" size={15} />{/if}{busy
        ? 'Saving…'
        : prompt
          ? scope === 'once'
            ? 'Allow once'
            : folder
              ? 'Always allow'
              : 'Allow in chat'
          : initial
            ? 'Save access'
            : 'Save to the credential store'}
    </Button>
  </div>
</div>
