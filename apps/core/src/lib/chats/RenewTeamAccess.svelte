<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { limits } from '#lib/permits/run-access.ts';
  import TeamPermissionText from '#lib/permits/TeamPermissionText.svelte';
  import type { TeamAccess, Details, Ticket } from './workflow-activity.ts';

  let {
    scope,
    renewal,
    ticket,
    steps
  }: {
    scope: TeamAccess;
    renewal: NonNullable<Details['renewal']>;
    ticket: Ticket;
    steps: Details['steps'];
  } = $props();
  const interrupted = $derived(steps.filter((s) => s.status === 'interrupted').length);
  const mode = $derived(
    scope.posture === 'auto_worktree'
      ? 'Auto in worktree'
      : scope.posture === 'ask'
        ? 'Ask'
        : 'Plan'
  );
</script>

<section aria-labelledby="team-access-title" class="grid gap-4">
  <div class="flex items-start gap-3">
    <span
      class="grid size-10 shrink-0 place-items-center rounded-12 bg-accent-surface text-accent-label"
    >
      <Icon name="key" size={20} />
    </span>
    <div class="grid gap-1">
      <h3 id="team-access-title" class="font-display text-heading font-semibold">
        Renew team access
      </h3>
      <p class="text-body text-content-secondary">
        The team’s approval expired. Your settings are saved.
        {#if ticket.runstate === 'needs_user'}
          Renew access first, then answer the waiting question separately.
        {:else if ticket.runstate === 'paused_quota'}
          This will retry the paused task with the same profile.
          {#if ticket.reset}Quota resets {new Date(ticket.reset).toLocaleString()}.{/if}
        {:else if interrupted > 1}
          All {interrupted} interrupted steps will resume as space opens up.
        {:else}
          The run will pick up where it left off.
        {/if}
      </p>
    </div>
  </div>
  <div class="rounded-14 border border-border-subtle bg-surface-card px-4 wrap-anywhere">
    <div class="py-3 grid gap-1">
      <h4 class="font-semibold text-body">{mode}</h4>
      <p class="text-small text-content-secondary">
        <TeamPermissionText posture={scope.posture} setup={scope.allowPackageInstalls} />
        {#if scope.allowDependencySetup}
          The previous dependency setup approval also allows project dependency downloads.
        {/if}
      </p>
    </div>
    <dl class="text-small">
      {#if renewal.project}
        <div>
          <dt>Project</dt>
          <dd class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{renewal.project}</span>
            {#if renewal.base}<span class="flex items-center gap-1.5 text-content-secondary">
                <Icon name="branch" size={15} />{renewal.base}
              </span>{/if}
          </dd>
        </div>
      {/if}
      <div>
        <dt>{renewal.profiles.length === 1 ? 'AI profile' : 'AI profiles'}</dt>
        <dd>
          {#each renewal.profiles as profile}<p>{profile}</p>{/each}
        </dd>
      </div>
      <div>
        <dt>Local previews</dt>
        <dd>
          {scope.allowLocalPreviews && scope.posture !== 'plan' && scope.project
            ? 'On · Only on this computer'
            : 'Off'}
        </dd>
      </div>
      <div>
        <dt>Team limits</dt>
        <dd>{limits(scope)}</dd>
      </div>
    </dl>
  </div>
  <p class="text-small text-content-secondary">
    Only for this run. External actions still need approval.
  </p>
</section>

<style>
  dl > div {
    display: grid;
    grid-template-columns: minmax(6rem, 30%) minmax(0, 1fr);
    gap: 0.75rem;
    padding-block: 0.625rem;
    border-block-start: 1px solid var(--color-border-subtle);
  }
  dt {
    color: var(--color-content-secondary);
  }
</style>
