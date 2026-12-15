<script lang="ts">
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import type { Snippet } from 'svelte';
  import { fade } from 'svelte/transition';
  import { filledOnHome, onHome, openOnHome, pickOnHome } from '#lib/keepers/home-page.svelte.ts';
  import { itemSaves, saveItem } from '#lib/keepers/nudge.ts';
  import { LOOK } from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';

  /**
   * Tell Uuli what changed, in plain words: "rescheduled to 11/22, I'll do it by then". Uuli
   * updates the item and says back, in one line, what it changed. `children` are the card's other
   * actions, which share the row with the Change button while it is shut: after it by default, or
   * before it with `last` (Change then sits at the row's end).
   */
  let {
    id,
    onchange,
    last = false,
    children
  }: { id: string; onchange?: () => void; last?: boolean; children?: Snippet } = $props();

  /** Whether the box is open. On Home it is the page's one open picker; elsewhere its own. */
  let own = $state(false);
  const open = $derived(onHome() ? openOnHome(id) === 'change' : own);
  const setOpen = (on: boolean) => {
    if (!pickOnHome(id, on ? 'change' : null)) own = on;
  };
  const filled = $derived(filledOnHome('picker') ?? true);
  const draft = $derived(unfinished('change:' + id));
  let busy = $state(false);

  /** Uuli's line goes in the toast, with Undo when it changed something, as Done's does. */
  async function send() {
    const field = draft;
    const t = field.text.trim();
    if (!t) return;
    const view = { reload: () => onchange?.(), toast, busy: (on: boolean) => (busy = on) };
    // A refusal keeps the box open with what they typed.
    if (!(await saveItem(itemSaves.say(id, t), view))) return;
    if (field.text.trim() === t) field.clear();
    setOpen(false);
  }
</script>

<div class="flex w-full flex-col gap-1.5">
  {#if open}
    <form
      class="flex gap-2"
      in:fade={{ duration: ms(140) }}
      onsubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <!-- svelte-ignore a11y_autofocus -- the box opens because the user asked to type into it -->
      <input
        bind:value={draft.text}
        autofocus
        disabled={busy}
        placeholder="What changed? “Moved to Friday, I'll do it by then”"
        aria-label="Tell Uuli what changed"
        onkeydown={(e) => e.key === 'Escape' && setOpen(false)}
        class="field text-body h-8.5 min-w-0 flex-1 px-3"
      />
      <button
        type="submit"
        disabled={busy || !draft.text.trim()}
        class="pressable text-small flex h-8.5 items-center gap-1.5 rounded-10 px-3.5 disabled:opacity-45 {LOOK[
          filled ? 'primary' : 'secondary'
        ]}"
        aria-busy={busy}
      >
        {#if busy}
          <span class="flex gap-0.5" aria-hidden="true">
            {#each [0, 1, 2] as d (d)}
              <span
                class="think-dot size-1 rounded-full bg-current"
                style:animation-delay="{d * 160}ms"
              ></span>
            {/each}
          </span>
          Updating
        {:else}
          Update
        {/if}
      </button>
      <button
        type="button"
        class="text-content-muted hover:text-content-primary text-small px-1"
        onclick={() => setOpen(false)}
      >
        Cancel
      </button>
    </form>
  {:else}
    <div class="text-small flex flex-wrap items-center gap-x-1 gap-y-1.5 {last ? '' : '-ms-2'}">
      {#if last}{@render children?.()}{/if}
      <button
        type="button"
        class="text-content-secondary hover:text-content-primary hover:bg-surface-card-hover pressable flex h-7 items-center gap-1.5 rounded-8 px-2 font-medium {last
          ? 'ms-auto'
          : ''}"
        title="Say what changed in plain words, and Uuli updates this"
        onclick={() => setOpen(true)}
      >
        <Icon name="pencil" size={14} /> Change…
      </button>
      {#if !last}{@render children?.()}{/if}
    </div>
  {/if}
</div>
