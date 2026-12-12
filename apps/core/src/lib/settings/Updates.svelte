<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { updates, choose } from './updates.svelte.ts';
  let { settings = false }: { settings?: boolean } = $props();
  const v = $derived(updates.view);
  const time = (hour: number) =>
    new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit'
    });
  const when = (date: number) =>
    new Date(date).toLocaleString(undefined, {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit'
    });
</script>

{#if settings}
  <h2 class="text-heading font-semibold">Software updates</h2>
  {#if !v}
    <p class="text-small text-content-muted">Connecting to Uuli…</p>
  {:else if !v.current}
    <p class="text-small text-content-muted">
      Updates are available in the installed Mac app. Open Uuli from Applications to check.
    </p>
  {:else}
    <div class="card divide-border-subtle divide-y text-small">
      <div class="flex items-center justify-between gap-4 p-4">
        <div>
          <strong>Uuli {v.current}</strong>
          <p class="text-content-muted" role="status">
            {#if v.phase === 'checking'}Checking for updates…
            {:else if v.phase === 'downloading'}Downloading Uuli {v.version}…
            {:else if v.phase === 'failed'}Uuli couldn’t check or download the update. Try again
              later.
            {:else if v.phase === 'current'}You’re up to date.
            {:else if v.phase === 'idle'}No checks yet this session.
            {/if}
            {#if v.checkedAt}
              Last checked {when(v.checkedAt)}.{/if}
          </p>
        </div>
        {#if v.phase !== 'ready' && v.phase !== 'installing'}
          <Button
            size="sm"
            variant="secondary"
            disabled={updates.saving || v.phase === 'checking' || v.phase === 'downloading'}
            onclick={() => choose('check')}
          >
            Check now
          </Button>
        {/if}
      </div>
      <div class="flex items-center justify-between gap-4 p-4">
        <div>
          <strong>Check for updates automatically</strong>
          <p class="text-content-muted">
            Check GitHub at launch and every four hours. Uuli downloads updates in the background
            and asks before restarting.
          </p>
        </div>
        {#key updates.saving}
          <Toggle
            label="Check for updates automatically"
            checked={v.auto}
            disabled={updates.saving}
            onchange={(value) => choose('preferences', value)}
          />
        {/key}
      </div>
      <label class="flex flex-wrap items-center justify-between gap-3 p-4">
        <span>
          <strong>Install tonight</strong><span class="text-content-muted block">
            When you choose this option, Uuli waits up to two hours for work to finish. Keep Uuli
            open.
          </span>
        </span>
        {#key updates.saving}<select
            class="border-border-control bg-surface-window rounded-8 border px-3 py-2"
            aria-label="Start time for Install tonight"
            disabled={updates.saving || v.scheduled !== null}
            value={v.hour}
            onchange={(e) => choose('preferences', v?.auto, Number(e.currentTarget.value))}
          >
            {#each Array(24) as _, h}<option value={h}>{time(h)}</option>{/each}
          </select>{/key}
      </label>
    </div>
  {/if}
{/if}

{#if v && (v.phase === 'installing' || (v.phase === 'ready' && (settings || !v.hidden)))}
  <div
    class="bg-surface-card border-border-subtle text-small flex flex-wrap items-center gap-3 border p-4 {settings
      ? 'rounded-12'
      : 'shrink-0 rounded-t-14'}"
  >
    <div class="min-w-[12rem] flex-1" role="status">
      <strong>
        {v.phase === 'installing' ? 'Restarting Uuli…' : 'Uuli ' + v.version + ' is ready'}
      </strong>
      <p class="text-content-muted">
        {#if v.now}Uuli will restart as soon as active work finishes.
        {:else if v.scheduled !== null}Scheduled for {when(v.scheduled)}. Keep Uuli open.
        {:else if v.phase === 'ready'}Installing restarts Uuli. <a
            class="underline"
            href={'https://github.com/uulicom/uuli/releases/tag/v' + v.version}
          >
            What’s new
          </a>
        {/if}
      </p>
    </div>
    {#if v.phase === 'ready'}
      {#if v.now || v.scheduled !== null}
        <Button
          size="sm"
          variant="secondary"
          disabled={updates.saving}
          onclick={() => choose('later')}
        >
          Cancel restart
        </Button>
      {:else}
        {#if !v.hidden}<Button
            size="sm"
            variant="quiet"
            disabled={updates.saving}
            onclick={() => choose('later')}
          >
            Not now
          </Button>{/if}
        <Button
          size="sm"
          variant="secondary"
          title={'When idle from ' + time(v.hour)}
          disabled={updates.saving}
          onclick={() => choose('tonight')}
        >
          Install tonight
        </Button>
        <Button size="sm" disabled={updates.saving} onclick={() => choose('now')}>
          Install now
        </Button>
      {/if}
    {/if}
  </div>
{/if}
{#if updates.problem}<p role="alert" class="text-small text-status-danger-label px-4">
    {updates.problem}
  </p>{/if}
