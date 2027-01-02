<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send, READ_FAILED } from '#lib/api.ts';
  import type { ModelStatus } from '#lib/server/ai/dictation-models.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  const path = '/api/listen/models';
  let status = $state<ModelStatus>();
  let pending = $state(false);
  let error = $state('');
  let expanded = $state(false);
  let remove = $state('');
  let timer: ReturnType<typeof setTimeout>;
  let closed = false;
  let revision = 0;
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  const options = $derived(
    (status?.languages ?? [])
      .map((value) => ({
        value,
        label: value === 'unklang' ? 'Automatic' : (names.of(value) ?? value)
      }))
      .sort((a, b) => a.label.localeCompare(b.label))
  );
  const installed = $derived(status?.models.filter((m) => m.installed) ?? []);
  const available = $derived(status?.models.filter((m) => !m.installed && !m.bundled) ?? []);
  const size = (bytes: number) =>
    bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : Math.ceil(bytes / 1e6) + ' MB';

  async function refresh(action?: string, id?: string, language?: string) {
    const current = ++revision;
    clearTimeout(timer);
    error = '';
    pending = !!action;
    remove = '';
    try {
      const result = action
        ? await send<ModelStatus | { error: string }>(path, 'POST', { action, id, language })
        : await get<ModelStatus>(path);
      if (current !== revision) return;
      if ('error' in result) error = result.error;
      else {
        status = result;
        if ((status.progress && (action || !timer)) || status.issue) expanded = true;
      }
    } catch {
      if (current === revision)
        error = action ? 'Couldn’t update dictation models. Try again.' : READ_FAILED;
    } finally {
      if (current === revision) {
        pending = false;
        if (!closed && status?.progress && !error) timer = setTimeout(() => refresh(), 700);
      }
    }
  }

  onMount(() => {
    void refresh('prepare');
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  });
</script>

<div class="card divide-border-subtle divide-y">
  {#if error || status?.issue}
    <div
      class="text-status-danger-label text-small flex items-center justify-between gap-2 px-4 py-3"
      role="alert"
    >
      {error || status?.issue}
      {#if error}<Button size="sm" variant="quiet" onclick={() => refresh()}>Refresh</Button>{/if}
    </div>
  {/if}
  {#if status}
    {const busy = $derived(pending || !!status.progress)}
    {#each installed as model (model.id)}
      {const active = $derived(model.id === status.selected)}
      <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div class="grid gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-body font-medium">{model.name}</span>
            {#if active}
              <span
                class="text-accent-label bg-accent-surface rounded-6 text-small inline-flex items-center gap-1 px-1.5"
              >
                <Icon name="check" size={13} />In use
              </span>
            {/if}
          </div>
          <div class="text-small text-content-muted">
            {model.detail} · {model.onDemand
              ? 'Downloads on first use'
              : model.bundled
                ? 'Included'
                : size(model.bytes)}
          </div>
        </div>
        {#if active && options.length}
          <Dropdown
            label="Dictation language"
            {options}
            value={status.language}
            disabled={busy}
            onchange={(code) => refresh('select', model.id, code)}
          />
        {:else if !active}
          <div class="flex items-center gap-1">
            {#if remove === model.id}
              <Button size="sm" variant="quiet" onclick={() => (remove = '')}>Cancel</Button>
              <Button size="sm" variant="danger" onclick={() => refresh('remove', model.id)}>
                Remove {size(model.bytes)}?
              </Button>
            {:else}
              {#if !model.bundled}
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busy}
                  aria-label={'Remove ' + model.name}
                  onclick={() => (remove = model.id)}
                >
                  Remove
                </Button>
              {/if}
              <Button
                variant="secondary"
                size="sm"
                aria-label={'Use ' + model.name}
                disabled={pending || (!!status.progress && status.progress.id !== 'parakeet-v2')}
                onclick={() => refresh('select', model.id)}
              >
                Use
              </Button>
            {/if}
          </div>
        {/if}
      </div>
    {/each}
    {#if available.length}
      <button
        type="button"
        class="hover:bg-surface-card-hover text-body flex w-full items-center justify-between gap-2 px-4 py-3 text-start font-medium"
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
      >
        <span>
          Download more models <span class="text-content-muted ms-1">{available.length}</span>
        </span>
        <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={16} />
      </button>
      {#if expanded}
        <p class="text-small text-content-muted px-4 py-3">
          {status.canDownload
            ? 'Uuli tries Hugging Face first, then models.uuli.com if the download is unavailable. Each host you reach sees your IP address and the file request. Choose Use to switch models.'
            : 'Downloads are unavailable in this profile.'}
        </p>
        {#each available as model (model.id)}
          <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div>
              <div class="text-body font-medium">{model.name}</div>
              <div class="text-small text-content-muted">{model.detail} · {size(model.bytes)}</div>
            </div>
            {#if status.progress?.id === model.id}
              {const percent = $derived(Math.floor((status.progress.bytes / model.bytes) * 100))}
              <div class="text-small text-content-muted flex items-center gap-2">
                {percent}%
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={pending}
                  onclick={() => refresh('cancel', model.id)}
                >
                  Cancel
                </Button>
              </div>
              <div
                class="bg-surface-inset h-1 w-full rounded-full"
                role="progressbar"
                aria-label={model.name}
                aria-valuenow={percent}
              >
                <div
                  class="bg-action-primary h-full rounded-full"
                  style:inline-size={percent + '%'}
                ></div>
              </div>
            {:else if model.removable}
              <Button
                variant="danger"
                size="sm"
                disabled={busy}
                onclick={() => refresh('remove', model.id)}
              >
                Remove incomplete copy
              </Button>
            {:else}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy || !status.canDownload}
                aria-label={'Download ' + model.name}
                onclick={() => refresh('download', model.id)}
              >
                Download
              </Button>
            {/if}
          </div>
        {/each}
      {/if}
    {/if}
  {:else if !error}
    <p class="text-small text-content-muted p-4">Checking installed models…</p>
  {/if}
</div>
