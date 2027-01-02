<script lang="ts">
  import PageThumbnail from '#lib/chats/PageThumbnail.svelte';
  import { dateWords, dayOf } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import {
    artifactFamilies,
    artifactSession,
    readArtifact,
    type Artifact
  } from '@uuli/remote-protocol';
  import { artifactCall } from '#lib/chats/artifact-client.ts';
  import { placePreview } from '#lib/chats/web-preview.ts';
  import { permits } from '#lib/permits/permits.svelte.ts';
  import Page from '#lib/ui/Page.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Button from '#lib/ui/Button.svelte';
  let items = $state<Artifact[]>([]),
    selected = $state<Artifact>(),
    removing = $state<string>(),
    busy = $state(true),
    problem = $state(''),
    notice = $state(''),
    status = $state('');
  const families = $derived(artifactFamilies(items));
  let target = $state<HTMLElement>();
  // An overlapping button would park the native child, even when collapsed.
  const reserveRequests = $derived(permits.asks.some((ask) => ask.chat && !ask.recovered));
  let stop: (() => void) | undefined;
  let epoch = 0;
  function close() {
    epoch++;
    stop?.();
    stop = undefined;
    selected = undefined;
    busy = false;
    problem = '';
  }
  async function refresh(quiet = false) {
    const token = ++epoch;
    notice = '';
    busy = !quiet;
    problem = '';
    try {
      const rows = (await artifactCall({ type: 'artifacts.list' })).artifacts ?? [];
      if (token !== epoch) return false;
      items = rows;
      return true;
    } catch {
      if (token === epoch) problem = 'Couldn’t load your artifacts.';
      return false;
    } finally {
      if (token === epoch) busy = false;
    }
  }
  onMount(() => {
    const id = location.hash.slice(1);
    void refresh().then((loaded) => {
      if (!loaded || !/^[a-f0-9]{64}$/.test(id) || problem) return;
      // Consume the Home shortcut once. Never open a different version by title.
      replaceState(location.pathname + location.search, page.state);
      const item = items.find((x) => x.id === id);
      if (item) void open(item);
      else notice = 'This saved version is no longer available.';
    });
    const focus = () => {
      if (!selected && !busy && !removing) void refresh(true);
    };
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('focus', focus);
      close();
    };
  });
  async function remove(item: Artifact) {
    busy = true;
    try {
      await artifactCall({ type: 'artifacts.remove', id: item.id, chatId: item.chatId });
      removing = undefined;
      await refresh();
    } catch {
      problem = 'Couldn’t remove this artifact.';
    } finally {
      busy = false;
    }
  }
  async function latest(item: Artifact) {
    if (busy) return;
    if (!(await refresh())) return;
    const current = families.find(
      ([head]) =>
        head.chatId === item.chatId && (head.familyId ?? head.id) === (item.familyId ?? item.id)
    );
    if (current) await open(current[0]);
    else notice = 'This saved page is no longer available.';
  }
  async function open(item: Artifact) {
    close();
    const token = epoch;
    removing = undefined;
    selected = item;
    status = 'Opening…';
    try {
      const session = item.live ? artifactSession(item, artifactCall) : undefined;
      const html = await readArtifact(item, artifactCall);
      const source = session ? await session.prepare(html) : html;
      if (epoch !== token) return;
      let ready = false;
      stop = placePreview(
        source,
        () => target,
        () => true,
        () => false,
        () => {},
        (mode) => {
          if (token !== epoch) return;
          if (mode === 'static') {
            problem = 'This preview needs a supported Uuli desktop app.';
            return;
          }
          if (!ready && mode === 'ready') {
            ready = true;
            status = item.live ? 'Connected' : 'Saved page';
          }
        },
        session
          ? async (exchange) => {
              try {
                await session.tick(exchange);
                if (token === epoch) status = 'Connected';
              } catch {
                if (token === epoch) status = 'Sync paused. Keep this page open to retry.';
              }
            }
          : undefined
      );
    } catch {
      if (token === epoch)
        problem = 'Couldn’t open this version. Check that its chat is still available.';
    }
  }
</script>

