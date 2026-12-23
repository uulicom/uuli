<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { hidePlayer } from './hidden-clips.ts';
  import { openClips } from './video-frames.ts';
  import { onMount, onDestroy, tick } from 'svelte';
  import { videoBytes, type VideoUpdate, type VideoSpace } from './hosted-video.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  import UsageRing from './UsageRing.svelte';

  let {
    chat,
    line,
    slot,
    source,
    privateMode,
    fresh
  }: {
    chat: string;
    line: string;
    slot: number;
    source: string;
    privateMode: boolean;
    fresh: boolean;
  } = $props();
  const endpoint = $derived(
    '/api/chats/' + encodeURIComponent(chat) + '/video/' + encodeURIComponent(line) + '/' + slot
  );
  let url = $state('');
  let hidden = $state(false);
  let cancelHold: (() => void) | undefined;
  const clips = $derived([...openClips.values()].filter((clip) => clip.chat === chat));
  const number = $derived(clips.findIndex((clip) => clip.url === url) + 1);
  let format = $state('');
  let loading = $state(false);
  let failed = $state(false);
  let enabled = $state(false);
  let saving = $state(false);
  let settingFailed = $state(false);
  let received = $state(0);
  let total = $state<number | null>(null);
  let warning = $state<VideoSpace>();
  let player = $state<HTMLVideoElement>();
  const percent = $derived(total ? Math.min(99, Math.floor((100 * received) / total)) : undefined);
  let active: AbortController | undefined;
  let interacted = false;
  const changed = 'uuli-video-preference';

  function post(action: string, signal?: AbortSignal) {
    return fetch(endpoint, {
      method: 'POST',
      headers: { 'x-uuli-play': action, 'x-uuli-video-host': source },
      signal,
      cache: 'no-store'
    });
  }
  onMount(() => {
    const status = new AbortController();
    function sync(event: Event) {
      const data = (event as CustomEvent).detail;
      if (data.source === source) {
        status.abort();
        enabled = data.enabled;
      }
    }
    window.addEventListener(changed, sync);
    void post('status', status.signal)
      .then(async (response) => {
        if (!response.ok) return;
        const state = await response.json();
        if (status.signal.aborted) return;
        enabled = state.enabled;
        if (fresh && state.eligible && !interacted) void download('auto');
      })
      .catch(() => {
        /* Manual playback is still available. */
      });
    return () => {
      status.abort();
      window.removeEventListener(changed, sync);
    };
  });
  async function toggle() {
    saving = true;
    settingFailed = false;
    try {
      const result = await post(enabled ? 'off' : 'always');
      if (!result.ok) throw Error();
      enabled = (await result.json()).enabled;
      window.dispatchEvent(new CustomEvent(changed, { detail: { source, enabled } }));
    } catch {
      settingFailed = true;
    } finally {
      saving = false;
    }
  }
  function hide() {
    const clip = openClips.get(url);
    if (!clip || privateMode) return clear();
    player?.pause();
    hidden = true;
    cancelHold = hidePlayer(clip, clear);
  }
  async function reopen() {
    cancelHold?.();
    cancelHold = undefined;
    hidden = false;
    await tick();
    await player?.play().catch(() => {});
  }
  $effect(() => {
    if (privateMode && hidden) clear();
  });
  function clear() {
    cancelHold?.();
    cancelHold = undefined;
    hidden = false;
    active?.abort();
    active = undefined;
    player?.pause();
    if (url) openClips.delete(url);
    if (url) void fetch(url, { method: 'DELETE', keepalive: true }).catch(() => {});
    url = '';
    loading = false;
    warning = undefined;
  }
  onDestroy(clear);
  function fail() {
    clear();
    failed = true;
  }
  async function download(action: 'video' | 'auto' | 'override') {
    if (loading || url) return;
    interacted = true;
    failed = false;
    loading = true;
    received = 0;
    total = null;
    warning = undefined;
    const controller = new AbortController();
    active = controller;
    try {
      const result = await post(action, controller.signal);
      if (!result.ok || !result.body) throw Error();
      const reader = result.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) throw Error();
        if (controller.signal.aborted) return;
        pending += decoder.decode(value, { stream: true });
        const rows = pending.split('\n');
        pending = rows.pop() ?? '';
        for (const row of rows) {
          const update: VideoUpdate = JSON.parse(row);
          if (update.kind === 'progress') {
            received = update.received;
            total = update.total;
            continue;
          }
          loading = false;
          if (update.kind === 'failed') throw Error();
          if (update.kind === 'space') {
            warning = update.space;
            return;
          }
          received = update.size;
          format =
            update.type === 'video/quicktime'
              ? 'MOV'
              : update.type === 'video/webm'
                ? 'WebM'
                : 'MP4';
          url = endpoint + '?clip=' + encodeURIComponent(update.ticket);
          openClips.set(url, { chat, source, url });
          await tick();
          if (action !== 'auto' && !controller.signal.aborted)
            await player?.play().catch(() => {
              /* WebKit can require another press. */
            });
          return;
        }
      }
    } catch {
      if (!controller.signal.aborted) fail();
    }
  }
