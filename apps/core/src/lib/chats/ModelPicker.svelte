<script module lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  const changing = new SvelteSet<string>();
</script>

<script lang="ts">
  import { Tooltip } from 'bits-ui';
  import { untrack, onMount } from 'svelte';
  import {
    controls,
    layoutKey,
    readLayout,
    showControl,
    type Control,
    type Layout
  } from './composer-controls.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import LinkLine from '#lib/ui/LinkLine.svelte';
  import { NO_AI_LINE } from '#lib/no-ai.ts';
  import { get, send } from '#lib/api.ts';
  import TextLimit from './TextLimit.svelte';
  import RefreshModels from './RefreshModels.svelte';
  import AiPillPopover from './AiPillPopover.svelte';
  import ModePicker from './ModePicker.svelte';
  import type { ModeScope, PlanUsage } from './models.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import ProviderMark from './ProviderMark.svelte';
  import { profileName } from './progress.ts';
  import {
    prettyModelLabel as pretty,
    supportsAuto,
    defaultEfforts,
    forkChoice,
    modelOf,
    withPin,
    reasoningOf,
    type ChatModels,
    type ChatChoice,
    type ModelChoice
  } from './models.ts';
  import type { AgentCli, AgentDefinition } from '@uuli/contract';

  let {
    chat,
    defaults = false,
    agentChat = false,
    agent,
    promoteMode = false,
    disabled = false,
    saving = $bindable(false),
    failure,
    onchange,
    home = $bindable(null)
  }: {
    chat?: string;
    defaults?: boolean;
    agentChat?: boolean;
    agent?: Pick<AgentDefinition, 'id' | 'name' | 'icon'>;
    promoteMode?: boolean;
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

  // Disable sending from every copy until this chat's new profile is confirmed.
  $effect(() => {
    if (chat) saving = changing.has(chat);
  });
  let checking = $state(false);
  let data = $state<ChatModels>();
  let failed = $state(false);
  const choice = $derived(chat ? data?.choice : home);
  const active = $derived(data?.profiles.find((p) => p.id === (choice?.profile ?? data?.primary)));
  const canPickMode = (p: ChatModels['profiles'][number]) =>
    supportsAuto(p.cli) || (p.cli === 'acp' && !p.chatOnly);
  const selected = $derived(choice?.override ?? active?.saved);
  const model = $derived(active && selected ? modelOf(active, selected) : undefined);
  const effort = $derived(
    active && selected ? reasoningOf(active, { ...selected, effort: '' }) : ''
  );
  const locked = $derived((disabled && !chat) || saving || checking);
  const changed = $derived(defaults ? !!(selected?.model || selected?.effort) : !!choice);
  let layout = $state(readLayout(null));
  let editing = $state(false);
  let discover = $state(false);
  onMount(() => {
    if (defaults || chat) return;
    function load() {
      try {
        const stored = localStorage.getItem(layoutKey);
        layout = readLayout(stored);
        discover = stored === null;
      } catch {
        /* In-memory layout only. */
      }
    }
    load();
    function sync(event: StorageEvent) {
      if (event.key === layoutKey || event.key === null) load();
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  });
  function remember(next: Layout) {
    layout = next;
    try {
      localStorage.setItem(layoutKey, JSON.stringify(next));
    } catch {
      toast('Controls changed for this view only.');
    }
  }
  function pin(key: Control) {
    remember({
      ...layout,
      pinned: layout.pinned.includes(key)
        ? layout.pinned.filter((k) => k !== key)
        : [...layout.pinned, key]
    });
  }
  const visible = (name: Control) =>
    !!chat || defaults || showControl(name, layout, editing, choice?.override, choice?.mode);
  const automatic = (s: string) => (s ? pretty(s) + ' (default)' : 'Profile default');

  let verified = $state('');
  export async function checkLogin() {
    if (
      !platform.linuxDesktop ||
      active?.cli === 'acp' ||
      active?.cli === 'ollama' ||
      active?.cli === 'lmstudio'
    )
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
    if (id ? changing.has(id) : saving) return;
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
    const changed = (event: Event) => {
      if (id && event instanceof CustomEvent && event.detail === id) load();
    };
    // Keep the selection in sync with changes made in another window.
    // Reload the local snapshot after a reply, and once during longer turns.
    const during = chat && disabled;
    const timer = during && untrack(() => !!data) ? undefined : setTimeout(load, 0);
    const later = during ? setTimeout(load, 3500) : undefined;
    window.addEventListener('focus', load);
    window.addEventListener('uuli-page-access', load);
    window.addEventListener('uuli-chat-models', load);
    window.addEventListener('uuli-chat-choice', changed);
    return () => {
      generation++;
      clearTimeout(timer);
      clearTimeout(later);
      window.removeEventListener('focus', load);
      window.removeEventListener('uuli-page-access', load);
      window.removeEventListener('uuli-chat-models', load);
      window.removeEventListener('uuli-chat-choice', changed);
    };
  });
  $effect(() => {
    onchange?.(active?.cli, active?.signInId, active?.usage, active?.limited);
  });

  async function choose(
    next: ChatChoice | null,
    {
      reviewed,
      switchProfile,
      useFolder,
      autoDriver
    }: {
      reviewed?: ModeScope;
      switchProfile?: string;
      useFolder?: ChatModels['offer'];
      autoDriver?: string;
    } = {}
  ) {
    if (locked || !data) return;
    const target = chat;
    if (target) changing.add(target);
    const fromHome = !chat && !defaults;
    saving = true;
    const version = ++generation;
    try {
      const result = fromHome
        ? {}
        : await send<{ choice?: ChatChoice | null }>(
            '/api/chat-models',
            'POST',
            defaults
              ? { defaults: true, choice: next }
              : { chat, choice: next, reviewed, switchProfile, useFolder }
          );
      if (version !== generation) return;
      if (fromHome) home = next;
      else if (defaults && active && next?.override) active.saved = next.override;
      else {
        data.choice = switchProfile || useFolder ? (result.choice ?? null) : next;
        if (disabled && reviewed)
          toast(
            'Mode updated. Existing prompts still need a response. Native tools use the new mode next turn.'
          );
        window.dispatchEvent(new Event('uuli-download-access'));
      }
      // Opt in only after the reviewed mode change succeeds, never on Cancel or a stale chat.
      if (autoDriver && next?.mode === 'auto') {
        try {
          await send('/api/agent-tools', 'POST', {
            toolProfile: next.profile,
            driver: autoDriver,
            autoTools: true
          });
        } catch {
          toast('Auto is on. Couldn’t confirm tool access. Check Sharing & tools in Settings.');
        }
      }
    } catch {
      toast('Couldn’t save this AI choice. Check your profile and try again.');
    } finally {
      saving = false;
      if (target) {
        changing.delete(target);
        window.dispatchEvent(new CustomEvent('uuli-chat-choice', { detail: target }));
      }
    }
  }
  let revoking = $state(false);
  export function choiceForFork() {
    return active && !saving ? forkChoice(active, choice) : undefined;
  }
  export function chatProfiles() {
    return { profiles: data?.profiles ?? [], active: active?.id, override: choice?.override };
  }
  export function forgetPages() {
    if (!chat || !active?.pageAccess || revoking || saving) return;
    const target = active.id;
    const scope = active.pageAccess;
    return {
      label:
        'Forget saved public page access for ' + (scope === 'chat' ? 'this chat' : 'this profile'),
      run: async () => {
        if (target === active?.id && active?.pageAccess === scope) await askAgain();
      }
    };
  }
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
      window.dispatchEvent(new Event('uuli-page-access'));
    }
  }
  export function providerCommands(): import('../ui/commands.ts').Command[] {
    if (!data || !chat || locked || agentChat) return [];
    return data.profiles
      .filter((p) => p.id !== active?.id)
      .map((p) => ({
        id: 'provider-' + p.id,
        label: profileName(p, false),
        hint: p.signInId ? 'Sign in' : 'Switch provider',
        icon: 'sparkle',
        run: () => {
          if (!locked) switchProfile(p.id);
        }
      }));
  }
  function switchProfile(profile: string) {
    const next = data?.profiles.find((p) => p.id === profile);
    if (!data || !next) return;
    const mode = choice?.mode;
    const keep = chat && (mode === 'plan' || mode === 'ask') && canPickMode(next);
    // Recovery pins the reviewed login, even when it is today's default.
    // Recheck it on the server and discard any previous automatic approvals.
    if (chat && choice && !active) {
      const hasModes = canPickMode(next);
      void choose(hasModes ? { profile, mode: mode === 'plan' ? 'plan' : 'ask' } : { profile }, {
        switchProfile: profile
      });
      return;
    }
    void choose(keep ? { profile, mode } : profile === data?.primary ? null : { profile }, {
      switchProfile: profile
    });
  }
  // A saved choice can disappear after a change to the primary account. Selecting
  // a replacement never retries the turn or carries over a more permissive mode.
  export function missingChoice(id: string) {
    if (chat !== id || !data?.primary || active || failed) return;
    const next = data.profiles.find((p) => p.id === data?.primary);
    if (!next || next.signInId) return { label: '', select: undefined };
    return {
      label: profileName(next),
      select: () => {
        if (chat === id && next.id === data?.primary && !active) switchProfile(next.id);
      }
    };
  }
  const replacement = $derived(chat ? missingChoice(chat) : undefined);
  function change(override: ModelChoice) {
    if (active) void choose({ profile: active.id, override, mode: choice?.mode });
  }
  const style = $derived(
    chat
      ? 'w-full'
      : 'rounded-8! bg-transparent! hover:bg-surface-card-hover! text-content-secondary! border-transparent! shadow-none!'
  );
