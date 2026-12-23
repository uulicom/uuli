<script lang="ts" module>
  /** The switch's label. A draft's caption names it, so the words must match. */
  import { voiceStudySwitch } from '#lib/capabilities.ts';
  export const STUDY_LABEL = voiceStudySwitch;
</script>

<script lang="ts">
  import WritingGuide from './WritingGuide.svelte';
  import { onMount } from 'svelte';
  import { api } from '#lib/api.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';
  import { studyLine } from './words.ts';

  /**
   * "Let my AI study how I write", a row in What Uuli learns. On, Uuli reads and measures the person's own
   * writing and has their AI write a voice guide in the background; off, it forgets that and keeps
   * their own corrections (`/api/writing`'s `study` action).
   */
  let { guideOpen = false }: { guideOpen?: boolean } = $props();
  let failed = $state(false);
  let saving = $state(false);
  let checked = $state(false);
  const w = $derived(platform.words);
  let loaded = $state(false);

  // A failed read leaves the switch disabled rather than showing a state Uuli did not read.
  onMount(async () => {
    try {
      const r = await fetch('/api/writing');
      if (!r.ok) throw new Error('Could not load writing study');
      checked = ((await r.json()) as { study: boolean }).study;
      loaded = true;
    } catch (e) {
      failed = true;
      console.error('uuli: could not read the writing study switch', e);
    }
  });

  // The switch shows what the server saved; a refused save says so and puts it back.
  async function changed(on: boolean) {
    saving = true;
    const saved = await runSave(() => api.setWritingStudy(on), toast);
    checked = saved ? saved.value : !on;
    saving = false;
  }
</script>

<div class="flex items-center gap-4 px-4 py-3">
  <div class="min-w-0 flex-1">
    <div class="text-body font-medium">{STUDY_LABEL}</div>
    <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
      {studyLine(w)}
      {#if platform.os === 'linux'}Only writing from supported sources is included. Documents and
        sent messages are left out on Linux.{:else}This can include a year of sent messages from
        allowed sources.{/if} Turning study off clears the collection and guide but keeps your corrections.
    </div>
  </div>
  <Toggle bind:checked label={STUDY_LABEL} disabled={!loaded || saving} onchange={changed} />
</div>

{#if failed}<p role="alert" class="text-small text-status-danger-label p-4">
    Couldn’t load writing preferences. Reopen this section to try again.
  </p>{/if}
{#if loaded}<WritingGuide study={checked} {guideOpen} />{/if}
