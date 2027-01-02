<script lang="ts">
  import { tick } from 'svelte';
  import Icon from '../ui/Icon.svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import type { InspectorPane } from './preview-tabs.svelte.ts';
  import { serviceView } from './app-preview.ts';
  import { resources } from './pulls.svelte.ts';
  import { serviceLabel } from './resources.ts';
  import AppPreview from './AppPreview.svelte';
  import LocalPreview from './LocalPreview.svelte';
  let {
    chat,
    owners,
    local,
    previews
  }: { previews: InspectorPane; chat: string; owners?: Map<string, string>; local: boolean } =
    $props();
  const tabs = $derived(previews.tabs.filter((t) => !t.log));
  const current = $derived(previews.current);
  const services = $derived(
    local ? resources.servers.filter((s) => s.chat === chat || owners?.has(s.chat)) : []
  );
  let input: HTMLInputElement;
  let strip: HTMLElement;
  let dropping = $state(false);
  const button =
    'pressable grid size-8 place-items-center shrink-0 rounded-8 text-content-secondary hover:text-content-primary hover:bg-surface-card-hover';
  const selected = () => strip?.querySelector<HTMLButtonElement>('[aria-current="page"]');
  $effect(() => {
    if (current) selected()?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  async function close(id: string) {
    previews.close(id);
    await tick();
    (selected() ?? strip?.querySelector('button'))?.focus({ preventScroll: true });
  }
  async function move(event: KeyboardEvent, id: string) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key === 'Delete' && id) {
      event.preventDefault();
      await close(id);
      return;
    }
    const ids = ['', ...tabs.map((t) => t.id)];
    const i = ids.indexOf(id);
    const step = getComputedStyle(strip).direction === 'rtl' ? -1 : 1;
    let next: number;
    switch (event.key) {
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = ids.length - 1;
        break;
      case 'ArrowRight':
        next = i + step;
        break;
      case 'ArrowLeft':
        next = i - step;
        break;
      default:
        return;
    }
    event.preventDefault();
    previews.preview = ids[(next + ids.length) % ids.length];
    await tick();
    selected()?.focus({ preventScroll: true });
  }
  function openFiles(files: FileList | null) {
    if (!files) return;
    let first = '',
      invalid = false;
    for (const file of Array.from(files)) {
      const web = /\.html?$/i.test(file.name);
      const image = !web && file.type.startsWith('image/');
      const video = !web && file.type.startsWith('video/');
      if (!web && !image && !video) {
        invalid = true;
        continue;
      }
      const id = 'file:' + crypto.randomUUID();
      previews.show({ id, name: file.name, web, image, video, file, playback: { time: 0 } });
      first ||= id;
    }
    if (first) previews.preview = first;
    if (invalid) toast('Choose an image, video or HTML file.');
    input.value = '';
  }
  function over(e: DragEvent) {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dropping = true;
    e.dataTransfer.dropEffect = 'copy';
  }
</script>

<section
  class="absolute inset-0 flex min-w-0 flex-col bg-surface-page"
  aria-label="Preview"
  data-preview-panel
  ondragenter={over}
  ondragover={over}
  ondragleave={(e) => {
    if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
      dropping = false;
  }}
  ondrop={(e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dropping = false;
    openFiles(e.dataTransfer.files);
  }}
>
  <div
    class="flex min-w-0 shrink-0 items-center gap-1 border-b border-border-subtle p-1 text-caption"
  >
    <nav
      aria-label="Preview files"
      bind:this={strip}
      class="flex min-w-0 flex-1 gap-1 overflow-x-auto"
    >
      <button
        class={button}
        aria-current={!current ? 'page' : undefined}
        title="All previews"
        aria-label="All previews"
        onclick={() => (previews.preview = '')}
        onkeydown={(e) => move(e, '')}
      >
        <Icon name="list" size={16} />
      </button>
      {#each tabs as tab (tab.id)}
        <div
          class="flex items-center shrink-0 rounded-8 {tab.id === previews.preview
            ? 'bg-accent-surface text-accent-label'
            : 'text-content-secondary hover:bg-surface-card-hover'}"
        >
          <button
            class="pressable flex h-8 max-w-44 items-center gap-1.5 ps-2 font-medium"
            aria-current={tab.id === previews.preview ? 'page' : undefined}
            title={tab.name}
            onkeydown={(e) => move(e, tab.id)}
            onclick={() => (previews.preview = tab.id)}
          >
            <Icon
              name={tab.web ? 'globe' : tab.image ? 'image' : tab.video ? 'film' : 'file'}
              size={16}
              class="shrink-0"
            />
            <span class="truncate">{tab.name}</span>
          </button>
          <button
            class={button}
            aria-label={'Close ' + tab.name}
            title={'Close ' + tab.name}
            onclick={() => close(tab.id)}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      {/each}
    </nav>
    <input
      bind:this={input}
      hidden
      type="file"
      accept="image/*,video/*,.html,.htm"
      multiple
      onchange={(e) => openFiles(e.currentTarget.files)}
    />
    <button
      type="button"
      class={button}
      title="Open local images, videos or HTML"
      aria-label="Open local files"
      onclick={() => input.click()}
    >
      <Icon name="plus" size={18} />
    </button>
  </div>
  <div class="relative flex flex-col min-h-0 min-w-0 flex-1 overflow-hidden @container">
    {#if current && !current.log}
      {#key current}
        {#if current.app}
          <AppPreview app={current.app} />
        {:else if current.file}
          <LocalPreview {...current} />
        {:else}
          {@render current.body(true)}
        {/if}
      {/key}
    {:else}
      <div class="p-3 overflow-y-auto text-small text-content-secondary">
        {#each services as s}
          {const name = $derived(
            [owners?.get(s.chat), serviceLabel(s) || 'Local preview'].filter(Boolean).join(' · ')
          )}
          <button
            class="pressable flex items-center gap-2 w-full min-h-9 px-2 rounded-8 hover:bg-surface-card-hover disabled:opacity-60"
            disabled={!s.ready}
            onclick={() => previews.openView(serviceView(chat, s))}
          >
            <Icon name="globe" size={16} /><span class="truncate" title={name}>{name}</span><span>
              :{s.port}
            </span><span class="ms-auto">{s.ready ? 'Open' : 'Starting…'}</span>
          </button>
        {/each}
        <button
          class="pressable mt-2 flex w-full flex-col items-center gap-2 rounded-10 border border-dashed border-border-control px-3 py-6 hover:bg-surface-card-hover"
          onclick={() => input.click()}
        >
          <Icon name="image" size={22} />
          <span class="text-content-primary font-medium">Open a local preview</span>
          <span>Drop images, videos or HTML here, or choose files.</span>
        </button>
      </div>
    {/if}
  </div>
  {#if dropping}
    <div
      class="pointer-events-none absolute inset-0 z-20 grid place-items-center border-2 border-accent-line bg-accent-surface"
    >
      <span
        class="rounded-10 bg-surface-card px-3 py-2 text-small font-medium text-accent-label shadow-2"
      >
        Open in Preview
      </span>
    </div>
  {/if}
</section>
