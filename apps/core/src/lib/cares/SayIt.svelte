<script lang="ts">
  import { fade } from 'svelte/transition';
  import Button from '#lib/ui/Button.svelte';
  import { ms } from '#lib/ui/motion.ts';

  /**
   * Where the person says a care in their own words: "Not quite…" on a care, and the box that
   * adds one. `onsave` gives back a line to show when the words were not kept, or null when
   * they were. `oncancel` is left out for a box that is always open.
   */
  let {
    value = '',
    label,
    placeholder,
    action = 'Save',
    primary = false,
    focus = false,
    onsave,
    oncancel
  }: {
    value?: string;
    label: string;
    placeholder: string;
    action?: string;
    /** The one filled button in view, when nothing else on the screen is. */
    primary?: boolean;
    focus?: boolean;
    onsave: (text: string) => Promise<string | null>;
    oncancel?: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally -- the box starts from the words given and is then the person's
  let text = $state(value);
  let busy = $state(false);
  let said = $state('');

  async function save() {
    const t = text.trim();
    if (!t || busy) return;
    busy = true;
    said = '';
    const line = await onsave(t);
    busy = false;
    if (line) said = line;
    else if (!oncancel) text = '';
  }
</script>

<div class="flex w-full flex-col gap-1.5" in:fade={{ duration: ms(140) }}>
  <form
    class="flex flex-wrap items-center gap-2"
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
  >
    <!-- svelte-ignore a11y_autofocus -- the box opens because the person asked to type into it -->
    <input
      bind:value={text}
      autofocus={focus}
      disabled={busy}
      maxlength="280"
      {placeholder}
      aria-label={label}
      onkeydown={(e) => e.key === 'Escape' && oncancel?.()}
      class="field text-body h-8.5 min-w-48 flex-1 px-3"
    />
    <Button
      type="submit"
      variant={primary ? 'primary' : 'secondary'}
      {busy}
      disabled={!text.trim()}
    >
      {action}
    </Button>
    {#if oncancel}
      <Button variant="quiet" onclick={oncancel}>Cancel</Button>
    {/if}
  </form>
  {#if said}
    <p class="text-content-secondary text-small" role="alert">{said}</p>
  {/if}
</div>
