<script lang="ts">
  import { onMount } from 'svelte';
  import { get, send } from '#lib/api.ts';
  import {
    ACP_DOCTOR_STEP_LABEL,
    ACP_TIER_LABEL,
    acpConnectionIssue,
    acpSignInHint,
    formatAcpReport
  } from './words.ts';
  import type { AcpSpec, AcpConnection } from '#lib/server/ai/acp/registry.ts';
  import type { ConnectReport } from '#lib/server/ai/acp/connect.ts';
  import { presetIcon, type AcpPresetTier } from '#lib/server/ai/acp/presets.ts';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  let { onchange }: { onchange: () => void } = $props();
  type DetectedPreset = AcpSpec & { tier?: AcpPresetTier };
  type Saved = {
    id: string;
    preset?: AcpSpec['preset'];
    tier?: AcpPresetTier;
    name: string;
    badge?: string;
    connection: AcpConnection;
    needsReview?: boolean;
  };
  type Catalog = { windows: boolean; presets: DetectedPreset[]; connected: Saved[] };
  let catalog = $state<Catalog | null>(null);
  let busy = $state(false),
    custom = $state(false),
    message = $state(''),
    copied = $state(false);
  let lastReport = $state<ConnectReport | null>(null);
  let name = $state(''),
    binary = $state(''),
    badge = $state(''),
    args = $state('');
  let review = $state<(AcpSpec & { token: string; runtime?: string; changed?: boolean }) | null>(
    null
  );
  let remove = $state<Saved | null>(null);
  const api = '/api/acp';
  type ConnectionIssue = import('#lib/server/ai/acp/connect.ts').ConnectionIssue;
  const post = <T,>(body: unknown) => send<T>(api, 'POST', body, { 'x-uuli-settings': 'acp' });
  const load = async () => {
    catalog = await get<Catalog | null>(api);
  };
  onMount(() => {
    void load().catch(() => (message = 'Could not check for agents.'));
  });
  async function prepare(input: AcpSpec | string) {
    if (busy) return;
    message = '';
    busy = true;
    try {
      if (
        typeof input !== 'string' &&
        catalog?.connected.some((c) => c.name.toLowerCase() === input.name.trim().toLowerCase())
      ) {
        message = 'Choose a different name for this connection.';
        return;
      }
      review = await post({ action: 'prepare', input });
    } catch {
      message =
        'Check the name, full path and arguments. If the program changed, remove it and add it again.';
    } finally {
      busy = false;
    }
  }
  async function apply() {
    if (busy || (!review && !remove)) return;
    busy = true;
    message = '';
    try {
      if (remove) await post({ action: 'remove', id: remove.id });
      else if (review) {
        const result = await post<
          | { ok: true; report?: ConnectReport }
          | { ok: false; issue: ConnectionIssue; report?: ConnectReport }
        >({
          action: 'connect',
          confirmed: true,
          token: review.token
        });
        lastReport = result.report ?? null;
        copied = false;
        if (!result.ok) {
          const base = acpConnectionIssue(result.issue, catalog?.windows === true);
          const hint =
            !catalog?.windows && result.issue === 'auth' ? acpSignInHint(review.preset) : null;
          message = hint ? `${base} Run "${hint}" in Terminal, then try again.` : base;
          return;
        }
        custom = false;
        name = binary = badge = args = '';
      }
      await load();
      onchange();
      window.dispatchEvent(new Event('uuli-chat-models'));
    } catch {
      message = remove
        ? 'Could not remove the connection.'
        : 'Couldn’t finish the connection. Review the agent and try again.';
    } finally {
      busy = false;
      review = null;
      remove = null;
    }
  }
  async function copyReport() {
    if (!lastReport) return;
    try {
      await navigator.clipboard.writeText(formatAcpReport(lastReport));
      copied = true;
    } catch {
      copied = false;
    }
  }
</script>

