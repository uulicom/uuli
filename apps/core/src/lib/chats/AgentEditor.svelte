<script lang="ts">
  import RefreshModels from './RefreshModels.svelte';
  import { onMount, onDestroy, untrack } from 'svelte';
  import type { AgentDefinition } from '@uuli/contract';
  import { get, Refused, send } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import {
    artStyles,
    imageTypes,
    imageProblem,
    referencePreview,
    openAvatar,
    cropAvatar,
    generateAvatar
  } from './avatar-image.ts';
  import PortraitGallery from './PortraitGallery.svelte';
  import AgentFace from './AgentFace.svelte';
  import WorkflowDialog from './WorkflowDialog.svelte';
  import { defaultEfforts, modelOf, withPin, type ChatModels, type ChatProfile } from './models.ts';
  import { AI_NAME } from './progress.ts';
  import { defaultPersonality, personalityLimit } from './agent-personality.ts';
  import { roleLabel } from './team.ts';

  let {
    agent,
    copy,
    folder,
    profiles,
    close,
    saved
  }: {
    agent?: AgentDefinition;
    copy: boolean;
    folder: string;
    profiles: ChatProfile[];
    close: () => void;
    saved: (id: string) => void;
  } = $props();

  const uid = $props.id();
  const endpoint = '/api/agents/identity';
  import { defaultRule, directory, serviceName } from '../connections.ts';
  const initial = untrack(() => agent);
  const temporary = initial?.id.startsWith('standin-');
  const editing = initial && !untrack(() => copy);
  const modes = $derived([
    { value: 'plan', label: 'Plan' },
    { value: 'ask', label: 'Ask me' },
    ...(platform.can('live-commands')
      ? [{ value: 'auto', label: 'Auto' }]
      : initial?.target.mode === 'auto'
        ? [{ value: 'auto', label: 'Auto (saved)', disabled: true }]
        : [])
  ]);
  let name = $state(
    initial ? (editing || temporary ? initial.name : initial.name.slice(0, 59) + ' copy') : ''
  );
  let summary = $state(initial ? roleLabel(initial) : '');
  const defaultTone = defaultPersonality(initial?.id);
  const rules = [
    { value: 'follow_folder', label: 'Follow folder' },
    { value: 'read_only', label: 'Read only' },
    { value: 'none', label: 'None' }
  ] as const;
  let connectionRule = $state(initial?.connections?.defaultAccess ?? defaultRule(initial?.role));
  let overrides = $state<Record<string, import('@uuli/contract').ConnectionPolicy>>({
    ...initial?.connections?.byKind
  });
  let service = $state('');
  let personality = $state(initial?.personality ?? defaultTone);
  let instructions = $state(initial?.instructions ?? '');
  let icon = $state(initial?.icon ?? 'initials');
  let local = $state(!!initial?.folderId);
  let profileId = $state(initial?.target.profileId ?? untrack(() => profiles[0]?.id) ?? '');
  let model = $state(initial?.target.model ?? '');
  let effort = $state(initial?.target.effort ?? '');
  let mode = $state<string>(initial?.target.mode ?? 'plan');
  let refreshed = $state.raw<ChatProfile[]>();
  onMount(() => {
    const reload = () =>
      void get<ChatModels>('/api/chat-models')
        .then((data) => (refreshed = data.profiles))
        .catch(() => {});
    window.addEventListener('uuli-chat-models', reload);
    return () => window.removeEventListener('uuli-chat-models', reload);
  });
  const profile = $derived(
    profiles.some((p) => p.id === profileId)
      ? (refreshed ?? profiles).find((p) => p.id === profileId)
      : undefined
  );
  const selectedModel = $derived(profile && modelOf(profile, { model, effort }));
  const valid = $derived(!!profile && effort !== 'persistent');
  const codex = $derived(profiles.filter((p) => p.cli === 'codex'));
  let artist = $state(
    untrack(() => codex.find((p) => p.id === profileId)?.id ?? codex[0]?.id ?? '')
  );
  let description = $state('');
  let style = $state('uuli');
  let picking = $state(!initial);
  let reference = $state('');
  let referencePicker = $state<HTMLInputElement>();
  async function attach(file?: File) {
    if (!file || busy) return;
    busy = 'reference';
    problem = '';
    try {
      reference = await referencePreview(file);
    } catch {
      problem = imageProblem;
    } finally {
      busy = '';
    }
  }
  function paste(event: ClipboardEvent) {
    const image = Array.from(event.clipboardData?.files ?? []).find((file) =>
      file.type.startsWith('image/')
    );
    if (!image) return;
    event.preventDefault();
    void attach(image);
  }
  let generating = $state(false);
  let generated = $state(false);
  let portrait = $state('');
  let busy = $state('');
  let problem = $state('');
  let picker: HTMLInputElement;
  let pending: AbortController | undefined;
  onDestroy(() => pending?.abort());

  async function suggest() {
    if (!profile || busy) return;
    problem = '';
    busy = 'name';
    pending = new AbortController();
    try {
      const answer = await send<{ name: string }>(
        endpoint,
        'POST',
        { action: 'name', profile: profileId, role: summary },
        undefined,
        pending.signal
      );
      name = answer.name;
    } catch (e) {
      problem =
        e instanceof Refused && e.status === 403
          ? 'Check text sharing for this AI in Settings.'
          : 'Couldn’t suggest a name. Try another AI or enter your own.';
    } finally {
      busy = '';
    }
  }

  // Keep the original local. Only the square preview is saved, when the user saves the agent.
  async function preview(file: Blob) {
    const image = await openAvatar(file);
    try {
      portrait = cropAvatar(image);
    } finally {
      image.close();
    }
  }

  async function upload() {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file || busy) return;
    problem = '';
    busy = 'upload';
    try {
      await preview(file);
      generating = generated = false;
    } catch {
      problem = imageProblem;
    } finally {
      busy = '';
    }
  }

  async function generate() {
    if (busy || !artist || (!reference && !description.trim())) return;
    problem = '';
    busy = 'portrait';
    pending = new AbortController();
    try {
      await preview(
        await generateAvatar(artist, description, style, pending.signal, {
          name,
          role: summary,
          reference: reference.split(',')[1]
        })
      );
      generated = true;
    } catch (e) {
      if (!pending.signal.aborted)
        problem =
          e instanceof Refused && e.status === 403
            ? 'Check text sharing for this Codex profile in Settings.'
            : 'Codex didn’t return a portrait. Try another description or upload an image.';
    } finally {
      busy = '';
    }
  }

  async function save() {
    if (busy || !valid) return;
    busy = 'save';
    problem = '';
    try {
      const slug = name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^[^a-z]+/, '')
        .slice(0, 48)
        .replace(/-+$/, '');
      const result = await send<{ id: string }>('/api/agents', 'POST', {
        agentId: editing ? initial.id : undefined,
        name: name.trim(),
        summary: summary.trim(),
        instructions,
        personality: personality.trim(),
        connections: { defaultAccess: connectionRule, byKind: overrides },
        slug: editing ? initial.slug : slug || 'agent-' + crypto.randomUUID(),
        ...(portrait
          ? { portrait: portrait.split(',')[1] }
          : { icon: /^(?:avatar:|portrait:)/.test(icon) ? icon : 'initials' }),
        profileId,
        model,
        effort,
        mode,
        folder: local && folder ? folder : null
      });
      window.dispatchEvent(new Event('uuli:agents-changed'));
      saved(result.id);
    } catch (e) {
      problem =
        e instanceof Refused && e.status === 409
          ? 'Check that the name is unique and the original agent still exists.'
          : 'Couldn’t save this agent. Check the profile and try again.';
    } finally {
      busy = '';
    }
  }
