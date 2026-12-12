<script lang="ts">
  import { onMount } from 'svelte';
  import { openFullDisk } from '#lib/keepers/full-disk.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { readsAsked } from './read-my-mac.ts';

  /**
   * One question: may Uuli read messages and the calendar? Nothing is on until the person says yes
   * (hard rule 2). A yes asks for Full Disk Access right then, because that is when it is needed;
   * the person can go on without it.
   */
  let { onanswer }: { onanswer: (yes: boolean) => void } = $props();

  const w = $derived(platform.words);
  const what = $derived(readsAsked((id) => platform.can(id)));
  /** The yes was given and Full Disk Access is still off. */
  let needsDisk = $state(false);
  let checking = $state(false);

  async function granted(): Promise<boolean> {
    if (!platform.can('full-disk-access')) return true;
    try {
      return !!((await (await fetch('/api/fulldisk')).json()) as { granted?: boolean }).granted;
    } catch {
      return false;
    }
  }

  async function yes() {
    checking = true;
    const ok = await granted();
    checking = false;
    if (ok) onanswer(true);
    else needsDisk = true;
  }

  async function lookAgain() {
    if (!needsDisk) return;
    checking = true;
    const ok = await granted();
    checking = false;
    if (!ok) return;
    onanswer(true);
  }

  onMount(() => {
    // Coming back from System Settings: look again, and go on once it is on.
    const again = () => document.visibilityState === 'visible' && void lookAgain();
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  });
</script>

<div class="mx-auto flex w-full max-w-[36rem] flex-col items-center gap-5 pb-10 text-center">
  {#if !needsDisk}
    <h1 class="text-level-2 font-bold tracking-tight">May Uuli read your {what}?</h1>
    <p class="text-content-secondary text-body">
      This is what fills your list. Uuli keeps it on this {w.computer}. Your AI reads new lines from
      it to keep your list, and the passages a question of yours needs.
    </p>
    <div class="flex flex-wrap justify-center gap-3 pt-1">
      <Button size="lg" busy={checking} onclick={yes}>Yes</Button>
      <Button size="lg" variant="secondary" onclick={() => onanswer(false)}>Not now</Button>
    </div>
    <p class="text-content-muted text-small max-w-[30rem]">
      Yes also has Uuli note your day as it happens, and has your AI sort the new lines, so your
      list stays current. You can pause it or turn either off in Settings.
    </p>
  {:else}
    <h1 class="text-level-2 font-bold tracking-tight">One switch in {w.settingsApp}</h1>
    <p class="text-content-secondary text-body">
      To read your {what}, Uuli needs Full Disk Access. In {w.settingsApp}, Privacy & Security, Full
      Disk Access: switch on Uuli. Uuli never flips it for you.
    </p>
    <div class="flex flex-wrap justify-center gap-3 pt-1">
      <Button size="lg" onclick={openFullDisk}>
        Open {w.settingsApp}
      </Button>
      <Button size="lg" variant="secondary" busy={checking} onclick={lookAgain}>
        I switched it on
      </Button>
    </div>
    <Button variant="quiet" onclick={() => onanswer(true)}>Go on without it</Button>
    <p class="text-content-muted text-small max-w-[30rem]">
      Without it Uuli keeps your yes and reads them once the switch is on.
    </p>
  {/if}
</div>
