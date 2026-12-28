<script lang="ts">
  import { page } from '$app/state';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  const crashed = $derived(page.status >= 500);
  const title = $derived(
    crashed ? 'Uuli crashed' : page.status === 404 ? 'Page not found' : 'This page couldn’t open'
  );

  function reload(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.shiftKey ||
      event.altKey
    )
      return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      location.reload();
    }
  }
</script>

<svelte:head><title>{title} · Uuli</title></svelte:head>
<svelte:window onkeydown={reload} />

<main class="grid h-full overflow-auto place-items-center p-5">
  <section
    class="bg-surface-card border-border-subtle shadow-2 w-full max-w-[26rem] rounded-16 border px-6 py-8 text-center"
    aria-labelledby="error-title"
  >
    <img src="/favicon.svg" width="48" height="48" class="mx-auto mb-5" alt="" />
    <h1 id="error-title" class="text-content-primary text-title font-semibold">{title}</h1>
    <p class="text-content-secondary text-reading mt-2 text-balance">
      {crashed
        ? 'Sorry, something went wrong. Go Home to keep working, or reload this page to try again.'
        : 'Go Home to find what you were looking for.'}
    </p>
    <div class="mt-6 flex flex-wrap items-center justify-center gap-2">
      <Button onclick={() => location.replace('/home')}>
        <Icon name="home" size={16} />Go Home
      </Button>
      {#if crashed}
        <Button variant="secondary" onclick={() => location.reload()}>
          <Icon name="refresh" size={16} />Reload
        </Button>
      {/if}
    </div>
    <p class="text-content-muted text-caption mt-5">Error {page.status}</p>
  </section>
</main>