</script>

<section
  aria-label={source + ' video'}
  class="bg-surface-card border-border-subtle flex w-full max-w-[44rem] flex-col overflow-hidden rounded-14 border"
>
  <div class="flex flex-wrap items-center gap-3 px-4 py-3">
    {#if loading}
      <span
        role="progressbar"
        aria-label="Downloading video"
        aria-valuenow={percent}
        class={percent === undefined
          ? 'text-accent-label motion-safe:animate-spin'
          : 'text-accent-label'}
      >
        <UsageRing left={percent ?? 25} size={24} />
      </span>
    {:else}
      <Icon name="film" class="text-accent-label" size={21} />
    {/if}
    <div class="min-w-0 flex-1">
      <p class="text-body font-semibold">
        {url
          ? format + ' video' + (number && clips.length > 1 ? ' #' + number : '')
          : loading
            ? 'Downloading video'
            : 'Video'}{#if loading && percent !== undefined}
          · {percent}%{/if}
      </p>
      <p class="text-caption text-content-muted break-words">
        {#if failed}Couldn’t play this clip from {source}. Try the original link or ask for a fresh
          link.
        {:else if loading}{videoBytes(received)}{total ? ' of ' + videoBytes(total) : ''} from {source}
        {:else if url}{videoBytes(received)} · {source}
          {#if hidden}
            · Available for questions for up to an hour in this chat.{/if}
        {:else if warning}
          {warning.total === null ? 'Unknown size' : videoBytes(warning.total)} from {source} · {videoBytes(
            warning.available
          )} free.
          {#if warning.missing}Free {warning.total === null
              ? 'more space'
              : videoBytes(warning.missing) + ' more'} and try again.
          {:else}This download could leave less than 256 MB free on your {platform.words
              .computer}.{/if}
        {:else}Play loads a temporary copy from {source}.{/if}
      </p>
    </div>
    {#if url && !privateMode}
      <Button variant="quiet" size="sm" onclick={clear}>Remove copy</Button>
      {#if hidden}
        <Button variant="secondary" size="sm" onclick={reopen}>
          <Icon name="play" size={16} />Play local copy
        </Button>
      {:else}
        <Button variant="quiet" size="sm" onclick={hide}>Hide player</Button>
      {/if}
    {:else if url || loading}
      <Button variant="quiet" size="sm" onclick={clear}>{loading ? 'Cancel' : 'Close'}</Button>
    {:else if warning && !warning.missing}
      <Button variant="quiet" size="sm" onclick={clear}>Cancel</Button>
      <Button onclick={() => download('override')}>Download anyway</Button>
    {:else}
      <Button onclick={() => download('video')}>
        <Icon name="play" size={16} />{failed || warning ? 'Try again' : 'Play in Uuli'}
      </Button>
    {/if}
  </div>
  {#if url && !hidden}
    <!-- svelte-ignore a11y_media_has_caption (The connected service supplies a video without caption tracks.) -->
    <video
      bind:this={player}
      aria-label={source + ' video'}
      controls
      playsinline
      preload="metadata"
      class="block max-h-[65vh] w-full object-contain"
      src={url}
      onerror={fail}
    ></video>
  {/if}
  {#if enabled || (url && !hidden) || settingFailed}
    <div class="border-border-subtle flex flex-wrap items-center gap-2 border-bs px-4 py-2">
      <p class="text-caption text-content-muted min-w-40 flex-1 break-words">
        {#if settingFailed}Couldn’t save this preference. Try again.
        {:else if enabled}Automatic downloads on for {source}.
        {:else}For new videos from {source} in open chats. Press play to watch.{/if}
      </p>
      <Button variant={enabled ? 'quiet' : 'secondary'} size="sm" busy={saving} onclick={toggle}>
        {enabled ? 'Turn off' : '🚀 Always Download Videos'}
      </Button>
    </div>
  {/if}
</section>