</script>

{#if data?.primary}
  {#if chat}
    <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 @max-[470px]:gap-1">
      <div class="flex min-w-0 flex-auto max-w-full items-center gap-1.5 @max-[470px]:gap-1">
        <AiPillPopover profile={active} {agent} {model} {disabled}>
          {@render fields(data)}
        </AiPillPopover>
        {#if active && (promoteMode || choice?.mode === 'auto') && canPickMode(active)}
          {@render mode(active, true)}
        {/if}
      </div>
      {#if active?.textLimit && active.textLimit !== 'private-mode'}
        <a
          href={'/settings#' + active.textLimit}
          title={agentChat
            ? 'Your AI can’t see agent instructions or earlier messages.'
            : 'Your AI can’t see earlier messages.'}
          class="text-caption text-status-caution-label bg-status-caution-surface inline-flex shrink-0 rounded-full px-2 py-1 font-medium hover:underline"
        >
          No history · Fix
        </a>
      {/if}
    </div>
  {:else}
    <div
      class="border-border-subtle flex min-w-0 flex-wrap items-center gap-1 border-t {defaults
        ? 'px-4 py-3'
        : 'me-2 pt-1.5'}"
    >
      {@render fields(data)}
    </div>
  {/if}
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

{#snippet fields(data: ChatModels)}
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
    {#if chat}<span class="text-content-secondary font-medium -mb-1.5">Profile</span>{/if}
    <Dropdown
      label="AI profile"
      size="sm"
      class={style}
      disabled={locked}
      options={data.profiles.map((p) => ({
        value: p.id,
        label:
          profileName(
            p,
            data.profiles.some((o) => o.cli === p.cli && o.id !== p.id)
          ) + (p.signInId ? ' (sign in)' : '')
      }))}
      value={active?.id ?? ''}
      onchange={switchProfile}
    >
      {#snippet leading(id: string)}
        {const p = $derived(data.profiles.find((item) => item.id === id))}
        {const mark = $derived(p?.cli === 'acp' ? p.mark : p?.cli)}
        {#if mark}<ProviderMark id={mark} />{:else}<Icon name="plug" size={16} />{/if}
      {/snippet}
    </Dropdown>
  {/if}
  {#if active && selected}
    {#if visible('Model')}
      {#if chat}<span class="text-content-secondary font-medium -mb-1.5">
          Model
        </span>{:else if defaults}<span class="text-small text-content-muted">Model</span>{/if}
      {#key active.id}
        <RefreshModels profile={active} disabled={locked} automatic={!!chat}>
          <Dropdown
            size="sm"
            label="Model"
            class={defaults ? '' : style}
            disabled={locked || (!selected.model && !active.models.length)}
            value={selected.model}
            options={[
              {
                value: '',
                label: automatic(
                  active.models.find((m) => m.id === active.inherited.model)?.label ??
                    active.inherited.model
                )
              },
              ...withPin(
                active.models.map((m) => ({ value: m.id, label: m.label ?? pretty(m.id) })),
                selected.model,
                active.discovery === 'offline'
              )
            ]}
            onchange={(model) => change({ model, effort: '' })}
          />
        </RefreshModels>
      {/key}
    {/if}
    {#if (model?.efforts.length || selected.effort) && visible('Reasoning')}
      {#if chat}<span class="text-content-secondary font-medium -mb-1.5">
          Reasoning effort
        </span>{:else if defaults}<span class="text-small text-content-muted">Reasoning</span>{/if}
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
          ...withPin(
            (model ? (defaults ? defaultEfforts(model) : model.efforts) : []).map((value) => ({
              value,
              label: pretty(value)
            })),
            selected.effort
          )
        ]}
        onchange={(effort) => change({ model: selected.model, effort })}
      />
    {/if}
    {#if !defaults && canPickMode(active)}
      {const profile = $derived(active)}
      {#if visible('Mode')}
        {#if chat}<span class="text-content-secondary font-medium -mb-1.5">Mode</span>{/if}
        {@render mode(profile, false)}
      {/if}
      {#if supportsAuto(profile.cli) && platform.can('live-commands') && chat && data.offer?.profile === profile.id && !choice?.mode}
        <button
          type="button"
          class="pressable text-accent-label text-caption rounded-6 px-2 py-1 font-medium hover:underline"
          disabled={locked || disabled}
          title={(data.offer.isolated
            ? 'Use native tools and commands in a new isolated worktree for '
            : 'Use native tools and commands directly in ') + data.offer.project}
          onclick={() =>
            void choose({ profile: profile.id, mode: 'auto' }, { useFolder: data?.offer })}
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
        <a class="text-accent-label text-small underline" href="/settings#primary"> AI settings </a>
      {:else}
        <span class="text-status-danger-label text-small">Choose an available profile.</span>
      {/if}
    {:else}
      <a class="text-accent-label text-small underline" href="/settings#primary">
        Choose an AI in Settings
      </a>
    {/if}
  {/if}
  {#if !chat && !defaults && active && selected}
    <Tooltip.Provider delayDuration={200}>
      <Tooltip.Root>
        <Tooltip.Trigger
          type="button"
          class="pressable relative inline-grid size-8 shrink-0 cursor-pointer place-items-center rounded-8 hover:bg-surface-card-hover {editing
            ? 'bg-accent-surface text-accent-label'
            : 'text-content-secondary'}"
          aria-label="Composer controls"
          aria-expanded={editing}
          onclick={() => {
            editing = !editing;
            if (discover) {
              discover = false;
              remember(layout);
            }
          }}
        >
          <Icon name="settings" size={17} />
          {#if discover}
            <span
              aria-hidden="true"
              class="bg-accent-label absolute top-1 end-1 size-1.5 rounded-full"
            ></span>
          {/if}
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            role="tooltip"
            side="top"
            sideOffset={6}
            collisionPadding={12}
            class="bg-surface-card border-border-control text-content-primary text-small z-50 max-w-60 rounded-10 border px-3 py-2 shadow-2"
          >
            {#if editing}
              Close composer controls
            {:else}
              <strong class="block">Customize your AI</strong>
              <span class="text-content-secondary">
                Choose your model{model?.efforts.length
                  ? canPickMode(active)
                    ? ', reasoning and mode'
                    : ' and reasoning'
                  : canPickMode(active)
                    ? ' and mode'
                    : ''}. Pin the controls you use most.
              </span>
            {/if}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  {/if}
  {#if changed && !replacement}
    <button
      type="button"
      class="pressable text-accent-label text-caption ms-auto rounded-6 px-2 py-1 font-medium hover:underline"
      disabled={locked || disabled}
      onclick={() => (defaults ? change({ model: '', effort: '' }) : void choose(null))}
    >
      {defaults ? 'Use profile defaults' : chat ? 'Reset to defaults' : 'Reset'}
    </button>
  {/if}
  {#if !chat && editing && !defaults && active && selected}
    <div
      class="flex w-full flex-wrap items-center gap-x-4 gap-y-2 border-t border-border-subtle py-2 ps-2 text-small text-content-secondary"
      role="group"
      aria-label="Composer layout"
    >
      <span class="inline-flex items-center gap-2">
        <Toggle
          label="Show advanced controls"
          checked={layout.advanced}
          onchange={(advanced) => remember({ ...layout, advanced })}
        />
        Show advanced controls
      </span>
      {#if !layout.advanced}
        <span class="inline-flex flex-wrap items-center gap-1">
          <span class="text-content-muted me-1">Keep visible</span>
          {#each controls as key}
            {const pinned = $derived(layout.pinned.includes(key))}
            <button
              type="button"
              class="pressable inline-flex items-center rounded-8 gap-1 px-2 py-1 {pinned
                ? 'text-accent-label bg-accent-surface'
                : 'hover:bg-surface-card-hover'}"
              aria-label={'Pin ' + key}
              aria-pressed={pinned}
              onclick={() => pin(key)}
            >
              <Icon name="pushpin" size={14} />{key}
            </button>
          {/each}
        </span>
      {/if}
    </div>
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
  {#if !chat && !defaults && active?.textLimit}
    <TextLimit limit={active.textLimit} agent={agentChat} />
  {/if}
  {#if defaults && active?.pageAccess}
    {@render forgetDefaultPages(active.pageAccess)}
  {/if}
{/snippet}

{#snippet forgetDefaultPages(scope: 'chat' | 'always')}
  <button
    type="button"
    class="pressable text-small text-accent-label rounded-6 px-2 py-1 font-medium hover:underline"
    disabled={revoking || saving}
    onclick={() => void askAgain()}
  >
    Forget saved public page access for {scope === 'chat' ? 'this chat' : 'this profile'}
  </button>
{/snippet}

{#snippet mode(profile: ChatModels['profiles'][number], compact: boolean)}
  {#key (chat ?? 'home') + profile.id}
    <ModePicker
      managedOnly={profile.cli === 'acp'}
      profile={profile.id}
      {chat}
      {locked}
      active={disabled}
      {compact}
      style={compact
        ? 'pressable max-w-full rounded-full! bg-surface-page! border-border-control! text-content-secondary! hover:bg-surface-card-hover! font-medium h-7.5 @max-[470px]:text-caption @max-[470px]:px-1.5'
        : style}
      value={choice?.mode ?? 'ask'}
      provider={profileName(profile)}
      onchange={(mode, scope, driver) =>
        void choose(
          { profile: profile.id, override: choice?.override, mode },
          { reviewed: scope, autoDriver: driver }
        )}
    />
  {/key}
{/snippet}