{#if catalog}
  <section class="grid gap-3" id="acp" tabindex="-1">
    <h2 class="text-heading font-semibold">Installed ACP agents</h2>
    <div class="card divide-border-subtle divide-y">
      <div class="grid gap-1 p-4">
        <p class="font-medium">Connect an installed agent</p>
        <p class="text-small text-content-secondary">
          Use agents that speak the Agent Client Protocol (ACP) in chat and Ask Uuli. Agents with
          Uuli tool access can also join handoffs.
          {#if catalog.windows}Choose a standalone .exe that works without saved sign-in files.{/if}
        </p>
      </div>
      {#each catalog.connected as item (item.id)}
        <div class="flex flex-wrap items-center gap-3 p-4">
          {#if item.badge}<span class="text-small font-semibold">{item.badge}</span>{:else}<Icon
              name={presetIcon(item.preset)}
              size={20}
            />{/if}
          <div class="min-w-0 flex-1">
            <div class="font-medium wrap-anywhere">{item.name}</div>
            <div class="text-small text-content-secondary">
              {item.tier ? `${ACP_TIER_LABEL[item.tier]} · ` : ''}{item.connection.version ||
                'Version unknown'} · {catalog.windows
                ? item.connection.stdio
                  ? 'Uuli tools'
                  : 'Chat only'
                : item.connection.http
                  ? 'Uuli tools'
                  : item.connection.stdio
                    ? 'Uuli tools (stdio)'
                    : 'Chat only'}{item.connection.images ? ' · Images' : ''}{item.needsReview
                ? ' · Updated, review again'
                : ''}
            </div>
          </div>
          <Button variant="secondary" size="sm" disabled={busy} onclick={() => prepare(item.id)}>
            {item.needsReview ? 'Re-verify' : 'Test'}
          </Button>
          <Button variant="quiet" size="sm" disabled={busy} onclick={() => (remove = item)}>
            Remove
          </Button>
        </div>
      {/each}
      {#each catalog.presets.filter((p) => !catalog?.connected.some((c) => c.name === p.name)) as p (p.name)}
        <div class="flex flex-wrap items-center gap-3 p-4">
          <Icon name={presetIcon(p.preset)} size={20} />
          <div class="min-w-0 flex-1">
            <div class="font-medium">{p.name}</div>
            <div class="text-small text-content-secondary">
              {#if p.preset === 'muse'}
                {#if catalog.windows}
                  Muse Code needs a saved sign-in that the Windows sandbox can’t access.
                {:else}
                  {p.tier ? `${ACP_TIER_LABEL[p.tier]} · ` : ''}Sign in with <code>muse login</code>
                  in your terminal before connecting.
                {/if}
              {:else}
                {p.tier ? `${ACP_TIER_LABEL[p.tier]} · ` : ''}Detected on this computer
              {/if}
            </div>
          </div>
          {#if p.preset !== 'muse' || !catalog.windows}
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onclick={() =>
                prepare({
                  preset: p.preset,
                  name: p.name,
                  binary: p.binary,
                  args: p.args,
                  ...(p.badge ? { badge: p.badge } : {})
                })}
            >
              Review
            </Button>
          {/if}
        </div>
      {/each}
      <div class="grid gap-3 p-4">
        {#if custom}
          <label class="grid gap-1 text-small">
            Name<input class="field min-w-0 h-9 w-full px-3" maxlength="48" bind:value={name} />
          </label>
          <label class="grid gap-1 text-small">
            Full path to program<input
              class="field min-w-0 h-9 w-full px-3"
              spellcheck="false"
              bind:value={binary}
            />
          </label>
          <label class="grid gap-1 text-small">
            Arguments, one per line<textarea
              class="field min-w-0 w-full p-3"
              rows="2"
              spellcheck="false"
              placeholder="acp"
              bind:value={args}></textarea>
          </label>
          <p class="text-small text-content-secondary">
            Arguments are stored on this device. Leave out passwords, tokens and API keys.
          </p>
          <label class="grid gap-1 text-small">
            Badge (optional)<input
              class="field min-w-0 h-9 w-full px-3"
              maxlength="3"
              placeholder="ABC"
              bind:value={badge}
            />
          </label>
          <div class="flex justify-end gap-2">
            <Button variant="quiet" disabled={busy} onclick={() => (custom = false)}>Cancel</Button>
            <Button
              variant="secondary"
              disabled={busy || !name.trim() || !binary.trim()}
              onclick={() =>
                prepare({
                  name,
                  binary: binary.trim(),
                  args: args.split('\n').filter(Boolean),
                  ...(badge ? { badge: badge.toUpperCase() } : {})
                })}
            >
              Review
            </Button>
          </div>
        {:else}
          <div>
            <Button variant="quiet" size="sm" disabled={busy} onclick={() => (custom = true)}>
              <Icon name="plus" /> Add custom agent
            </Button>
          </div>
        {/if}
      </div>
    </div>
    {#if lastReport}
      <div class="card grid gap-2 p-4 text-small">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="font-medium">
            Compatibility check: {lastReport.ok ? 'Connected' : 'Needs attention'}
          </p>
          <div class="flex items-center gap-2">
            <Button variant="quiet" size="sm" onclick={copyReport}>
              {copied ? 'Copied report' : 'Copy compatibility report'}
            </Button>
            <Button variant="quiet" size="sm" onclick={() => (lastReport = null)}>Dismiss</Button>
          </div>
        </div>
        <ul class="grid gap-1">
          {#each lastReport.steps as step (step.id)}
            <li class="flex items-center justify-between gap-3">
              <span>{ACP_DOCTOR_STEP_LABEL[step.id]}</span>
              <span
                class={step.status === 'failed'
                  ? 'text-status-danger-label font-medium'
                  : step.status === 'warn'
                    ? 'text-status-caution-label'
                    : step.status === 'ok'
                      ? 'text-status-success-label'
                      : 'text-content-secondary'}
              >
                {step.status === 'ok'
                  ? 'Passed'
                  : step.status === 'warn'
                    ? lastReport.transport === 'none'
                      ? 'Chat only'
                      : 'Advertised'
                    : step.status === 'failed'
                      ? 'Failed'
                      : 'Skipped'}
              </span>
            </li>
          {/each}
        </ul>
        {#if lastReport.ok && lastReport.transport === 'none'}
          <p class="text-content-secondary">
            Connected as chat only. This agent did not attach Uuli tools, so file, memory and team
            tools stay off.
          </p>
        {/if}
      </div>
    {/if}
    {#if message}<p role="alert" class="text-small text-status-danger-label">{message}</p>{/if}
  </section>
{:else if message}<p role="alert">{message}</p>{/if}

{#if review}
  <Confirm
    title={(review.changed ? 'Review updated ' : 'Trust ') + review.name + '?'}
    confirm={review.changed ? 'Update & test' : 'Test & connect'}
    danger={false}
    {busy}
    oncancel={() => {
      if (!busy) review = null;
    }}
    onconfirm={apply}
  >
    {#if review.changed}
      <p>
        This program changed on disk since you connected it. Confirm the path and arguments below to
        update your saved connection without losing your agent settings.
      </p>
    {:else}
      <p>
        Uuli will run this program now to test the connection, then when you use this agent. It may
        contact its own services. Only connect software you trust. This agent uses your existing AI
        sharing settings.
      </p>
    {/if}
    {#if catalog?.windows}<p>
        Windows runs a separate copy with internet access. It can’t read your existing sign-in or
        personal files directly.
      </p>{:else if review.preset === 'muse'}<p>
        Muse Code can read its saved sign-in. It trusts only an empty folder. Uuli handles project
        access. Muse’s own shell, file writes, web tools and telemetry stay off.
      </p>{:else if review.preset}<p>
        The program can read its own local sign-in and settings.
      </p>{/if}
    <pre
      class="my-3 max-h-[28vh] overflow-auto text-small whitespace-pre-wrap wrap-anywhere"
      dir="ltr">{JSON.stringify(
        [...(review.runtime ? [review.runtime] : []), review.binary, ...review.args],
        null,
        2
      )}</pre>
    <p>
      The test checks the version and capabilities without sending a chat.
      {#if !catalog?.windows}Sign in with the agent first.{/if}
    </p>
  </Confirm>
{:else if remove}
  <Confirm
    title={'Remove ' + remove.name + '?'}
    confirm="Remove"
    {busy}
    oncancel={() => {
      if (!busy) remove = null;
    }}
    onconfirm={apply}
  >
    Active requests to this agent will stop. Choose another provider to continue those chats.
  </Confirm>
{/if}
