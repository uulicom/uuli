<script lang="ts">
  import { onMount } from 'svelte';
  import { FULL_DISK_RETURN } from './setup-script.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import { readsAsked } from './read-my-mac.ts';

  /**
   * One question: may Uuli read messages and the calendar? Nothing is on until the person says yes
   * (hard rule 2). A yes asks for Full Disk Access right then, because that is when it is needed;
   * the person can go on without it.
   */
  let {
    onanswer,
    onsettings,
    detail = $bindable()
  }: {
    onanswer: (yes: boolean) => void;
    onsettings: () => void;
    detail: 'disk' | 'skip' | null;
  } = $props();

  const w = $derived(platform.words);
  const what = $derived(readsAsked((id) => platform.can(id)));
  const confirmingSkip = $derived(detail === 'skip');
  const needsDisk = $derived(detail === 'disk');
  let checking = $state(false);
  let active = true;

  async function granted(): Promise<boolean> {
    if (!platform.can('full-disk-access')) return true;
    try {
      return !!((await (await fetch('/api/fulldisk')).json()) as { granted?: boolean }).granted;
    } catch {
      return false;
    }
  }

  async function yes() {
    detail = null;
    checking = true;
    const ok = await granted();
    checking = false;
    if (!active) return;
    if (ok) onanswer(true);
    else detail = 'disk';
  }

  async function lookAgain() {
    if (!needsDisk || checking) return;
    checking = true;
    const ok = await granted();
    checking = false;
    if (!active || !ok || !needsDisk) return;
    onanswer(true);
  }

  onMount(() => {
    // A relaunch can already have focus before this component mounts.
    void lookAgain();
    const again = () => document.visibilityState === 'visible' && void lookAgain();
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  });
</script>

<div class="mx-auto flex w-full max-w-[36rem] flex-col items-center gap-5 text-center">
  {#if !needsDisk}
    <h1 class="text-level-2 font-bold tracking-tight text-balance">May Uuli read your {what}?</h1>
    {#if platform.os === 'win32'}
      <p class="text-content-secondary text-body max-w-[30rem] text-balance">
        Uuli can read recent notification previews from supported chat apps on this computer. These
        previews leave out most of a conversation, including your replies. You can choose ongoing
        updates separately.
      </p>
    {/if}
    <div class="flex flex-wrap justify-center gap-3 pt-1">
      <Button size="lg" busy={checking} onclick={yes}>Yes</Button>
      <Button
        size="lg"
        variant="secondary"
        disabled={checking}
        aria-expanded={confirmingSkip}
        onclick={() => (detail = confirmingSkip ? null : 'skip')}
      >
        Not now
      </Button>
    </div>
    {#if confirmingSkip}
      <div class="rise-in flex max-w-[30rem] flex-col items-center gap-4">
        <p
          id="skip-access-note"
          class="text-content-secondary text-body text-balance"
          role="status"
        >
          {#if platform.os === 'win32'}
            You can still add tasks yourself. Uuli may miss requests in chat alerts.
          {:else}
            Without this access, Uuli won’t be able to help you keep track of what people have asked
            you for or the commitments you’ve made.
          {/if}
        </p>
        <Button
          variant="secondary"
          aria-describedby="skip-access-note"
          onclick={() => onanswer(false)}
        >
          Continue without access
        </Button>
      </div>
    {/if}
  {:else}
    <h1 class="text-level-2 font-bold tracking-tight">One switch in {w.settingsApp}</h1>
    <p class="text-content-secondary text-body">
      To read your {what}, Uuli needs Full Disk Access. In {w.settingsApp}, go to Privacy &
      Security, then Full Disk Access and switch on Uuli.
    </p>
    <p class="text-content-secondary text-body text-balance">
      {FULL_DISK_RETURN}
    </p>
    <div class="flex flex-wrap justify-center gap-3 pt-1">
      <Button size="lg" onclick={onsettings}>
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
