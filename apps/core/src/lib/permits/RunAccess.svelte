<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import TeamPermissionText from './TeamPermissionText.svelte';
  import { AI_NAME } from '../chats/progress.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import type { Snippet } from 'svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import type { autoForAll } from './run-access.ts';
  import type { RunEnvelope } from '../server/workflows/envelope.ts';
  import type { ChatBatch } from './types.ts';
  import { limits, baseLabel, reviewedScope, sameProfile, profileName } from './run-access.ts';

  let {
    value = $bindable(),
    required,
    providers = [],
    auto,
    fast,
    all = $bindable(false),
    picks = $bindable({}),
    previous,
    baseBranch,
    customize
  }: {
    value: RunEnvelope;
    required: RunEnvelope['approvedProviders'];
    providers?: ChatBatch['providers'];
    auto: boolean;
    fast?: ReturnType<typeof autoForAll>;
    all?: boolean;
    picks?: Record<string, string>;
    previous?: RunEnvelope;
    baseBranch?: string;
    customize?: Snippet;
  } = $props();
  const helpId = $props.id();
  const modes = $derived<{ id: RunEnvelope['posture']; label: string }[]>([
    { id: 'plan', label: 'Plan only' },
    { id: 'ask', label: 'Ask before edits' },
    ...(auto ? [{ id: 'auto_worktree' as const, label: 'Auto in isolated copies' }] : [])
  ]);
  const automatic = $derived(all ? fast : undefined);
  const scope = $derived(
    automatic?.scope ?? reviewedScope(value, required, platform.projectDesktop)
  );
  function setMode(posture: RunEnvelope['posture']) {
    all = false;
    value.posture = posture;
  }
  const base = $derived(baseBranch || value.project?.baseBranch);
  const optional = $derived(providers.filter((p) => !required.some((a) => sameProfile(a, p))));
  const unavailable = $derived(
    previous?.approvedProviders.filter(
      (p) =>
        !providers.some((a) => sameProfile(a, p)) &&
        !scope.approvedProviders.some((a) => sameProfile(a, p))
    ) ?? []
  );
  const changes = $derived.by(() => {
    if (!previous) return [];
    const added = scope.approvedProviders.filter(
      (p) => !previous.approvedProviders.some((a) => sameProfile(a, p))
    );
    return [
      scope.posture !== previous.posture &&
        (scope.posture === 'auto_worktree'
          ? 'Auto in isolated copies'
          : scope.posture === 'plan'
            ? 'Plan'
            : 'Ask'),
      scope.allowPackageInstalls !== previous.allowPackageInstalls &&
        (scope.allowPackageInstalls ? 'Project dependencies included' : 'Package downloads off'),
      scope.allowLocalPreviews !== previous.allowLocalPreviews &&
        (scope.allowLocalPreviews ? 'Local previews on' : 'Local previews off'),
      limits(scope) !== limits(previous) && limits(scope),
      ...added.map((p) => profileName(p, providers))
    ].filter(Boolean);
  });
  function choose(p: RunEnvelope['approvedProviders'][number], checked: boolean) {
    value.approvedProviders = checked
      ? [...value.approvedProviders, { cli: p.cli, profileId: p.profileId }]
      : value.approvedProviders.filter((a) => !sameProfile(a, p));
  }
</script>

