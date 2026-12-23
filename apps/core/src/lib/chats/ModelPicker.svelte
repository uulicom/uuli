<script lang="ts">
  import { untrack } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import LinkLine from '#lib/ui/LinkLine.svelte';
  import { NO_AI_LINE } from '#lib/no-ai.ts';
  import { get, send } from '#lib/api.ts';
  import TextLimit from './TextLimit.svelte';
  import ModePicker from './ModePicker.svelte';
  import type { ModeScope, PlanUsage } from './models.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { AI_NAME } from './progress.ts';
  import {
    supportsAuto,
    defaultEfforts,
    modelOf,
    reasoningOf,
    type ChatModels,
    type ChatChoice,
    type ModelChoice
  } from './models.ts';
  import type { AgentCli } from '@uuli/contract';

  let {
    chat,
    defaults = false,
    agentChat = false,
    disabled = false,
    saving = $bindable(false),
    failure,
    onchange,
    home = $bindable(null)
  }: {
    chat?: string;
    defaults?: boolean;
    agentChat?: boolean;
    disabled?: boolean;
    saving?: boolean;
    failure?: string;
    onchange?: (
      agent: AgentCli | undefined,
      signInId?: string,
      usage?: PlanUsage,
      limited?: boolean
    ) => void;
    home?: ChatChoice | null;
  } = $props();

  let checking = $state(false);
  let data = $state<ChatModels>();
  let failed = $state(false);
  const choice = $derived(chat ? data?.choice : home);
  const active = $derived(data?.profiles.find((p) => p.id === (choice?.profile ?? data?.primary)));
  const selected = $derived(choice?.override ?? active?.saved);
  const model = $derived(active && selected ? modelOf(active, selected) : undefined);
  const effort = $derived(
    active && selected ? reasoningOf(active, { ...selected, effort: '' }) : ''
  );
  const locked = $derived((disabled && !chat) || saving || checking);
  const changed = $derived(defaults ? !!(selected?.model || selected?.effort) : !!choice);
  const pretty = (s: string) =>
    s === 'xhigh'
      ? 'Extra high'
      : s.startsWith('gpt-')
        ? 'GPT-' + s.slice(4)
        : s.charAt(0).toUpperCase() + s.slice(1);
  const automatic = (s: string) => (s ? pretty(s) + ' (default)' : 'Profile default');

  let verified = $state('');
  export async function checkLogin() {
    if (!platform.linuxDesktop || active?.cli === 'ollama' || active?.cli === 'lmstudio')
      return true;
    if (!active && chat && !checking && !saving) await refresh(chat);
    if (!chat || !active || checking || saving) {
      toast('Choose an available AI profile before sending.');
      return false;
    }
    const id = active.id;
    const target = chat;
    checking = true;
    verified = '';
    try {
      const result = await send<{ ok: boolean; message: string }>('/api/connect', 'POST', {
        action: 'check-chat',
        chat: target,
        profile: id
      });
      if (chat !== target || active?.id !== id) return;
      if (result.ok) {
        verified = id;
        return true;
      } else toast(result.message || 'Couldn’t verify this profile.');
    } catch {
      toast('Couldn’t check this login. Try selecting the profile again.');
    } finally {
      checking = false;
    }
  }

  let generation = 0;
  async function refresh(id?: string) {
    if (saving) return;
    verified = '';
    const version = ++generation;
    try {
      const next = await get<ChatModels>(
        '/api/chat-models' + (id ? '?chat=' + encodeURIComponent(id) : '')
      );
      if (version !== generation) return;
      data = next;
      failed = false;
    } catch {
      if (version === generation) failed = true;
    }
  }
  $effect(() => {
    // Recheck the selected login after a failure, even when the window stays focused.
    void failure;
    const id = chat;
    const load = () => void refresh(id);
    // Keep the selection in sync with changes made in another window.
    // Reload the local snapshot after a reply, and once during longer turns.
    const during = chat && disabled;
    const timer = during && untrack(() => !!data) ? undefined : setTimeout(load, 0);
    const later = during ? setTimeout(load, 3500) : undefined;
    window.addEventListener('focus', load);
    window.addEventListener('uuli-page-access', load);
    window.addEventListener('uuli-chat-models', load);
    return () => {
      generation++;
      clearTimeout(timer);
      clearTimeout(later);
      window.removeEventListener('focus', load);
      window.removeEventListener('uuli-page-access', load);
      window.removeEventListener('uuli-chat-models', load);
    };
  });
  $effect(() => {
    onchange?.(active?.cli, active?.signInId, active?.usage, active?.limited);
  });

  async function choose(
    next: ChatChoice | null,
    reviewed?: ModeScope,
    switchProfile?: string,
    useFolder?: ChatModels['offer']
  ) {
    if (locked || !data) return;
    if (!chat && !defaults) {
      home = next;
      return;
    }
    saving = true;
    const version = ++generation;
    try {
      const result = await send<{ choice?: ChatChoice | null }>(
        '/api/chat-models',
        'POST',
        defaults
          ? { defaults: true, choice: next }
          : { chat, choice: next, reviewed, switchProfile, useFolder }
      );
      if (version !== generation) return;
      if (defaults && active && next?.override) active.saved = next.override;
      else {
        data.choice = switchProfile || useFolder ? (result.choice ?? null) : next;
        if (disabled && reviewed)
          toast(
            'Mode updated. Existing prompts still need a response. Native tools use the new mode next turn.'
          );
        window.dispatchEvent(new Event('uuli-download-access'));
      }
    } catch {
      toast('Couldn’t save this AI choice. Check your profile and try again.');
    } finally {
      saving = false;
    }
  }
  let revoking = $state(false);
  async function askAgain() {
    if (revoking || !active?.pageAccess) return;
    revoking = true;
    try {
      await send('/api/chat-models', 'DELETE', {
        chat,
        profile: active.id,
        scope: active.pageAccess
      });
      toast(
        choice?.mode === 'auto'
          ? 'Saved permission removed. Auto still allows public pages in this chat.'
          : 'Uuli will ask again before reading new links from outside the chat.'
      );
    } catch {
      toast('Couldn’t change web page access. Check this AI profile.');
    } finally {
      revoking = false;
      await refresh(chat);
    }
  }
  function switchProfile(profile: string) {
    if (!data?.profiles.some((p) => p.id === profile)) return;
    const mode = choice?.mode;
    const keep =
      chat &&
      (mode === 'plan' || mode === 'ask') &&
      supportsAuto(data?.profiles.find((p) => p.id === profile)?.cli);
    // Recovery pins the reviewed login, even when it is today's default.
    // Recheck it on the server and discard any previous automatic approvals.
    if (chat && choice && !active) {
      const native = supportsAuto(data.profiles.find((p) => p.id === profile)?.cli);
      void choose(
        native ? { profile, mode: mode === 'plan' ? 'plan' : 'ask' } : { profile },
        undefined,
        profile
      );
      return;
    }
    void choose(
      keep ? { profile, mode } : profile === data?.primary ? null : { profile },
      undefined,
      profile
    );
  }
  // A saved choice can disappear after a change to the primary account. Selecting
  // a replacement never retries the turn or carries over a more permissive mode.
  export function missingChoice(id: string) {
    if (chat !== id || !data?.primary || active || failed) return;
    const next = data.profiles.find((p) => p.id === data?.primary);
    if (!next || next.signInId) return { label: '', select: undefined };
    return {
      label: AI_NAME[next.cli] + ' · ' + next.label,
      select: () => {
        if (chat === id && next.id === data?.primary && !active) switchProfile(next.id);
      }
    };
  }
  const replacement = $derived(chat ? missingChoice(chat) : undefined);
  function change(override: ModelChoice) {
    if (active) void choose({ profile: active.id, override, mode: choice?.mode });
  }
  const style =
    'rounded-8! bg-transparent! hover:bg-surface-card-hover! text-content-secondary! border-transparent! shadow-none!';
