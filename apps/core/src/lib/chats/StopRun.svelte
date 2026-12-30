<script lang="ts">
  import { Portal } from 'bits-ui';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { canStop, stops, stopRun } from './sidebar-runs.svelte.ts';

  let {
    run,
    team = false
  }: {
    team?: boolean;
    run: { id: string; title: string; runstate: string; previewRunning?: boolean };
  } = $props();
  let confirming = $state<string>();
  const label = $derived(team ? 'Stop team' : 'Stop run');
  const status = $derived(stops[run.id]);
</script>

{#if status || canStop(run)}
  <Button
    size="sm"
    variant="danger"
    title={label + ' · ' + run.title}
    disabled={!!status}
    onclick={() => (team ? (confirming = run.id) : void stopRun(run.id))}
  >
    <Icon name="stop" size={14} />
    {status === 'stopping' ? 'Stopping...' : status ? 'Stopped' : label}
  </Button>
  {#if confirming === run.id && !status && canStop(run)}
    <Portal>
      <Confirm
        title="Stop this team?"
        confirm="Stop team"
        oncancel={() => (confirming = undefined)}
        onconfirm={() => {
          if (confirming !== run.id || status || !canStop(run)) return;
          confirming = undefined;
          void stopRun(run.id);
        }}
      >
        <p class="wrap-anywhere"><strong>{run.title}</strong></p>
        <p>
          This stops the remaining steps and team previews. Changes already made to your files will
          stay in place.
        </p>
      </Confirm>
    </Portal>
  {/if}
{/if}
