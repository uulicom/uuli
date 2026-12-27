<script lang="ts">
  import {
    artifactCall,
    savedPages,
    pageKey,
    previousProgress,
    continueArtifact
  } from './artifact-client.ts';
  import { savedToast, toast } from '#lib/ui/toast.svelte.ts';
  import type { Artifact } from '@uuli/remote-protocol';
  import { get } from '#lib/api.ts';
  import { getContext } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { projectPath, projectSlug } from './projects.ts';
  import { library, refreshProjects } from './projects.svelte.ts';
  import { readAgain } from './store.svelte.ts';
  import { work } from './work.svelte.ts';
  import {
    creationTitle,
    livePage,
    type ProgressSource,
    creationComposer,
    type CreationComposer,
    type Creation
  } from './creations.ts';
  import CreationPreview from './CreationPreview.svelte';

  let {
    chat,
    line,
    index,
    source,
    file,
    item,
    restored
  }: {
    chat: string;
    line?: string;
    index?: number;
    source?: string;
    file: string;
    item?: string;
    restored?: string;
  } = $props();
  const compose = getContext<CreationComposer | undefined>(creationComposer);
  let promoted = $state('');

  const endpoint = $derived('/api/chats/' + encodeURIComponent(chat) + '/creations');
  const title = $derived(
    creationTitle(source ?? '') || (file === 'index.html' ? 'Web page' : 'Drawing')
  );
  let versions = $state<Creation[]>([]);
  let selection = $state('');
  let opened = $state(false);
  let compare = $state(false);
  let busy = $state(false);
  let problem = $state('');
  let status = $state('');
  let name = $state('');
  let confirm = $state<'project' | 'restore'>();
  let switchToAsk = $state(false);
  const current = $derived(versions.find((v) => v.current));
  const selected = $derived(versions.find((v) => v.id === selection));
  const other = $derived(selected === current ? versions.find((v) => v !== selected) : current);
  const restorable = $derived(selected?.current ? (compare ? other : undefined) : selected);
  const options = $derived(
    versions.map((v) => ({
      value: v.id,
      label: 'Version ' + v.version + (v.current ? ' · Current' : '')
    }))
  );
  const linked = $derived(library.chats.find((c) => c.id === chat)?.project);
  const team = $derived(promoted && linked === promoted);
  const marker = $derived(restored && !opened ? restored : undefined);
  const here = (v: Creation) => (item ? v.item === item : v.line === line && v.index === index);
  const changed = 'Reopen the draft and try again.';
  let pageId = $state(''),
    pages = $state.raw<Artifact[]>([]),
    menu = $state<'options' | 'rename' | 'remove' | 'code' | 'progress'>(),
    label = $state(''),
    code = $state('');
  const bookable = $derived(!item && file === 'index.html' && line && index !== undefined);
  const shown = $derived(opened ? selected : undefined);
  const displayed = $derived(shown?.id ?? marker);
  const savedVersion = (id: string) => pages.find((page) => page.chatId === chat && page.id === id);
  const saved = $derived(savedVersion(pageId));
  const pageTitle = $derived(saved?.title ?? shown?.name ?? title);
  type Review = {
    page: { id: string; chatId: string; line: string; index: number };
    sources: ProgressSource[];
    title?: string;
  };
  let review = $state.raw<Review>();
  let previous = $state('');
  const kind = $derived(
    (saved?.live ?? shown?.live ?? livePage(source ?? ''))
      ? 'Live'
      : /<script\b|\son\w+\s*=|<(?:details|input|button)\b/i.test(source ?? '')
        ? 'Interactive'
        : 'Page'
  );
  $effect(() => {
    if (!bookable) return;
    const id = displayed;
    const key = id ? Promise.resolve(id) : pageKey(chat, line!, index!, source ?? '');
    let valid = true;
    pageId = '';
    async function refresh() {
      try {
        const [id, res] = await Promise.all([key, savedPages()]);
        if (valid) {
          pageId = id;
          pages = res.artifacts ?? [];
        }
      } catch {}
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      valid = false;
      window.removeEventListener('focus', refresh);
    };
  });
  function present(el: HTMLDialogElement) {
    el.showModal();
    return { destroy: () => el.close() };
  }
  async function pin(rename?: string, reviewed?: Review, from?: ProgressSource) {
    if (busy || !pageId) return;
    if (saved && !rename && !reviewed) {
      menu = 'remove';
      return;
    }
    busy = true;
    problem = '';
    const id = pageId;
    const chatId = chat;
    try {
      const target =
        shown ??
        (marker
          ? (await get<{ versions: Creation[] }>(endpoint)).versions.find((v) => v.id === marker)
          : undefined);
      if (marker && !target) throw Error();
      const page = { id, chatId, line: target?.line ?? line!, index: target?.index ?? index! };
      if (reviewed && (reviewed.page.id !== id || reviewed.page.chatId !== chatId || saved))
        throw Error();
      if (!reviewed && !saved && (target?.live ?? livePage(source ?? ''))) {
        const { sources } = await previousProgress(page);
        if (id !== pageId || chatId !== chat) throw Error();
        if (sources.length) {
          review = { page, sources, title: rename };
          previous = sources.length === 1 ? sources[0].id : '';
          menu = 'progress';
          return;
        }
      }
      if (from) await continueArtifact(page, from, rename);
      else await artifactCall({ type: 'artifacts.save', ...page, title: rename });
      const nextPages = (await artifactCall({ type: 'artifacts.list' })).artifacts ?? [];
      const added = nextPages.find((x) => x.id === id && x.chatId === chatId);
      if (!added || id !== pageId || chat !== chatId) throw Error();
      pages = nextPages;
      review = undefined;
      menu = undefined;
      if (from) {
        toast('Saved with a copy of your progress.');
        if (opened) await read();
      } else if (rename) toast('Saved as ' + rename);
      else savedToast();
    } catch {
      problem = reviewed
        ? 'The saved page may have changed. Close this and save again to review the latest progress.'
        : 'Couldn’t save this version.';
      review = undefined;
    } finally {
      busy = false;
    }
  }
  async function unpin() {
    if (!saved || busy) return;
    busy = true;
    try {
      const id = saved.id;
      await artifactCall({ type: 'artifacts.remove', chatId: chat, id });
      pages = pages.filter((page) => page.id !== id);
      menu = undefined;
      toast('Removed from My Artifacts');
    } catch {
      problem = 'Couldn’t remove this version.';
    } finally {
      busy = false;
    }
  }
  async function choose(action: 'versions' | 'export' | 'project' | 'code') {
    menu = undefined;
    if (action === 'code') {
      try {
        code =
          shown || marker
            ? (await get<{ source: string }>(endpoint + '?source=' + pageId)).source
            : (source ?? '');
        menu = 'code';
      } catch {
        problem = changed;
      }
      return;
    }
    if (!opened) await toggle();
    if (!selected || action === 'versions') return;
    if (action === 'export') await save('save');
    else {
      name = pageTitle;
      confirm = 'project';
    }
  }
  function reset() {
    problem = '';
    status = '';
    confirm = undefined;
    switchToAsk = false;
  }
  async function read() {
    const q = item
      ? 'item=' + encodeURIComponent(item)
      : 'line=' + encodeURIComponent(line!) + '&index=' + index;
    const result = await get<{ versions: Creation[] }>(endpoint + '?' + q);
    versions = result.versions;
    return versions.find(here);
  }
  async function toggle() {
    reset();
    if (opened) {
      opened = false;
      compare = false;
      return;
    }
    busy = true;
    try {
      const local = await read();
      if (!local) {
        problem = 'No saved versions are available for this file.';
        return;
      }
      selection = versions.find((v) => v.id === restored)?.id ?? local.id;
      opened = true;
    } catch {
      problem = changed;
    } finally {
      busy = false;
    }
  }

  async function save(action: 'save' | 'restore' | 'project') {
    const target = selected;
    if (!target || busy) return;
    problem = '';
    status = '';
    busy = true;
    try {
      const payload = {
        action,
        id: target.id,
        ...(action === 'project'
          ? { name, switchToAsk: switchToAsk || undefined }
          : action === 'restore'
            ? { current: current?.id }
            : {})
      };
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-uuli-save': 'creation',
          accept: 'application/json'
        },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        if (action === 'project' && response.status === 409 && result?.needsAskMode) {
          switchToAsk = true;
          return;
        }
        problem = result?.message || changed;
        return;
      }
      confirm = undefined;
      if (action === 'project') {
        promoted = result.id;
        if (switchToAsk) window.dispatchEvent(new Event('uuli-chat-models'));
        status = 'Project created. Keep building in this chat.';
        await refreshProjects();
        if (work.chat === chat) await work.load(chat);
      } else {
        status =
          action === 'save'
            ? 'Saved ' + result.name + ' in Uuli Drafts.'
            : 'Restored version ' + target.version + '.';
        if (!(await readAgain(chat))) {
          problem = 'Reopen this chat to see your changes.';
          return;
        }
        if (action === 'restore') {
          compare = false;
          await read();
          selection = current?.id ?? '';
        }
      }
    } catch {
      problem = changed;
    } finally {
      busy = false;
    }
  }
