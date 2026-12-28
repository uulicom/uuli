<script lang="ts">
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { send, READ_FAILED } from '#lib/api.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import AgentTools from './AgentTools.svelte';
  let { fullText, legacy }: { fullText: boolean; legacy: boolean } = $props();
  type Program = {
    id: string;
    name: string;
    enabled: boolean;
    executable: string;
    arguments: number;
    variables: number;
  };
  let reviewing = $state('');
  let revision = $state(0);
  let profile = $state('');
  type State = {
    toolProfile: string | null;
    toolProfiles: { value: string; label: string }[];
    programs: Program[];
    available: boolean;
    cli: string | null;
    driver: 'codex-app' | 'claude-sdk' | null;
    otherPreviews?: boolean;
    commands: string | null;
    skills: string | null;
    connectors: boolean;
    autoTools: boolean;
    keychain: boolean;
    allowed: boolean;
    permissions: { id: string; label: string; chatOnly: boolean }[];
    grants: { id: string; label: string; host: string }[];
  };
  let previewState = $state<State | null>(null);
  let busy = $state(false);
  let failed = $state(false);
  $effect(() => {
    void revision;
    const controller = new AbortController();
    const allowed = fullText;
    fetch(
      '/api/agent-tools?preview&profiles' +
        (profile ? '&profile=' + encodeURIComponent(profile) : ''),
      { signal: controller.signal }
    )
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((value: State) => {
        if (!controller.signal.aborted) {
          previewState = { ...value, allowed: allowed && value.allowed };
          failed = false;
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) failed = true;
      });
    return () => controller.abort();
  });
  async function revokeCommands() {
    if (!previewState?.commands || busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', {
        toolProfile: previewState?.toolProfile ?? undefined,
        revokeCommands: previewState.commands
      });
      previewState.commands = null;
    } catch {
      toast('Could not clear command permissions. Check the selected AI profile.');
    } finally {
      busy = false;
    }
  }
  async function revokeSkills() {
    if (!previewState?.skills || busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', {
        toolProfile: previewState?.toolProfile ?? undefined,
        revokeSkills: previewState.skills
      });
      previewState.skills = null;
      previewState.commands = null;
    } catch {
      toast('Could not remove skill access. Check the selected AI profile.');
    } finally {
      busy = false;
    }
  }
  async function resetOthers() {
    if (!previewState || busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', { resetOthers: true });
      previewState.otherPreviews = false;
    } catch {
      toast('Could not reset permissions for other profiles.');
    } finally {
      busy = false;
    }
  }
  async function revoke(id: string) {
    if (!previewState || busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', {
        toolProfile: previewState?.toolProfile ?? undefined,
        revoke: id,
        driver: previewState.driver
      });
      previewState.permissions = previewState.permissions.filter((g) => g.id !== id);
      previewState.grants = previewState.grants.filter((g) => g.id !== id);
    } catch {
      toast('Could not remove the permission. Check your selected AI.');
    } finally {
      busy = false;
    }
  }
  async function changeAuto(on: boolean) {
    if (!previewState?.toolProfile || busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', {
        toolProfile: previewState.toolProfile,
        driver: previewState.driver,
        autoTools: on
      });
      previewState.autoTools = on;
    } catch {
      toast('Could not change Auto permissions. Check your profile and try again.');
    } finally {
      busy = false;
    }
  }
  async function changeProgram(program: Program) {
    if (busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', {
        toolProfile: previewState?.toolProfile ?? undefined,
        program: program.id,
        enableProgram: !program.enabled
      });
      toast(
        program.enabled
          ? 'Local server access removed.'
          : 'Local server enabled for this Claude profile.'
      );
    } catch {
      toast('Check your Claude profile and review the server again.');
    } finally {
      reviewing = '';
      busy = false;
      revision++;
    }
  }
  async function change(connectors: boolean, keychain = false) {
    if (!previewState || busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', {
        toolProfile: previewState?.toolProfile ?? undefined,
        connectors,
        keychain,
        driver: previewState.driver
      });
      reviewing = '';
      revision++;
      previewState = {
        ...previewState,
        connectors,
        keychain,
        autoTools: connectors && previewState.autoTools,
        permissions: connectors ? previewState.permissions : [],
        grants: connectors ? previewState.grants : []
      };
    } catch {
      previewState = { ...previewState };
      toast('Could not change connected tools. Check your AI and sharing settings.');
    } finally {
      busy = false;
    }
  }