{#snippet removal(version: Artifact, compact = false)}
  {#if removing === version.id}
    <p class="text-caption w-full">
      Remove this version and its progress? The original stays in chat.
    </p>
    <Button variant="danger" onclick={() => remove(version)}>Remove version</Button>
    <Button variant="quiet" onclick={() => (removing = undefined)}>Cancel</Button>
  {:else if compact}
    <button
      type="button"
      class="text-content-muted hover:bg-surface-card-hover hover:text-content-primary rounded-8 cursor-pointer p-2"
      aria-label={'Remove ' + version.title + ' saved ' + new Date(version.saved).toLocaleString()}
      onclick={() => (removing = version.id)}
    >
      <Icon name="trash" size={15} />
    </button>
  {:else}
    <Button variant="quiet" onclick={() => (removing = version.id)}>Remove</Button>
  {/if}
{/snippet}

{#if selected}
  <main class="flex h-full min-h-0 flex-col gap-3 p-4">
    <div class="flex items-center gap-3">
      <Button
        variant="quiet"
        onclick={() => {
          close();
          void refresh();
        }}
      >
        ‹ My Artifacts
      </Button>
      <h1 class="text-content-primary min-w-0 flex-1 truncate font-semibold">{selected.title}</h1>
      <span class="text-caption text-content-secondary" role="status">{status}</span>
      <a class="text-accent-label text-small hover:underline" href={'/chats/' + selected.chatId}>
        Open chat
      </a>
    </div>
    {#if !selected.live}
      <p class="text-caption text-content-secondary">
        This version can’t save changes. Ask in the original chat for a version that remembers your
        progress.
      </p>
    {/if}
    {#if problem}<p role="alert">{problem}</p>{/if}
    <div
      class={[
        'bg-surface-card border-border-subtle min-h-64 flex-1 overflow-hidden rounded-16 border',
        { 'mb-10': reserveRequests }
      ]}
      data-height="0"
      bind:this={target}
    ></div>
  </main>
{:else}
  <Page
    title="My Artifacts"
    lede="Pages you saved from chats. Live pages share progress with your paired devices."
    width="wide"
  >
    {#if notice}<p role="status">{notice}</p>{/if}
    {#if problem}<p role="alert">{problem}</p>
      <Button onclick={() => refresh()}>Try again</Button>
    {:else if busy}<p role="status">Loading…</p>
    {:else if !items.length}<div class="bg-surface-card border-border-subtle rounded-16 border p-6">
        <Icon name="layers" size={24} />
        <h2 class="mt-4 font-semibold">Keep a page you’ll use again</h2>
        <p class="text-content-secondary mt-1">
          Ask for a checklist or a planner in chat, then choose Save to My Artifacts.
        </p>
      </div>
    {:else}
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {#each families as versions (versions[0].id)}
          {const item = $derived(versions[0])}
          <section class="bg-surface-card border-border-subtle rounded-16 border p-4">
            <button class="text-start block w-full" onclick={() => latest(item)}>
              <div class="mb-3">
                <PageThumbnail load={() => readArtifact(item, artifactCall)} />
              </div>
              <span
                class="bg-accent-surface text-accent-label inline-flex items-center gap-2 rounded-8 px-2 py-1 text-caption"
              >
                <Icon name="layers" size={16} />{item.live ? 'Live' : 'Saved page'}
              </span>
              <span class="mt-4 block truncate font-semibold">{item.title}</span>
              <span class="text-caption text-content-secondary">
                Saved {dateWords(dayOf(new Date(item.saved)))}
              </span>
            </button>
            <div class="mt-4 flex flex-wrap items-center gap-2">
              {#if versions.length > 1 || removing !== item.id}
                <Button variant="secondary" onclick={() => latest(item)}>Open</Button>
              {/if}
              {#if versions.length === 1}{@render removal(item)}{/if}
            </div>
            {#if versions.length > 1}
              <details
                class="border-border-subtle mt-3 border-t pt-3"
                ontoggle={() => (removing = undefined)}
              >
                <summary class="text-accent-label text-small cursor-pointer font-medium">
                  {versions.length} versions
                </summary>
                {#each versions as version, i (version.id)}
                  <div class="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      class="min-w-0 flex-1 cursor-pointer text-start text-small hover:text-accent-label"
                      onclick={() => open(version)}
                    >
                      <span class="block truncate font-medium">{version.title}</span>
                      <span class="text-caption text-content-secondary">
                        {i === 0 ? 'Latest' : 'Earlier'} · {new Date(version.saved).toLocaleString(
                          undefined,
                          { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
                        )}
                      </span>
                    </button>
                    {@render removal(version, true)}
                  </div>
                {/each}
              </details>
            {/if}
          </section>
        {/each}
      </div>
    {/if}
  </Page>
{/if}
