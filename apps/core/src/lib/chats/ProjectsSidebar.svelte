<script lang="ts">
  import { page } from '$app/state';
  import { palette } from '#lib/shell/palette.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import ProjectIcon from './ProjectIcon.svelte';
  import { library, projectHref } from './projects.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  const link =
    'flex h-9 shrink-0 items-center gap-2 rounded-8 px-2 hover:bg-surface-card-hover aria-[current=page]:bg-accent-surface aria-[current=page]:text-accent-label aria-[current=page]:font-semibold';
</script>

<nav
  aria-label="Projects"
  class="mt-12 flex min-h-0 min-w-0 flex-1 flex-col gap-1 ps-2.5 text-small text-content-secondary"
>
  <div class="flex items-center justify-between ps-2 pb-1">
    <strong class="text-body text-content-primary">Projects</strong><a
      class={link}
      href="/projects?new"
      aria-label="New project"
    >
      <Icon name="plus" />
    </a>
  </div>
  <button
    class="mb-2 flex h-9 shrink-0 items-center gap-2 rounded-10 border border-border-subtle bg-surface-card px-2 text-start hover:border-border-control"
    onclick={() => (palette.open = true)}
  >
    <Icon name="search" /><span class="flex-1 truncate">Ask or jump to…</span><kbd>
      {platform.os === 'darwin' ? '⌘K' : 'Ctrl K'}
    </kbd>
  </button>
  <a
    href="/projects"
    aria-current={!page.url.searchParams.has('id') ? 'page' : undefined}
    class={link}
  >
    <Icon name="box" />All projects
  </a>
  <div class="min-h-0 flex-1 overflow-y-auto">
    {#each [true, false] as pinned}
      {@const list = library.projects
        .filter((p) => p.pinned === pinned)
        .slice(0, pinned ? undefined : 10)}
      {#if list.length}
        <h3 class="mb-1 mt-5 px-2 font-semibold text-content-muted">
          {pinned ? 'Pinned' : 'Recent'}
        </h3>
        {#each list as p (p.id)}
          <a
            href={projectHref(p.id)}
            title={p.path}
            aria-current={page.url.searchParams.get('id') === p.id ? 'page' : undefined}
            class={link}
          >
            <ProjectIcon name={p.name} icon={p.icon || p.repoIcon} size={21} /><span
              class="truncate"
            >
              {p.name}
            </span>
          </a>
        {/each}
      {/if}
    {/each}
  </div>
  <a class={link} href="/projects?discover"><Icon name="folder" />Find on computer</a>
</nav>
