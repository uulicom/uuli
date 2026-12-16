<script lang="ts">
  import { get, send } from '#lib/api.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import SwitchCard from './SwitchCard.svelte';

  // The core decides every banner; this sets only the switch and the daily cap.
  type Choice = { on: boolean; cap: number; caps: number[] };

  let choice = $state<Choice | null>(null);
  let checked = $state<boolean | null>(null);
  let failed = $state(false);

  $effect(() => {
    void get<Choice>('/api/notify/setting')
      .then((j) => {
        choice = j;
        checked = j.on;
      })
      .catch(() => (failed = true));
  });

  const save = (change: Partial<Pick<Choice, 'on' | 'cap'>>) =>
    send<Choice>('/api/notify/setting', 'POST', change);

  /** On a refusal the cap goes back, so it never shows what is not saved. */
  async function saveCap(cap: number, was: Choice) {
    const saved = await runSave(() => save({ cap }), toast);
    choice = saved ? saved.value : was;
  }
</script>

<SwitchCard
  label="Notify me when a promise is due soon"
  initial
  bind:checked
  {failed}
  save={(on) => save({ on })}
>
  A silent notification when something you promised is due within a day. Never in time you keep
  free, and never in someone else's words.
  {#snippet below(on)}
    {#if on && choice}
      <div class="text-content-muted text-small mt-2 flex items-center gap-2">
        At most
        <Dropdown
          label="Maximum notifications per day"
          value={choice.cap}
          options={choice.caps.map((value) => ({ value, label: String(value) }))}
          onchange={(cap) => {
            if (choice) void saveCap(cap, choice);
          }}
        />
        a day
      </div>
    {/if}
  {/snippet}
</SwitchCard>
