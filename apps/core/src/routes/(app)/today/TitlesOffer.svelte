<script lang="ts">
  import { onMount } from 'svelte';
  import { slide } from 'svelte/transition';
  import { platform } from '#lib/platform.svelte.ts';
  import {
    answerTitles,
    readTitles,
    titles,
    whereTitlesGo
  } from '#lib/settings/window-titles.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { ms } from '#lib/ui/motion.ts';

  /**
   * The one-time offer to note window titles. On Windows and Linux, where no system step asks first; on the
   * Mac nothing is asked and nothing shows. Either answer is kept, so the card never comes back;
   * the switch stays in Settings.
   */
  onMount(readTitles);
</script>

{#if titles.answered === false}
  <section
    class="card flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
    aria-label="Note window titles"
    transition:slide={{ duration: ms(200) }}
  >
    <div class="min-w-0 flex-1">
      <div class="text-body font-semibold">Note window titles too?</div>
      <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {#if platform.os === 'linux'}Some apps share the title of the file or folder in front.
          Browser titles also need Sites you visit and Searches and pages.{:else}Your day would show
          the page, file or folder you were in, not only the app.{/if}
        {whereTitlesGo(platform.words.computer)}
      </div>
    </div>
    <div class="flex shrink-0 gap-2">
      <Button variant="secondary" size="sm" onclick={() => answerTitles(true)}>Turn on</Button>
      <Button variant="quiet" size="sm" onclick={() => answerTitles(false)}>Not now</Button>
    </div>
  </section>
{/if}
