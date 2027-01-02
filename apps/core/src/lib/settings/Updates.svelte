<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { clock, dateWords } from '@uuli/contract';
  import UsageRing from '#lib/chats/UsageRing.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { updates, choose } from './updates.svelte.ts';
  const v = $derived(updates.view);
  const time = (hour: number) => clock(new Date(2000, 0, 1, hour));
  const when = (date: number) => dateWords(new Date(date));
</script>

<h2 class="text-heading font-semibold">Software updates</h2>
{#if !v}
  <p class="text-small text-content-muted">Connecting to Uuli…</p>
{:else if !v.current}
  <p class="text-small text-content-muted">
    {#if platform.os === 'darwin'}Updates are available in the installed Mac app. Open Uuli from
      Applications to check.
    {:else}Open the installed copy of Uuli to check for updates. Preview and Dev builds stay
      separate.{/if}
  </p>
{:else}
  <div class="card divide-border-subtle divide-y text-small">
    <div class="flex flex-wrap items-center justify-between gap-4 p-4">
      {#if v.phase === 'downloading'}
        {const percent = $derived(v.progress?.percent)}
        <div class="flex min-w-0 flex-1 items-center gap-3">
          <span
            role="progressbar"
            aria-label="Downloading Uuli"
            aria-valuenow={percent ?? undefined}
            aria-valuetext={v.progress?.detail}
            class="text-accent-label shrink-0 {percent == null ? 'motion-safe:animate-spin' : ''}"
          >
            <UsageRing left={percent ?? 25} size={36} />
          </span>
          <div class="min-w-0">
            <strong>Downloading Uuli {v.version}</strong>
            <p class="text-content-muted flex flex-wrap items-baseline gap-x-2 tabular-nums">
              {#if percent != null}<span class="text-accent-label font-semibold">{percent}%</span>
              {/if}<span>{v.progress?.detail ?? 'Connecting…'}</span>
            </p>
            <p role="status" class="text-content-secondary empty:hidden">
              {v.progress?.note ?? ''}
            </p>
          </div>
        </div>
      {:else}
        <div class="min-w-48 flex-1" role="status">
          <strong>
            {#if v.phase === 'installing'}Restarting Uuli…
            {:else if v.phase === 'available'}Uuli {v.version} is available
            {:else if v.phase === 'ready'}Uuli {v.version} is ready
            {:else}Uuli {v.current}{/if}
          </strong>
          <p class="text-content-muted">
            {#if v.phase === 'checking'}Checking for updates…
            {:else if v.phase === 'failed'}{v.failure ??
                'Uuli couldn’t check or download the update. Try again later.'}
            {:else if v.phase === 'available'}<a
                class="underline"
                href={'https://github.com/uulicom/uuli/releases/tag/v' + v.version}
              >
                What’s new
              </a>
            {:else if v.phase === 'current'}You’re up to date.
            {:else if v.phase === 'idle'}No checks yet this session.
            {:else if v.now}Waiting for work to finish before restarting.
            {:else if v.scheduled !== null}Scheduled for {when(v.scheduled)}. Keep Uuli open.
            {:else if v.phase === 'ready'}{platform.os === 'linux'
                ? 'Your system will ask for permission to install and restart Uuli.'
                : 'Installing restarts Uuli.'}
              <a
                class="underline"
                href={'https://github.com/uulicom/uuli/releases/tag/v' + v.version}
              >
                What’s new
              </a>
            {/if}
            {#if v.checkedAt && (v.phase === 'current' || v.phase === 'failed')}
              Last checked {when(v.checkedAt)}.{/if}
          </p>
          {#if updates.problem}<p role="alert" class="text-status-danger-label">
              {updates.problem}
            </p>{/if}
        </div>
        {#if v.phase === 'available'}
          <Button size="sm" disabled={updates.saving} onclick={() => choose('download')}>
            Download
          </Button>
        {:else if v.phase === 'ready'}
          {#if v.now}
            <Button size="sm" disabled={updates.saving} onclick={() => choose('review')}>
              Review
            </Button>
          {/if}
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
            <div class="flex flex-wrap gap-2">
              {#if platform.os !== 'linux'}<Button
                  size="sm"
                  variant="secondary"
                  title={'When idle from ' + time(v.hour)}
                  disabled={updates.saving}
                  onclick={() => choose('tonight')}
                >
                  Install tonight
                </Button>{/if}
              <Button size="sm" disabled={updates.saving} onclick={() => choose('now')}>
                Install update
              </Button>
            </div>
          {/if}
        {:else if v.phase !== 'installing'}
          <Button
            size="sm"
            variant="secondary"
            disabled={updates.saving || v.phase === 'checking'}
            onclick={() => choose('check')}
          >
            Check now
          </Button>
        {/if}
      {/if}
    </div>
    {#if platform.os === 'darwin'}
      <div class="flex flex-wrap items-center justify-between gap-4 p-4">
        <div class="min-w-48 flex-1">
          <strong>Release channel</strong>
          <p class="text-content-muted">
            Stable is recommended. Alpha also includes early builds that may have bugs or incomplete
            features.
          </p>
          {#if v.current.includes('-alpha.')}
            <p class="text-content-muted">
              Returning to Stable keeps this build until a newer stable version is available.
            </p>
          {/if}
          {#if v.scheduled !== null || v.now}
            <p class="text-content-muted">Changing channels cancels the pending restart.</p>
          {/if}
        </div>
        <Dropdown
          label="Release channel"
          value={v.channel}
          disabled={updates.saving || v.phase === 'downloading' || v.phase === 'installing'}
          options={[
            { value: 'stable', label: 'Stable' },
            { value: 'alpha', label: 'Alpha' }
          ] as const}
          onchange={(channel) => choose('preferences', v?.auto, v?.hour, undefined, channel)}
        />
      </div>
    {/if}
    <div class="flex items-center justify-between gap-4 p-4">
      <div>
        <strong>Check for updates automatically</strong>
        <p class="text-content-muted">
          Check GitHub at launch and once an hour. You choose when to download and install.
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
    {#if platform.os !== 'linux'}<div class="flex flex-wrap items-center justify-between gap-3 p-4">
        <span>
          <strong>Install tonight</strong><span class="text-content-muted block">
            When you choose this option, Uuli waits up to two hours for work to finish. Keep Uuli
            open.
          </span>
        </span>
        <Dropdown
          label="Start time for Install tonight"
          disabled={updates.saving || v.scheduled !== null}
          value={v.hour}
          options={Array.from({ length: 24 }, (_, value) => ({ value, label: time(value) }))}
          onchange={(hour) => choose('preferences', v?.auto, hour)}
        />
      </div>{/if}
  </div>
{/if}