</script>

{#if data?.primary}
  <div
    class="border-border-subtle flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 border-t {defaults
      ? 'px-4 py-3'
      : 'me-2 pt-1.5'}"
  >
    {#if defaults}
      <div class="min-w-0 flex-1 basis-52">
        <div class="text-body font-medium">Chat defaults</div>
        <div class="text-content-muted text-small mt-0.5">
          These choices apply to every chat unless you change them in the message box.
          {#if model?.efforts.includes('persistent')}Choose Persistent in the message box for an
            individual chat.{/if}
        </div>
      </div>
    {:else}
      <Dropdown
        label="AI profile"
        size="sm"
        class={style}
        disabled={locked}
        options={data.profiles.map((p) => ({
          value: p.id,
          label:
            AI_NAME[p.cli] +
            (p.label === 'Default' && !data?.profiles.some((o) => o.cli === p.cli && o.id !== p.id)
              ? ''
              : ' · ' + p.label) +
            (p.signInId ? ' (sign in)' : '')
        }))}
        value={active?.id ?? ''}
        onchange={switchProfile}
      />
    {/if}
    {#if active && selected}
      {#if defaults}<span class="text-small text-content-muted">Model</span>{/if}
      <Dropdown
        size="sm"
        label="Model"
        class={defaults ? '' : style}
        disabled={locked || !active.models.length}
        value={selected.model}
        options={[
          {
            value: '',
            label: automatic(
              active.models.find((m) => m.id === active.inherited.model)?.label ??
                active.inherited.model
            )
          },
          ...active.models.map((m) => ({ value: m.id, label: m.label ?? pretty(m.id) }))
        ]}
        onchange={(model) => change({ model, effort: '' })}
      />
      {#if model?.efforts.length}
        {#if defaults}<span class="text-small text-content-muted">Reasoning</span>{/if}
        <Dropdown
          size="sm"
          label="Reasoning"
          class={defaults ? '' : style}
          disabled={locked}
          value={selected.effort}
          options={[
            {
              value: '',
              label: effort ? automatic(effort) : 'Default reasoning'
            },
            ...(defaults ? defaultEfforts(model) : model.efforts).map((value) => ({
              value,
              label: pretty(value)
            }))
          ]}
          onchange={(effort) => change({ model: selected.model, effort })}
        />
      {/if}
      {#if !defaults && supportsAuto(active.cli)}
        {@const profile = active}
        {#key (chat ?? 'home') + profile.id}
          <ModePicker
            {chat}
            {locked}
            active={disabled}
            {style}
            value={choice?.mode ?? 'ask'}
            provider={AI_NAME[profile.cli] + ' · ' + profile.label}
            onchange={(mode, scope) =>
              void choose({ profile: profile.id, override: choice?.override, mode }, scope)}
          />
        {/key}
        {#if platform.can('live-commands') && chat && data.offer?.profile === profile.id && !choice?.mode}
          <button
            type="button"
            class="pressable text-accent-label text-caption rounded-6 px-2 py-1 font-medium hover:underline"
            disabled={locked || disabled}
            title={(data.offer.isolated
              ? 'Use native tools and commands in a new isolated worktree for '
              : 'Use native tools and commands directly in ') + data.offer.project}
            onclick={() =>
              void choose({ profile: profile.id, mode: 'auto' }, undefined, undefined, data?.offer)}
          >
            Use folder Auto · {data.offer.isolated ? '' : 'Direct checkout · '}{data.offer.project
              .split('/')
              .at(-1)}
          </button>
        {/if}
      {/if}
    {:else}
      {#if data.profiles.length && !defaults}
        {#if replacement && !failure}
          <span class="text-small text-content-secondary" role="status">
            This chat’s AI profile is unavailable.
          </span>
          {#if replacement.select}
            <button
              type="button"
              class="pressable text-accent-label text-small max-w-full break-words rounded-6 px-2 py-1 font-medium hover:underline"
              disabled={locked || disabled}
              onclick={replacement.select}
            >
              Use {replacement.label}
            </button>
          {/if}
          <a class="text-accent-label text-small underline" href="/settings#primary">
            AI settings
          </a>
        {:else}
          <span class="text-status-danger-label text-small">Choose an available profile.</span>
        {/if}
      {:else}
        <a class="text-accent-label text-small underline" href="/settings#primary">
          Choose an AI in Settings
        </a>
      {/if}
    {/if}
    {#if disabled && chat}
      <span class="text-caption text-content-muted">
        Profile and model changes apply to the next message.
      </span>
    {/if}
    {#if changed && !replacement}
      <button
        type="button"
        class="pressable text-accent-label text-caption ms-auto rounded-6 px-2 py-1 font-medium hover:underline"
        disabled={locked || disabled}
        onclick={() => (defaults ? change({ model: '', effort: '' }) : void choose(null))}
      >
        {defaults ? 'Use profile defaults' : 'Reset'}
      </button>
    {/if}
    {#if platform.linuxDesktop && active && active.cli !== 'ollama' && active.cli !== 'lmstudio' && chat && !defaults}
      <button
        type="button"
        class="text-small text-accent-label px-2 py-1 underline"
        disabled={checking || saving || disabled}
        onclick={checkLogin}
      >
        {checking ? 'Checking…' : verified === active.id ? 'Verified · Check again' : 'Check login'}
      </button>
    {/if}
    {#if !defaults && active?.textLimit}
      <TextLimit limit={active.textLimit} agent={agentChat} />
    {/if}
    {#if (chat || defaults) && active?.pageAccess}
      <div
        class="text-caption text-content-secondary flex w-full flex-wrap items-center gap-x-2 px-2 py-1"
      >
        {#if active.pageAccess === 'always'}<Icon name="rocket" size={14} />{/if}
        <span>
          Public pages allowed {active.pageAccess === 'chat'
            ? 'in this chat'
            : 'across chats with this profile'}
        </span>
        <button
          type="button"
          class="pressable text-accent-label font-medium hover:underline"
          disabled={revoking || saving}
          onclick={() => void askAgain()}
        >
          {choice?.mode === 'auto' ? 'Remove saved access' : 'Ask each time'}
        </button>
      </div>
    {/if}
  </div>
{:else if failed}
  <button
    type="button"
    class="text-small text-content-muted text-start"
    onclick={() => void refresh(chat)}
  >
    Couldn’t load AI choices. Try again
  </button>
{:else if data && !chat && !defaults && platform.os === 'win32'}
  <p class="pb-1 text-small text-content-secondary">
    <LinkLine line={NO_AI_LINE} /> Search this computer with {platform.shortcut.label('K')}.
  </p>
{/if}