</script>

<WorkflowDialog
  title={editing
    ? 'Edit agent'
    : temporary
      ? 'Keep in My agents'
      : initial
        ? 'Duplicate agent'
        : 'New agent'}
  {close}
  locked={busy === 'save'}
>
  <div class="grid gap-5 px-6 py-5">
    <div class="flex items-center gap-5 max-[520px]:flex-col">
      {#if portrait}
        <img src={portrait} alt="Portrait preview" class="size-28 shrink-0 rounded-full" />
      {:else}
        <AgentFace agent={{ id: initial?.id ?? '', icon, name }} size={112} />
      {/if}
      <div class="min-w-0 grow grid gap-3 max-[520px]:w-full">
        <div class="grid gap-1.5">
          <label for="{uid}-name" class="text-small font-semibold">Name</label>
          <div class="field flex items-center gap-1 pe-1 focus-within:border-accent-line">
            <input
              id="{uid}-name"
              class="h-9 min-w-0 grow rounded-8 px-3"
              placeholder="Agent name"
              maxlength="64"
              bind:value={name}
              disabled={busy === 'name'}
            />
            <Button
              variant="quiet"
              size="sm"
              disabled={!profile || !!busy}
              busy={busy === 'name'}
              aria-label="Suggest a name"
              title={profile
                ? 'Send only the role to ' + AI_NAME[profile.cli]
                : 'Choose an AI profile'}
              onclick={suggest}
              class="text-accent-label"
            >
              <Icon name="sparkle" size={14} />
              <span class="max-[400px]:sr-only">Suggest a name</span>
            </Button>
          </div>
        </div>
        <label class="grid gap-1.5">
          <span class="text-small font-semibold">Role</span>
          <input
            class="field h-9 min-w-0 px-3"
            placeholder="Product Manager"
            maxlength="100"
            bind:value={summary}
          />
        </label>
      </div>
    </div>
    <div class="grid gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          disabled={!!busy}
          aria-expanded={picking}
          class={picking ? 'bg-accent-surface border-accent-line text-accent-label' : ''}
          onclick={() => {
            picking = !picking;
            generating = false;
          }}
        >
          Gallery <Icon name="chevron-down" size={14} />
        </Button>
        <input
          hidden
          type="file"
          accept={imageTypes.join(',')}
          bind:this={picker}
          onchange={upload}
        />
        <Button
          variant="secondary"
          disabled={!!busy}
          busy={busy === 'upload'}
          onclick={() => {
            picking = false;
            picker.click();
          }}
        >
          <Icon name="image" size={16} /> Upload image
        </Button>
        <Button
          variant="secondary"
          aria-expanded={generating}
          disabled={!!busy}
          class={generating ? 'bg-accent-surface border-accent-line text-accent-label' : ''}
          onclick={() => {
            picking = false;
            generating = !generating;
            problem = '';
          }}
        >
          <Icon name="sparkle" size={16} /> Generate with AI <Icon name="chevron-down" size={14} />
        </Button>
        <Button
          variant="quiet"
          size="sm"
          class="ms-auto text-accent-label"
          disabled={!!busy}
          onclick={() => {
            icon = 'initials';
            portrait = problem = '';
            picking = generating = generated = false;
          }}
        >
          Use initials
        </Button>
      </div>
      {#if picking}
        <PortraitGallery
          current={portrait ? '' : icon}
          choose={(value) => {
            icon = value;
            portrait = problem = '';
            generated = false;
          }}
        />
      {/if}
      {#if generating}
        <div class="grid gap-3 rounded-12 border border-border-subtle bg-surface-inset p-4">
          {#if codex.length}
            <div class="flex flex-wrap items-center justify-between gap-2">
              <fieldset disabled={busy === 'portrait'}>
                <Segmented label="Portrait style" bind:value={style} options={artStyles} />
              </fieldset>
              {#if codex.length > 1}
                <Dropdown
                  label="Portrait profile"
                  bind:value={artist}
                  disabled={!!busy}
                  size="sm"
                  options={codex.map((p) => ({ label: 'Codex · ' + p.label, value: p.id }))}
                />
              {:else}
                <span class="text-small text-content-secondary max-w-full truncate">
                  Codex · {codex[0].label}
                </span>
              {/if}
            </div>
            <label class="grid gap-1.5">
              <span class="text-small font-semibold">
                {style === 'uuli'
                  ? 'Describe a clay character'
                  : 'Describe your portrait and style'}
              </span>
              <textarea
                onpaste={paste}
                class="field px-3 py-2"
                rows="2"
                maxlength="1200"
                placeholder={style === 'uuli'
                  ? 'Round purple glasses, curly hair in a bun and a sunny yellow sweater.'
                  : 'A midnight blue fox in a Japanese woodblock print.'}
                disabled={!!busy}
                bind:value={description}></textarea>
            </label>
            <div class="flex items-center gap-2">
              <input
                hidden
                type="file"
                accept={imageTypes.join(',')}
                bind:this={referencePicker}
                onchange={() => {
                  if (!referencePicker) return;
                  void attach(referencePicker.files?.[0]);
                  referencePicker.value = '';
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={!!busy}
                onclick={() => referencePicker?.click()}
              >
                <Icon name="plus" size={15} />{reference ? 'Replace image' : 'Add image'}
              </Button>
              {#if reference}
                <img
                  src={reference}
                  alt="Portrait reference"
                  class="size-12 rounded-8 bg-surface-inset"
                />
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={!!busy}
                  onclick={() => (reference = '')}
                >
                  Remove
                </Button>
              {:else}
                <span class="text-small text-content-secondary">Or paste an image above</span>
              {/if}
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span
                class="text-caption text-content-secondary inline-flex items-center gap-1.5"
                role="status"
              >
                {#if busy === 'portrait'}
                  <span
                    class="size-3.5 rounded-full border-2 border-current border-e-transparent motion-safe:animate-spin"
                    aria-hidden="true"
                  ></span>
                  Codex is drawing your portrait…
                {:else}
                  <Icon name="info" size={14} /> Codex gets the agent’s name, role, description{reference
                    ? ','
                    : ' and'} style{reference ? ' and reference image' : ''}.
                {/if}
              </span>
              {#if busy === 'portrait'}
                <Button variant="secondary" size="sm" onclick={() => pending?.abort()}>
                  Stop generating
                </Button>
              {:else}
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!!busy || (!reference && !description.trim())}
                  onclick={generate}
                >
                  <Icon name={generated ? 'refresh' : 'sparkle'} size={14} />{generated
                    ? 'Generate again'
                    : 'Generate'}
                </Button>
              {/if}
            </div>
          {:else}
            <p class="text-small">
              Connect Codex in Settings to generate portraits, or upload your own image.
            </p>
          {/if}
        </div>
      {/if}
    </div>

    <label class="grid gap-1.5">
      <span class="text-small font-semibold">Responsibilities</span>
      <span class="text-small text-content-secondary wrap-anywhere">
        What {name.trim() || 'this agent'} does
      </span>
      <textarea
        class="field px-3 py-2"
        rows="2"
        maxlength="8000"
        bind:value={instructions}
        placeholder="What should they do, check or ask before acting?"></textarea>
    </label>
    <div class="grid gap-1.5">
      <details class="card space-y-2 p-4 text-body">
        <summary class="cursor-pointer text-small font-semibold">Connection policy</summary>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-small">Default access</span>
          <Dropdown label="Connection policy" bind:value={connectionRule} options={rules} />
        </div>
        <p class="text-small text-content-secondary">
          Folders choose the accounts this agent can use. Service rules replace the default policy
          within those limits.
        </p>
        <details class="space-y-2">
          <summary class="row cursor-pointer p-2 text-small font-semibold">
            Rules by service ({Object.keys(overrides).length})
          </summary>
          {#each Object.keys(overrides) as kind (kind)}
            <div class="row flex flex-wrap items-center gap-2 p-2">
              <span class="me-auto">{serviceName(kind)}</span>
              <Dropdown
                size="sm"
                label={`Policy for ${serviceName(kind)}`}
                bind:value={overrides[kind]}
                options={rules}
              />
              <Button variant="quiet" size="sm" onclick={() => delete overrides[kind]}>
                Remove rule
              </Button>
            </div>
          {/each}
          <div class="flex flex-wrap items-center gap-2">
            <input
              class="field min-w-0 flex-1 px-3 py-2 text-body"
              aria-label="Service kind"
              placeholder="Service kind, like github"
              list="{uid}-kinds"
              bind:value={service}
            />
            <datalist id="{uid}-kinds">
              {#each directory as d}<option value={d.kind}>{serviceName(d.kind)}</option>{/each}
            </datalist>
            <Button
              variant="secondary"
              size="sm"
              disabled={!/^[a-z][a-z0-9-]{0,62}$/.test(service) ||
                Object.hasOwn(overrides, service)}
              onclick={() => {
                overrides[service] = connectionRule;
                service = '';
              }}
            >
              Add rule
            </Button>
          </div>
        </details>
      </details>
      <label for="{uid}-personality" class="text-small font-semibold">
        Personality <span class="ms-1 font-normal text-content-secondary">Optional</span>
      </label>
      <p id="{uid}-tone" class="text-small text-content-secondary wrap-anywhere">
        How {name.trim() || 'this agent'} talks to you
      </p>
      <textarea
        id="{uid}-personality"
        aria-describedby="{uid}-tone"
        class="field px-3 py-2"
        rows="3"
        maxlength={personalityLimit}
        bind:value={personality}
        placeholder="Warm and curious. Ask one question at a time."></textarea>
      {#if defaultTone}
        <button
          type="button"
          class="inline-flex items-center gap-1.5 justify-self-start rounded-8 py-1 text-small text-accent-label hover:underline disabled:no-underline disabled:text-content-secondary"
          disabled={personality === defaultTone}
          onclick={() => (personality = defaultTone)}
        >
          <Icon name="undo" size={14} />Restore default
        </button>
      {/if}
    </div>
    <details class="border-t border-border-subtle pt-4" open={!valid}>
      <summary class="flex cursor-pointer items-center gap-2 text-small font-semibold">
        <Icon name="settings" size={16} /> AI and permissions
        <span class="ms-auto font-normal text-content-secondary">
          {profile
            ? AI_NAME[profile.cli] + ' · ' + modes.find((m) => m.value === mode)?.label
            : 'Choose a profile'}
        </span>
        <Icon name="chevron-right" size={14} />
      </summary>
      <div class="grid gap-3 pt-3">
        <Dropdown
          label="Profile"
          value={profileId}
          onchange={(v) => {
            profileId = v;
            model = effort = '';
          }}
          options={profiles.map((p) => ({ value: p.id, label: AI_NAME[p.cli] + ' · ' + p.label }))}
        />
        <div class="grid grid-cols-2 gap-2">
          {#snippet modelField()}
            <Dropdown
              label="Model"
              value={model}
              onchange={(v) => {
                model = v;
                effort = '';
              }}
              options={[
                { value: '', label: 'Default model' },
                ...withPin(
                  (profile?.models ?? []).map((m) => ({ value: m.id, label: m.label ?? m.id })),
                  model,
                  profile?.discovery === 'offline'
                )
              ]}
            />
          {/snippet}
          {#if profile}
            {#key profile.id}<RefreshModels {profile} disabled={!!busy}>
                {@render modelField()}
              </RefreshModels>{/key}
          {:else}
            {@render modelField()}
          {/if}
          <Dropdown
            label="Effort"
            bind:value={effort}
            options={[
              { value: '', label: 'Default effort' },
              ...withPin(
                (selectedModel ? defaultEfforts(selectedModel) : []).map((e) => ({
                  value: e,
                  label: e
                })),
                effort
              )
            ]}
          />
        </div>
        <div class="flex items-center justify-between gap-2 text-small">
          Preferred mode <Dropdown label="Preferred mode" bind:value={mode} options={modes} />
        </div>
        {#if !valid}
          <p class="text-small text-status-danger-label">
            Choose a connected profile and available model.
          </p>
        {:else if mode === 'auto'}
          <p class="text-small text-content-secondary">
            {platform.can('live-commands')
              ? 'Auto starts at Ask me until you select Auto for a stage.'
              : 'This agent uses Ask me on this computer.'}
          </p>
        {/if}
      </div>
    </details>
    {#if folder && !editing}<label class="flex gap-2 text-small">
        <input type="checkbox" bind:checked={local} /> Only in this folder
      </label>{/if}
    {#if problem}<p class="text-small text-status-danger-label" role="alert">{problem}</p>{/if}
  </div>
  <div
    class="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle bg-surface-card px-6 py-4"
  >
    <p class="text-small text-content-secondary me-auto min-w-0 flex-1 max-[440px]:basis-full">
      {local
        ? 'Only in this folder'
        : editing
          ? 'Applies wherever you use ' + initial.name
          : 'Available in all folders'}
    </p>
    <Button variant="quiet" disabled={busy === 'save'} onclick={close}>Cancel</Button>
    <Button
      busy={busy === 'save'}
      disabled={!!busy || !valid || !name.trim() || !instructions.trim()}
      onclick={save}
    >
      {editing ? 'Save changes' : 'Create agent'}
    </Button>
  </div>
</WorkflowDialog>

<style>
  details[open] summary :global(svg:last-child) {
    transform: rotate(90deg);
  }
</style>
