<script lang="ts">
  import type { Snippet } from 'svelte';
  import { READ_FAILED } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * A Settings switch that saves at once and goes back when the core refuses. Each card reads its
   * own value, so the caught-read test sees it.
   */
  let {
    label,
    checked = $bindable(),
    failed,
    save,
    initial = false,
    more,
    children,
    below
  }: {
    label: string;
    /** The saved value, or null until read. */
    checked: boolean | null;
    failed: boolean;
    save: (on: boolean) => Promise<unknown>;
    /** What the switch shows until its value is read. */
    initial?: boolean;
    more?: string;
    children: Snippet;
    /** Shown under the words, given whether the switch is on. */
    below?: Snippet<[boolean]>;
  } = $props();

  async function changed(on: boolean) {
    checked = on;
    if (!(await runSave(() => save(on), toast))) checked = !on;
  }
</script>

<div class="card flex items-center gap-4 px-4 py-3">
  <div class="min-w-0 flex-1">
    <div class="text-body flex items-center gap-1 font-medium">
      {label}
      {#if more}
        <button
          type="button"
          class="pressable text-content-muted hover:text-content-primary grid size-6 place-items-center rounded-6"
          aria-label="More about this: {more}"
          title={more}
        >
          <Icon name="info" size={14} />
        </button>
      {/if}
    </div>
    <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
      {#if failed}
        {READ_FAILED}
      {:else}
        {@render children()}
      {/if}
    </div>
    {@render below?.(checked === true)}
  </div>
  <Toggle
    checked={checked ?? initial}
    disabled={checked === null}
    {label}
    onchange={(on) => void changed(on)}
  />
</div>