</script>

{#snippet preview(v?: Creation)}
  {@const local = !v || here(v)}
  {@const revision = local && !item ? (marker ?? line + '-' + index) : v!.id}
  {@const version = savedVersion(v?.id ?? pageId)}
  {#key revision}
    <CreationPreview
      {endpoint}
      live={version?.live ? version : undefined}
      {file}
      name={v?.name ?? title}
      version={local && !item ? undefined : v}
      source={local && !marker ? source : undefined}
      stored={marker}
      {revision}
    />
  {/key}
{/snippet}

<div
  class="text-body text-content-primary min-w-0 {item
    ? ''
    : 'my-3 rounded-16 border border-border-subtle bg-surface-card p-3'}"
>
  {#if !item}
    <div class="mb-3 flex min-w-0 items-center gap-2">
      <span
        class="text-accent-label bg-accent-surface flex size-9 shrink-0 items-center justify-center rounded-10"
      >
        <Icon name="layers" size={18} />
      </span>
      <div class="min-w-0 flex-1">
        <div class="truncate font-semibold" title={pageTitle}>{pageTitle}</div>
        <div class="text-caption text-content-secondary">
          {#if bookable}
            {#if saved && kind === 'Live'}<span
                class="bg-status-success-label me-1 inline-block size-2 rounded-full"
              ></span>Live · Saved in My Artifacts
            {:else if kind === 'Live'}Save first to remember changes
            {:else if kind === 'Interactive'}Interactive · Changes reset when closed
            {:else}Page{/if}
          {:else}{restored ? 'Restored draft' : 'Draft'} · Saved with this chat{/if}
        </div>
      </div>
      {#if bookable}
        <button
          type="button"
          class="mark pressable hover:bg-accent-surface text-content-secondary inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-10"
          class:pinned={!!saved}
          disabled={!pageId || busy}
          aria-pressed={!!saved}
          aria-label={saved ? 'Remove from My Artifacts' : 'Save to My Artifacts'}
          title={saved ? 'Remove from My Artifacts' : 'Save to My Artifacts'}
          onclick={() => pin()}
        >
          {#if !saved && kind === 'Live'}
            <span
              class="text-accent-label bg-accent-surface text-small inline-flex items-center gap-1 rounded-10 px-3 py-2 font-semibold"
            >
              <Icon name="bookmark" size={16} />Save
            </span>
          {:else}<Icon name="bookmark" size={22} />{/if}
        </button>
        <button
          class="pressable hover:bg-surface-card-hover grid size-9 place-items-center rounded-10"
          aria-label="Page options"
          onclick={() => (menu = 'options')}
        >
          <Icon name="dots" size={21} />
        </button>
      {/if}
    </div>
  {/if}
  {#if menu}
    <dialog
      class="bg-surface-card text-content-primary border-border-control shadow-3 m-auto w-96 max-w-full rounded-16 border p-4"
      use:present
      oncancel={() => (menu = undefined)}
    >
      <div class="mb-3 flex items-center justify-between">
        <strong class="truncate">{pageTitle}</strong><Button
          size="sm"
          variant="quiet"
          disabled={busy}
          onclick={() => (menu = undefined)}
        >
          Close
        </Button>
      </div>
      <div class="grid gap-2">
        {#if menu === 'options'}
          {#if kind === 'Interactive'}
            <p class="text-small text-content-secondary">
              This version can’t remember changes. Ask in this chat for a version that saves your
              progress.
            </p>
          {/if}
          <Button
            variant="quiet"
            onclick={() => {
              label = pageTitle;
              menu = 'rename';
            }}
          >
            Rename
          </Button>
          <Button variant="quiet" disabled={!pageId || busy} onclick={() => pin()}>
            {saved ? 'Remove from My Artifacts' : 'Save to My Artifacts'}
          </Button>
          <Button variant="quiet" onclick={() => choose('versions')}>View versions</Button>
          <Button variant="quiet" onclick={() => choose('code')}>View HTML</Button>
          <Button variant="quiet" onclick={() => choose('export')}>Export to Uuli Drafts</Button>
          {#if !linked && !promoted}<Button variant="quiet" onclick={() => choose('project')}>
              Turn into a project
            </Button>{/if}
        {:else if menu === 'rename'}
          <label>
            Name in My Artifacts<input
              class="field mt-2 w-full px-3 py-2"
              bind:value={label}
              maxlength="80"
            />
          </label>
          <Button disabled={busy || !label.trim()} onclick={() => pin(label.trim())}>
            {saved ? 'Rename' : 'Save with this name'}
          </Button>
        {:else if menu === 'remove'}
          <p>Remove this page and its saved progress? The original stays in chat.</p>
          <Button variant="danger" disabled={busy} onclick={unpin}>Remove</Button>
        {:else if menu === 'progress'}
          {#if review}
            {@const choice = review.sources.find((s) => s.id === previous)}
            <div class="font-semibold">Keep earlier progress?</div>
            <div class="text-small text-content-secondary">
              This version gets a copy of every saved entry. Matching items can pick up where you
              left off. The original stays separate.
            </div>
            <fieldset class="my-1 grid gap-1 max-h-52 overflow-auto">
              <legend class="sr-only">Earlier pages in this chat</legend>
              {#each review.sources as item (item.id)}
                <label
                  class="row flex cursor-pointer items-center gap-2 rounded-10 p-2 has-checked:bg-accent-surface"
                >
                  <input
                    type="radio"
                    class="accent-accent"
                    bind:group={previous}
                    value={item.id}
                    disabled={busy}
                  />
                  <span class="min-w-0">
                    <span class="block wrap-anywhere font-medium">{item.title}</span>
                    <span class="text-caption text-content-secondary">
                      Saved {new Date(item.saved).toLocaleString()}
                    </span>
                  </span>
                </label>
              {/each}
            </fieldset>
            <Button
              disabled={busy || !choice}
              onclick={() => choice && pin(review?.title, review, choice)}
            >
              Keep progress
            </Button>
            <Button variant="quiet" disabled={busy} onclick={() => pin(review?.title, review)}>
              Save separately
            </Button>
          {/if}
        {:else}<pre class="copyable text-small max-h-80 overflow-auto">{code}</pre>{/if}
        {#if problem}<p role="alert">{problem}</p>{/if}
      </div>
    </dialog>
  {/if}
  {#if opened && selected}
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <Dropdown
        label="Version"
        size="sm"
        value={selection}
        {options}
        disabled={busy}
        onchange={(id) => {
          reset();
          selection = id;
        }}
      />
      {#if other}
        <Button
          variant="quiet"
          size="sm"
          aria-pressed={compare}
          disabled={busy}
          onclick={() => {
            reset();
            compare = !compare;
          }}
        >
          {compare ? 'Stop comparing' : 'Compare'}
        </Button>
      {/if}
      <Button variant="quiet" size="sm" class="ms-auto" disabled={busy} onclick={toggle}>
        Done
      </Button>
    </div>
  {/if}
  {#if opened && selected && compare && other}
    <div
      class="grid min-w-0 gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))]"
    >
      {#each [selected, other] as v (v.id)}
        <div class="min-w-0">
          <div class="text-caption text-content-secondary mb-1">
            Version {v.version}{v.current ? ' · Current' : ''}
          </div>
          {@render preview(v)}
        </div>
      {/each}
    </div>
  {:else if !item || (opened && selected && !here(selected))}
    {@render preview(opened ? selected : undefined)}
  {/if}
  {#if opened && selected}
    {#if !confirm}
      <div class="mt-2 flex flex-wrap items-center gap-1.5">
        {#if restorable}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => {
              reset();
              selection = restorable!.id;
              confirm = 'restore';
            }}
          >
            Restore version {restorable.version}
          </Button>
        {/if}
        <Button size="sm" variant="quiet" disabled={busy} onclick={() => save('save')}>
          Save a copy
        </Button>
        {#if team && compose}
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onclick={() => compose(chat, 'team', file)}
          >
            <Icon name="sparkle" size={14} />Build with my team
          </Button>
        {:else if !linked && !promoted}
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            onclick={() => {
              reset();
              name = selected.name.replace(/\.[\da-z]{2,5}$/i, '');
              confirm = 'project';
            }}
          >
            <Icon name="folder-plus" size={15} />Make a project
          </Button>
        {/if}
      </div>
      <div class="text-caption text-content-secondary mt-1">
        Copies go to Uuli Drafts in Documents. Existing files stay as they are.
      </div>
    {:else}
      <div class="bg-surface-page text-small mt-2 grid gap-2 rounded-10 p-3">
        {#if confirm === 'project'}
          <label class="grid gap-1">
            <b class="font-semibold">Project name</b>
            <input
              class="field h-9 min-w-0 px-3"
              bind:value={name}
              maxlength="80"
              disabled={busy}
            />
          </label>
          <span class="copyable wrap-anywhere font-mono">{projectPath(name)}/{file}</span>
          <span class="text-content-secondary">
            Uuli will create a local Git project with version {selected.version} and link it to this chat.
            Your other versions stay here.
          </span>
          {#if switchToAsk}
            <span role="status">
              Switch this chat to Ask me so previous approvals stay out of the new project.
            </span>
          {/if}
        {:else}
          <span class="wrap-anywhere font-semibold">
            Restore version {selected.version} of {selected.name}?
          </span>
          <span class="text-content-secondary">
            {item
              ? 'This updates the file in Uuli Drafts. You can undo it here.'
              : 'It will appear in the latest draft. Both versions stay in this chat.'}
          </span>
        {/if}
        <div class="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" size="sm" disabled={busy} onclick={reset}>Cancel</Button>
          <Button
            variant="secondary"
            size="sm"
            {busy}
            disabled={confirm === 'project' && !projectSlug(name)}
            onclick={() => confirm && save(confirm)}
          >
            {confirm === 'project'
              ? switchToAsk
                ? 'Switch and create'
                : 'Create and link'
              : 'Restore'}
          </Button>
        </div>
      </div>
    {/if}
  {:else}
    <div class="flex flex-wrap items-center justify-between gap-1.5">
      <Button size="sm" variant="quiet" {busy} aria-expanded={opened} onclick={toggle}>
        <Icon name="layers" size={14} />Versions &amp; files
      </Button>
      {#if compose && (!item || team)}
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={() => compose(chat, team ? 'team' : 'version', file)}
        >
          <Icon name="sparkle" size={14} />{team ? 'Build with my team' : 'Try another version'}
        </Button>
      {/if}
    </div>
  {/if}
  {#if problem}<div class="text-small text-status-caution-label mt-1" role="alert">
      {problem}
    </div>{/if}
  {#if status}<div class="text-small text-content-secondary mt-1 wrap-anywhere" role="status">
      {status}
    </div>{/if}
</div>

<style>
  .mark.pinned {
    color: var(--color-accent-label);
  }
  .pinned :global(svg) {
    fill: currentColor;
  }
  @media (prefers-reduced-motion: no-preference) {
    .pinned :global(svg) {
      animation: mark 0.34s ease-out;
    }
  }
  @keyframes mark {
    40% {
      transform: scale(1.25);
    }
    70% {
      transform: scale(0.93);
    }
  }
</style>
