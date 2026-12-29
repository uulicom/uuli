<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { send } from '#lib/api.ts';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { refreshRuns } from './sidebar-runs.svelte.ts';
  import { canChangeRunMode, type Ticket, type TeamAccess } from './workflow-activity.ts';
  import type { Mode } from '../server/workflows/envelope.ts';

  let { ticket, scope }: { ticket: Ticket; scope?: TeamAccess } = $props();
  let pending = $state<{ mode: Mode; ticket: Ticket }>();
  let busy = $state(false);
  const current = $derived(
    scope ? (scope.posture === 'auto_worktree' ? 'auto' : scope.posture) : ticket.mode
  );
  const mutable = $derived(
    scope
      ? scope.project &&
          ticket.managed &&
          !ticket.private &&
          ['running', 'needs_user', 'paused_quota'].includes(ticket.runstate)
      : canChangeRunMode(ticket)
  );
  const labels = { plan: 'Plan', ask: 'Ask', auto: 'Auto in worktree' };
  const options = $derived(
    (['plan', 'ask', 'auto'] as const).map((value) => ({
      value,
      label: labels[value],
      disabled: value === 'auto' && !(scope?.canElevate ?? platform.can('live-commands'))
    }))
  );
  const selected = $derived(current === 'plan' || current === 'auto' ? current : 'ask');
  function choose(mode: Mode) {
    if (busy || mode === selected) return;
    const change = { mode, ticket };
    if (mode === 'plan' || selected === 'auto') void apply(change);
    else pending = change;
  }
  async function apply({ ticket: t, mode }: { ticket: Ticket; mode: Mode }) {
    if (busy) return;
    busy = true;
    try {
      await send('/api/agents', 'POST', {
        action: 'set_mode',
        runId: t.id,
        version: t.version,
        stageRole: 'all',
        ...(mode === 'auto' && platform.macDesktop && { allowDependencySetup: true }),
        mode,
        restart: false
      });
      window.dispatchEvent(new Event('uuli-chat-models'));
      window.dispatchEvent(new Event('uuli-download-access'));
      toast('Team access updated.');
    } catch {
      toast('Couldn’t change team access. Check the latest activity and folder permissions.');
    } finally {
      busy = false;
      pending = undefined;
      void refreshRuns();
    }
  }
</script>

{#if mutable}
  <Dropdown
    size="sm"
    label={'Team access · ' + labels[selected]}
    value={selected}
    {options}
    onchange={choose}
    disabled={busy}
  />
{:else if scope}
  <span class="font-medium text-content-secondary">{labels[selected]}</span>
{/if}
{#if pending}
  <Confirm
    title={'Use ' + labels[pending.mode] + ' for this team?'}
    confirm="Change access"
    danger={false}
    {busy}
    oncancel={() => {
      if (!busy) pending = undefined;
    }}
    onconfirm={() => pending && apply(pending)}
  >
    <p class="font-medium text-content-primary wrap-anywhere">{pending.ticket.title}</p>
    {#if pending.mode === 'auto'}
      <p>
        Teammates can create, change or delete files and run offline checks in isolated copies. Uuli
        saves local Git snapshots.
        {#if platform.macDesktop}
          Auto includes one project dependency install per step with package scripts off when
          install requests are enabled. Other downloads, publishing and external changes still need
          approval.
        {:else}
          Downloads, publishing and external changes still need approval.
        {/if}
      </p>
    {:else}
      <p>Teammates ask before editing files or running commands.</p>
    {/if}
  </Confirm>
{/if}
