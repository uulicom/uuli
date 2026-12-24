<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import { get, Refused } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Segmented from '#lib/ui/Segmented.svelte';
  import {
    artStyles,
    imageTypes,
    imageProblem,
    openAvatar,
    cropAvatar,
    generateAvatar
  } from './avatar-image.ts';
  import type { ChatModels, ChatProfile } from './models.ts';
  import ProjectIcon from './ProjectIcon.svelte';
  import WorkflowDialog from './WorkflowDialog.svelte';

  let {
    name,
    icon = '',
    repoIcon = '',
    onsave,
    onclose
  }: {
    name: string;
    icon?: string;
    repoIcon?: string;
    onsave: (icon: string) => void | Promise<void>;
    onclose: () => void;
  } = $props();

  const options = [...artStyles, { id: 'upload', label: 'Upload' }];
  let profiles = $state<ChatProfile[]>([]);
  let profile = $state('');
  let loading = $state(true);
  let style = $state('uuli');
  let description = $state('');
  let pending = $state<AbortController>();
  let busy = $state('');
  let problem = $state('');
  let generated = $state(false);
  let preview = $state(untrack(() => icon));
  let fileName = $state('');
  let zoom = $state(100);
  let width = $state(0);
  let original: ImageBitmap | undefined;
  let picker = $state<HTMLInputElement>();
  let disposed = false;

  onMount(async () => {
    try {
      const result = await get<ChatModels>('/api/chat-models');
      profiles = result.profiles.filter((p) => p.cli === 'codex' && !p.signInId);
      profile = profiles.find((p) => p.id === result.primary)?.id ?? profiles[0]?.id ?? '';
    } catch {
      problem = 'Couldn’t check Codex profiles. You can still upload an image.';
    } finally {
      loading = false;
    }
  });
  onDestroy(() => {
    disposed = true;
    pending?.abort();
    original?.close();
  });

  function reset() {
    problem = '';
    original?.close();
    original = undefined;
    preview = '';
    fileName = '';
    zoom = 100;
    generated = false;
  }

  async function choose(file: Blob, label: string) {
    const image = await openAvatar(file);
    try {
      if (disposed || pending?.signal.aborted) return;
      const png = cropAvatar(image);
      reset();
      preview = png;
      fileName = label;
      generated = !label;
      if (label) original = image;
    } finally {
      if (original !== image) image.close();
    }
  }

  async function upload() {
    if (!picker) return;
    const file = picker.files?.[0];
    picker.value = '';
    if (!file || busy) return;
    busy = 'upload';
    problem = '';
    try {
      await choose(file, file.name);
    } catch {
      problem = imageProblem;
    } finally {
      busy = '';
    }
  }

  async function generate() {
    if (busy || !profile || !description.trim() || style === 'upload') return;
    busy = 'generate';
    problem = '';
    pending = new AbortController();
    try {
      await choose(
        await generateAvatar(profile, description, style, pending.signal, { project: true }),
        ''
      );
    } catch (e) {
      if (!pending.signal.aborted)
        problem =
          e instanceof Refused && e.status === 403
            ? 'Check text sharing for this Codex profile in Settings.'
            : 'Couldn’t generate an icon. Try again or upload an image.';
    } finally {
      pending = undefined;
      busy = '';
    }
  }

  async function save() {
    if (busy || icon === preview) return;
    busy = 'save';
    problem = '';
    try {
      await onsave(preview);
    } catch {
      problem = 'Couldn’t save this icon. Try again.';
    } finally {
      busy = '';
    }
  }
</script>

