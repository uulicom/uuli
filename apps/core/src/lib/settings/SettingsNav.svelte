<script lang="ts">
  import { page } from '$app/state';
  import { platform } from '#lib/platform.svelte.ts';
  import Logo from '#lib/brand/Logo.svelte';
  import BuildLabel from '#lib/shell/BuildLabel.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { sections, sectionFor } from './catalog.ts';
  let { open, back }: { open: boolean; back: string } = $props();
  const active = $derived(sectionFor(page.url.hash.slice(1))[0]);
</script>

<aside
  id="sidebar"
  class={[
    `max-sm:bg-surface-window relative z-30 flex h-full w-60 shrink-0 flex-col gap-5 px-3 pt-10 pb-4 max-sm:fixed max-sm:inset-y-0 ${
      open ? 'max-sm:start-0 max-sm:z-50' : 'max-sm:invisible max-sm:end-full'
    }`,
    { windows: platform.os === 'win32', linux: platform.os === 'linux' }
  ]}
>
  <div class="flex items-center gap-3 px-2 text-heading font-bold">
    <Logo width={48} label="" />Settings
  </div>
  <nav class="min-h-0 flex-1 overflow-y-auto" aria-label="Settings">
    {#each sections as [id, label, icon], i}
      {#if i === 1 || i === 3 || i === 6}<h2
          class="text-caption text-content-muted mt-6 mb-1.5 px-3 font-semibold tracking-widest uppercase"
        >
          {i === 1 ? 'Personalize' : i === 3 ? 'Access' : 'Preferences'}
        </h2>{/if}
      <a
        href="/settings#{id}"
        aria-current={active === id ? 'page' : undefined}
        class="text-body flex items-center gap-3 rounded-8 px-3 py-2.5 font-medium {active === id
          ? 'bg-surface-inset text-content-primary'
          : 'text-content-secondary hover:bg-surface-card'}"
      >
        <Icon name={icon} size={17} class={active === id ? 'text-accent-label' : ''} />{label}
      </a>
    {/each}
  </nav>
  <div>
    <a
      href={back}
      class="text-body text-content-secondary hover:bg-surface-card flex items-center gap-2 rounded-8 px-3 py-1.5"
    >
      <Icon name="arrow-right" class="rotate-180" />Back to Uuli
    </a>
    <BuildLabel />
  </div>
</aside>

<style>
  /* Fit all ten links above Back to Uuli, even with the sample banner. */
  @media (max-height: 750px) {
    aside {
      gap: 0.75rem;
      padding-block-end: 0.5rem;
    }
    .windows {
      padding-block-start: 1rem;
    }
    nav h2 {
      margin-block-start: 0.75rem;
    }
    nav a {
      padding-block: 0.4375rem;
    }
  }
  @media (max-height: 760px) {
    aside.linux {
      padding-block: 1rem 0.5rem;
      gap: 0.5rem;
    }
    .linux nav h2 {
      margin-block-start: 1rem;
    }
    .linux nav a {
      padding-block: 0.5rem;
    }
  }
</style>