<div class="grid min-w-0 gap-3 text-small wrap-anywhere">
  {#if previous}
    <details class="rounded-10 bg-accent-surface p-3">
      <summary class="cursor-pointer font-semibold text-accent-label">
        Compare with current access
        {#if changes.length}
          <span class="mt-1 block font-normal text-content-secondary">
            New · {changes.join(' · ')}
          </span>
        {/if}
      </summary>
      <div class="mt-2 grid gap-1">
        <span>
          {previous.project
            ? previous.project.path + ' · ' + previous.project.baseBranch
            : 'No project'}
        </span>
        <span>
          {previous.posture === 'auto_worktree'
            ? 'Auto in isolated copies'
            : previous.posture === 'ask'
              ? 'Ask'
              : 'Plan'} · {previous.allowLocalPreviews ? 'Local previews on' : 'Local previews off'} ·
          {limits(previous)}
        </span>
        <span>{previous.approvedProviders.map((p) => profileName(p, providers)).join(', ')}</span>
      </div>
    </details>
    {#if unavailable.length}
      <p class="flex items-start gap-2 text-content-secondary">
        <Icon name="info" size={16} class="mt-0.5 shrink-0" />
        {#if unavailable.length === 1}
          The previous {AI_NAME[unavailable[0].cli as keyof typeof AI_NAME] ?? unavailable[0].cli} profile
          is unavailable. This update leaves it out.
        {:else}
          This update removes {unavailable.length} unavailable profiles from this run.
        {/if}
      </p>
    {/if}
  {/if}
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h4 class="font-semibold">Team access</h4>
    {#if scope.project}
      <select
        aria-label="Team access"
        class="field min-w-0 max-w-full h-9 px-2"
        bind:value={() => scope.posture, setMode}
      >
        {#each modes as mode}<option value={mode.id}>{mode.label}</option>{/each}
      </select>
    {:else}
      <span class="font-medium text-accent-label">Plan only</span>
    {/if}
  </div>
  <div class="grid gap-1.5">
    {#if scope.project}
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span class="flex min-w-0 items-center gap-1.5 copyable">
          <Icon name="folder" size={16} class="shrink-0 text-content-secondary" />{scope.project
            .path}
        </span>
        {#if base}
          <span title={base} class="flex min-w-0 items-center gap-1.5 copyable">
            <Icon name="branch" size={16} class="shrink-0 text-content-secondary" />{baseLabel(
              base
            )}
          </span>
        {/if}
      </div>
    {/if}
    <p class="text-content-secondary" aria-live="polite">
      <TeamPermissionText posture={scope.posture} setup={scope.allowPackageInstalls} />
    </p>
  </div>
  {#snippet accessOptions()}
    {#if fast && scope.posture === 'auto_worktree'}
      <div class="grid gap-2">
        <div class="flex items-center justify-between gap-3">
          <div class="grid gap-0.5">
            <span class="font-medium">Include future teammates</span>
            <span id={helpId} class="text-caption text-content-secondary">
              Allow future teammates to use the selected provider logins in Auto. Plan stays
              read-only.
            </span>
          </div>
          <Toggle label="Include future teammates" describedBy={helpId} bind:checked={all} />
        </div>
        {#if automatic?.groups.length}
          <div class="grid gap-2 border-s-2 border-accent-line ps-3">
            <p class="text-caption text-content-secondary">
              Choose logins for future teammates. Saved agents keep their own logins.
            </p>
            {#each automatic.groups as group (group.cli)}
              {@const name = AI_NAME[group.cli as keyof typeof AI_NAME] ?? group.cli}
              <label class="grid grid-cols-2 gap-2 items-center">
                {name}
                <Dropdown
                  label={name + ' login for future teammates'}
                  size="sm"
                  value={group.id ?? ''}
                  onchange={(id) => (picks[group.cli] = id)}
                  options={[
                    { value: '', label: 'Choose a login', disabled: true },
                    ...group.options.map((p) => ({ value: p.profileId, label: p.label }))
                  ]}
                />
              </label>
            {/each}
          </div>
        {/if}
      </div>
    {/if}
    {#if platform.projectDesktop && scope.posture === 'auto_worktree'}
      <div class="flex items-center justify-between gap-3">
        <span>
          Package installs <span class="text-content-secondary">· Includes package scripts</span>
        </span>
        <Toggle
          label="Package installs"
          checked={scope.allowPackageInstalls === true}
          onchange={(enabled) => (value.allowPackageInstalls = enabled)}
        />
      </div>
    {/if}
    {#if scope.project && scope.posture !== 'plan'}
      <div class="flex justify-between items-center gap-3">
        <span>
          Local previews <span class="text-content-secondary">· Only on this computer</span>
        </span>
        <Toggle label="Local previews" bind:checked={value.allowLocalPreviews} />
      </div>
    {/if}
    <h4 class="font-medium">Providers &amp; limits</h4>
    <div class="grid gap-3 pb-3">
      {#each required as p}
        <div class="flex items-center justify-between gap-2">
          <span>{profileName(p, providers)}</span>
          <span class="text-caption text-content-secondary">Required</span>
        </div>
      {/each}
      {#each optional as p}
        <div class="flex items-center justify-between gap-2">
          <span>{profileName(p, providers)}</span>
          {#if automatic && scope.approvedProviders.some( (a) => sameProfile(a, p) ) && !value.approvedProviders.some( (a) => sameProfile(a, p) )}
            <span class="text-caption text-content-secondary">Include future teammates</span>
          {:else}
            <Toggle
              label={'Allow ' + profileName(p, providers)}
              checked={value.approvedProviders.some((a) => sameProfile(a, p))}
              onchange={(checked) => choose(p, checked)}
            />
          {/if}
        </div>
      {/each}
      <div class="grid grid-cols-3 gap-2">
        <label class="grid min-w-0 content-end gap-1">
          At once<input
            class="field min-w-0 w-full h-9 px-2"
            required
            type="number"
            min="1"
            max="16"
            bind:value={value.maxConcurrency}
          />
        </label>
        <label class="grid min-w-0 content-end gap-1">
          Total workers<input
            class="field min-w-0 w-full h-9 px-2"
            type="number"
            min="1"
            max="100"
            placeholder="No limit"
            value={value.softBudget?.maxWorkers}
            oninput={(e) =>
              (value.softBudget = {
                ...value.softBudget,
                maxWorkers: e.currentTarget.value === '' ? undefined : e.currentTarget.valueAsNumber
              })}
          />
        </label>
        <label class="grid min-w-0 content-end gap-1">
          Minutes<input
            class="field min-w-0 w-full h-9 px-2"
            type="number"
            min="1"
            max="1440"
            placeholder="No limit"
            value={value.softBudget?.maxMinutes}
            oninput={(e) =>
              (value.softBudget = {
                ...value.softBudget,
                maxMinutes: e.currentTarget.value === '' ? undefined : e.currentTarget.valueAsNumber
              })}
          />
        </label>
      </div>
      <p class="text-caption text-content-secondary">
        At either limit, Uuli asks before starting more work. Active teammates can finish.
      </p>
    </div>
  {/snippet}
  {#if customize}
    <details class="border-y border-border-subtle">
      <summary class="py-3 cursor-pointer font-medium text-accent-label">
        Customize teammates &amp; access
      </summary>
      <div class="grid gap-3 min-w-0">{@render customize()}{@render accessOptions()}</div>
    </details>
    <p class="text-caption text-content-secondary">
      {limits(value)}{scope.allowLocalPreviews ? ' · Local previews on' : ''}{all
        ? ' · Includes future teammates'
        : ''}
    </p>
  {:else}
    {@render accessOptions()}
  {/if}
  <div class="flex items-start gap-2 text-caption text-content-secondary">
    <Icon name="shield" size={16} class="mt-0.5 shrink-0" />
    <p>
      Uuli can add teammates within these limits. {scope.approvedProviders
        .map((p) => profileName(p, providers))
        .join(', ')} can read Team chat, shared files and results when assigned work. {scope.allowPackageInstalls
        ? 'Other downloads'
        : 'Downloads'}, publishing and external changes still need approval.
    </p>
  </div>
</div>