</script>

{#if previewState && previewState.toolProfiles.length > 0}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Tool permissions for</div>
      <p class="text-content-muted text-small mt-0.5">
        Choosing a profile here keeps your primary AI unchanged.
      </p>
    </div>
    <Dropdown
      label="Tool permissions for"
      size="sm"
      options={previewState.toolProfiles}
      value={previewState.toolProfile ?? ''}
      disabled={busy}
      onchange={(id) => {
        reviewing = '';
        profile = id;
      }}
    />
  </div>
{/if}
{#if failed}
  <p class="text-small text-content-muted px-4 py-3">{READ_FAILED}</p>
{:else if profile && previewState?.toolProfile !== profile}
  <p class="text-small text-content-muted px-4 py-3">Checking permissions…</p>
{:else if previewState?.driver}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Use connected tools in chats</div>
      <p class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {previewState.driver === 'codex-app'
          ? 'Use Codex apps and supported HTTPS connections. Some connections that need Mac Keychain access may appear signed out.'
          : 'Use supported HTTPS servers from Claude Code. Review local servers individually below.'}
        Uuli asks before a service runs unless you’ve given permission in advance. Turning tools off clears
        saved service and window permissions.
        {#if !previewState.allowed}Allow your AI to read text for this profile first.{/if}
      </p>
    </div>
    {#key busy}<Toggle
        label="Use connected tools in chats"
        checked={previewState.connectors}
        disabled={busy || (!previewState.allowed && !previewState.connectors)}
        onchange={(on) => change(on)}
      />{/key}
  </div>
  {#if previewState.connectors}
    <div class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">Allow connected tools in Auto</div>
        <p class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          In Auto, this profile can use all connections you enable, including future ones, without
          asking. Tools can send messages, change records and delete data.
        </p>
      </div>
      {#key busy}<Toggle
          label="Allow connected tools in Auto"
          checked={previewState.autoTools}
          disabled={busy || (!previewState.allowed && !previewState.autoTools)}
          onchange={changeAuto}
        />{/key}
    </div>
    {#each previewState.programs ?? [] as program (program.id)}
      <div class="px-4 py-3">
        <div class="flex items-center gap-4">
          <div class="min-w-0 flex-1">
            <div class="text-body font-medium break-words">{program.name}</div>
            <p class="text-content-muted text-small mt-0.5">
              {!program.executable
                ? 'Changed or unavailable. Access paused.'
                : program.enabled
                  ? previewState.autoTools
                    ? 'Local server · Allowed in Auto'
                    : 'Local server · Ask before every call'
                  : 'Local server · Off'}
            </p>
          </div>
          {#if program.enabled}
            <button
              class="pressable text-small text-content-primary rounded-4"
              type="button"
              disabled={busy}
              onclick={() => changeProgram(program)}
            >
              Remove access
            </button>
          {:else}
            <button
              class="pressable text-small text-content-primary rounded-4"
              type="button"
              disabled={busy || !previewState.allowed}
              aria-expanded={reviewing === program.id}
              onclick={() => (reviewing = reviewing === program.id ? '' : program.id)}
            >
              {reviewing === program.id ? 'Cancel' : 'Review'}
            </button>
          {/if}
        </div>
        {#if reviewing === program.id && !program.enabled}
          <div class="text-small mt-2 space-y-2">
            <code class="block break-all">{program.executable}</code>
            {#if program.arguments || program.variables}
              <p>
                Check the {program.arguments} arguments and {program.variables} environment variables
                in this profile’s .claude.json before allowing access. Values stay hidden here.
              </p>
            {/if}
            <p>
              This program can start when you chat with this Claude profile. It runs as you and can
              access your files, sign-ins and network as soon as it starts. Only allow programs you
              trust.
            </p>
            <button
              class="pressable text-content-primary rounded-4 font-medium"
              type="button"
              disabled={busy}
              onclick={() => changeProgram(program)}
            >
              Allow this program
            </button>
          </div>
        {/if}
      </div>
    {/each}
    {#each previewState.permissions as grant (grant.id)}
      <div class="flex items-center gap-4 px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">{grant.label}</div>
          <p class="text-content-muted text-small mt-0.5">
            {grant.chatOnly ? 'Allowed in one chat' : 'Always allowed for this profile'}
          </p>
        </div>
        <button
          class="pressable text-small text-content-primary rounded-4"
          type="button"
          disabled={busy}
          onclick={() => void revoke(grant.id)}
        >
          Ask each time
        </button>
      </div>
    {/each}
    {#each previewState.grants as grant (grant.id)}
      <div class="flex items-center gap-4 px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">
            <Icon name="rocket" size={16} class="inline-block align-text-bottom" /> Always allow all
            {grant.label} tools
          </div>
          <p class="text-content-muted text-small mt-0.5 break-words">{grant.host}</p>
        </div>
        <button
          class="pressable text-small text-content-primary rounded-4"
          type="button"
          disabled={busy}
          onclick={() => void revoke(grant.id)}
        >
          Ask every time
        </button>
      </div>
    {/each}
  {/if}
  {#if previewState.driver === 'codex-app' && previewState.connectors}
    <div class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">Let Codex use the login Keychain</div>
        <p class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          Some connections, including Linear, need this to recognize your sign-in. During connected
          chats, the verified Codex app can read the entire login Keychain database file. This goes
          beyond Linear. Your Mac still controls access to individual passwords. Uuli does not read
          or copy the file.
        </p>
      </div>
      {#key busy}<Toggle
          label="Let Codex use the login Keychain"
          checked={previewState.keychain}
          disabled={busy || (!previewState.allowed && !previewState.keychain)}
          onchange={(on) => change(true, on)}
        />{/key}
    </div>
  {/if}
{:else if previewState?.available && previewState.cli === 'claude'}
  <p class="text-small text-content-muted px-4 py-3">
    Claude Code uses your existing sign-in. Chats are unavailable with an injected OAuth token.
  </p>
{/if}

{#if previewState?.available && (previewState.cli === 'claude' || previewState.cli === 'codex')}
  <div class="px-4 py-3">
    <div class="text-body font-medium">Installed skills</div>
    <p class="text-content-muted text-small mt-0.5 max-w-[34rem]">
      With full text and file access on, ask in chat to find or use a skill. Running a script also
      needs file changes turned on and a separate approval.
    </p>
  </div>
{/if}
{#if previewState?.skills}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">
        <Icon name="rocket" size={16} class="inline-block align-text-bottom" /> Always allow skills
      </div>
      <p class="text-content-muted text-small mt-0.5">
        This profile can find installed skills and read their instructions across chats.
      </p>
    </div>
    <button
      class="pressable text-accent-label text-small rounded-8 px-2 py-1 font-medium hover:underline"
      type="button"
      disabled={busy}
      onclick={revokeSkills}
    >
      Ask each time
    </button>
  </div>
{/if}
{#if previewState?.commands}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">
        <Icon name="rocket" size={16} class="inline-block align-text-bottom" /> Saved skill commands
      </div>
      <p class="text-content-muted text-small mt-0.5">
        This profile can repeat approved commands for the same request. Clear all command approvals
        for this profile here.
      </p>
    </div>
    <button
      class="pressable text-accent-label text-small rounded-8 px-2 py-1 font-medium hover:underline"
      type="button"
      disabled={busy}
      onclick={revokeCommands}
    >
      Ask each time
    </button>
  </div>
{/if}
{#if previewState?.otherPreviews}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Other AI profiles</div>
      <p class="text-content-muted text-small mt-0.5">
        Reset skill and tool permissions for all other profiles. This stops current requests.
      </p>
    </div>
    <button
      type="button"
      onclick={resetOthers}
      disabled={busy}
      class="pressable text-accent-label text-small rounded-8 px-2 py-1 font-medium hover:underline"
    >
      Reset permissions
    </button>
  </div>
{/if}

{#if legacy && previewState && (!previewState.driver || previewState.driver === 'claude-sdk')}
  <AgentTools save interactive={previewState.driver === 'claude-sdk'} />
{/if}