<WorkflowDialog title="Project icon" close={onclose} locked={busy === 'save'}>
  <div class="@container px-5 py-4">
    <div class="flex items-center justify-between gap-2 mb-4">
      <h3 class="min-w-0 truncate font-medium" title={name}>{name}</h3>
      <Button variant="quiet" disabled={!!busy || !preview} size="sm" onclick={reset}>
        <Icon name="undo" size={14} />Use default
      </Button>
    </div>
    <div
      bind:clientWidth={width}
      class="grid grid-cols-1 gap-4 @[30rem]:grid-cols-[11.5rem_minmax(0,1fr)]"
    >
      <div
        class="flex items-center justify-center gap-3 @[30rem]:flex-col bg-surface-inset rounded-12 p-3"
      >
        <div class="flex @[30rem]:flex-1 items-center justify-center shrink-0">
          <span class="inline-flex shadow-1 rounded-[25%]">
            <ProjectIcon {name} icon={preview || repoIcon} size={width < 480 ? 68 : 120} />
          </span>
        </div>
        <div class="min-w-0 flex-1 @[30rem]:w-full @[30rem]:flex-none">
          <div class="text-caption text-content-secondary mb-1.5">In Projects</div>
          <div class="flex items-center gap-2 rounded-8 bg-accent-surface text-accent-label p-2">
            <ProjectIcon {name} icon={preview || repoIcon} size={22} />
            <span class="truncate text-small font-medium">{name}</span>
          </div>
        </div>
      </div>
      <div class="min-w-0 flex flex-col gap-3">
        <fieldset class="source min-w-0" disabled={!!busy}>
          <Segmented label="Icon source" {options} bind:value={style} />
        </fieldset>
        {#if style === 'upload'}
          <input
            hidden
            type="file"
            accept={imageTypes.join(',')}
            bind:this={picker}
            onchange={upload}
          />
          <Button
            variant="secondary"
            busy={busy === 'upload'}
            disabled={!!busy}
            onclick={() => picker?.click()}
          >
            <Icon name="image" size={16} />{fileName ? 'Choose another image' : 'Choose image'}
          </Button>
          {#if fileName}
            <div class="truncate text-small" title={fileName}>{fileName}</div>
            <label class="grid gap-1 text-small">
              <span class="flex items-center justify-between">
                Zoom <span class="tabular-nums">{zoom}%</span>
              </span>
              <input
                type="range"
                min="100"
                max="300"
                step="1"
                disabled={!!busy}
                value={zoom}
                class="w-full accent-accent"
                oninput={(e) => {
                  zoom = e.currentTarget.valueAsNumber;
                  if (original) preview = cropAvatar(original, zoom);
                }}
              />
            </label>
          {/if}
          <p class="text-small text-content-secondary">
            PNG, JPEG or WebP up to 20 MB. Only the square crop is saved on this device.
          </p>
        {:else if loading}
          <p role="status" class="text-small text-content-secondary">Checking Codex profiles…</p>
        {:else if !profiles.length}
          <p class="text-small text-content-secondary">
            Connect Codex in Settings to generate icons, or choose Upload to use an image.
          </p>
        {:else}
          <label class="grid gap-1.5 text-small">
            <span class="font-semibold">
              {style === 'uuli' ? 'Describe a clay object' : 'Describe your icon and style'}
            </span>
            <textarea
              class="field px-3 py-2 text-body"
              rows="3"
              maxlength="1200"
              bind:value={description}
              disabled={!!busy}
              placeholder={style === 'uuli'
                ? 'A little pine tree with a golden star and bright baubles.'
                : 'Pines against a red sun in a vintage Nordic travel print.'}></textarea>
          </label>
          <div class="flex flex-wrap gap-2 items-center justify-between">
            {#if busy === 'generate'}
              <Button size="sm" variant="secondary" onclick={() => pending?.abort()}>
                Stop generating
              </Button>
            {:else}
              <Button
                size="sm"
                class="bg-accent-surface text-accent-label border-accent-line"
                variant="secondary"
                disabled={!!busy || !description.trim()}
                onclick={generate}
              >
                <Icon name={generated ? 'refresh' : 'sparkle'} size={14} />{generated
                  ? 'Generate again'
                  : 'Generate'}
              </Button>
            {/if}
            {#if profiles.length > 1}
              <Dropdown
                size="sm"
                label="Icon profile"
                bind:value={profile}
                disabled={!!busy}
                options={profiles.map((p) => ({ value: p.id, label: 'Codex · ' + p.label }))}
              />
            {:else}
              <span class="text-small text-content-secondary truncate">
                Codex · {profiles[0].label}
              </span>
            {/if}
          </div>
          <p role="status" class="text-caption text-content-secondary flex items-center gap-1.5">
            {#if busy === 'generate'}
              <span
                class="size-3.5 rounded-full border-2 border-current border-e-transparent motion-safe:animate-spin"
                aria-hidden="true"
              ></span>
              Codex is drawing your icon…
            {:else}
              <Icon name="info" size={14} />Only your description and style go to Codex.
            {/if}
          </p>
        {/if}
      </div>
    </div>
    {#if problem}<p role="alert" class="text-small text-status-danger-label mt-3">{problem}</p>{/if}
  </div>
  {#snippet footer()}
    <div
      class="flex flex-wrap gap-2 justify-end items-center px-5 py-4 border-t border-border-subtle"
    >
      <span class="text-small text-content-secondary me-auto max-[26rem]:hidden">
        {fileName ? 'Square crop · 256 × 256' : preview ? '' : 'Default icon'}
      </span>
      <Button variant="quiet" disabled={busy === 'save'} onclick={onclose}>Cancel</Button>
      <Button onclick={save} busy={busy === 'save'} disabled={!!busy || preview === icon}>
        Use icon
      </Button>
    </div>
  {/snippet}
</WorkflowDialog>

<style>
  .source :global([role='radiogroup']) {
    inline-size: 100%;
  }

  .source :global(button) {
    flex: 1;
    padding-inline: 0;
    justify-content: center;
  }
</style>
