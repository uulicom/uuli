<script lang="ts">
  import { levels, type Autonomy } from './autonomy.ts';
  import Icon from '../ui/Icon.svelte';
  let { value = $bindable(), compact = false }: { value: Autonomy; compact?: boolean } = $props();
  const choices = Object.keys(levels) as Autonomy['level'][];
  let limits = $state(false);
</script>

<fieldset class="grid gap-2 min-w-0" aria-label="Team autonomy">
  <legend class="font-semibold mb-2">Team autonomy</legend>
  <div
    class="choices grid rounded-12 p-1 gap-1 bg-surface-inset border border-border-subtle"
    class:compact
  >
    {#each choices as level}
      <button
        type="button"
        class="flex min-w-0 items-center justify-center gap-1.5 text-caption font-semibold rounded-8 py-2 px-2 {value.level ===
        level
          ? 'bg-accent-surface text-accent-label'
          : 'text-content-secondary hover:bg-surface-card-hover'}"
        aria-pressed={value.level === level}
        onclick={() => (value = { ...value, level })}
      >
        {levels[level].name}
      </button>
    {/each}
  </div>
  <p class="text-caption text-content-secondary">{levels[value.level].text}</p>
  {#if value.level !== 'follow'}
    <button
      class="text-caption flex items-center gap-1.5 text-start text-accent-label font-medium"
      type="button"
      aria-expanded={limits}
      onclick={() => (limits = !limits)}
    >
      <Icon name={limits ? 'chevron-down' : 'chevron-right'} size={14} />Ask after {value.changes} changes,
      {value.minutes} min or {value.tokens?.toLocaleString()} tokens
    </button>
    {#if limits}
      <div class="grid gap-2 limits text-caption text-content-secondary">
        {#each [['changes', 'Changes', 1, 12], ['minutes', 'Minutes', 1, 1440], ['tokens', 'Tokens', 1000, 100000000]] as field}
          {@const key = field[0] as 'minutes' | 'changes' | 'tokens'}
          <label class="grid gap-1">
            {field[1]}
            <input
              type="number"
              required
              min={field[2]}
              max={field[3]}
              class="min-w-0 w-full rounded-8 px-2 py-1 bg-surface-inset border border-border-subtle text-content-primary"
              value={value[key]}
              onchange={(e) => {
                const n = Math.max(
                  Number(field[2]),
                  Math.min(
                    Number(field[3]),
                    Math.round(e.currentTarget.valueAsNumber) || Number(field[2])
                  )
                );
                value = { ...value, [key]: n };
                e.currentTarget.value = String(n);
              }}
            />
          </label>
        {/each}
      </div>
      <p class="text-caption text-content-muted">
        Limits apply per run. Time and reported tokens count from launch. Work already approved
        continues. Access stays the same.
      </p>
    {/if}
  {/if}
</fieldset>

<style>
  .choices {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .compact {
    grid-template-columns: 1fr;
  }
  .limits {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 5.5rem), 1fr));
  }
</style>
