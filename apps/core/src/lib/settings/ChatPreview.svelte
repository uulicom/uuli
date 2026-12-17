<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import { send, READ_FAILED } from '#lib/api.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import AgentTools from './AgentTools.svelte';
  let { fullText, legacy }: { fullText: boolean; legacy: boolean } = $props();
  type State = {
    available: boolean;
    cli: string | null;
    driver: 'codex-app' | 'claude-sdk' | null;
    enabled: boolean;
    otherPreviews?: boolean;
    commands: string | null;
    skills: string | null;
    connectors: boolean;
    keychain: boolean;
    allowed: boolean;
    permissions: { id: string; label: string; chatOnly: boolean }[];
    grants: { id: string; label: string; host: string }[];
  };
  let previewState = $state<State | null>(null);
  let busy = $state(false);
  let failed = $state(false);
  $effect(() => {
    const controller = new AbortController();
    const allowed = fullText;
    fetch('/api/agent-tools?preview', { signal: controller.signal })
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
      await send('/api/agent-tools', 'POST', { revokeCommands: previewState.commands });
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
      await send('/api/agent-tools', 'POST', { revokeSkills: previewState.skills });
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
      await send('/api/agent-tools', 'POST', { revoke: id, driver: previewState.driver });
      previewState.permissions = previewState.permissions.filter((g) => g.id !== id);
      previewState.grants = previewState.grants.filter((g) => g.id !== id);
    } catch {
      toast('Could not remove the permission. Check your selected AI.');
    } finally {
      busy = false;
    }
  }
  async function change(preview: boolean, connectors: boolean, keychain = false) {
    if (!previewState || busy) return;
    busy = true;
    try {
      await send('/api/agent-tools', 'POST', {
        preview,
        connectors,
        keychain,
        driver: previewState.driver
      });
      previewState = {
        ...previewState,
        enabled: preview,
        connectors,
        keychain,
        permissions: connectors ? previewState.permissions : [],
        grants: connectors ? previewState.grants : []
      };
    } catch {
      previewState = { ...previewState };
      toast('Could not change interactive chats. Check your AI and sharing settings.');
    } finally {
      busy = false;
    }
  }
</script>

{#if failed}
  <p class="text-small text-content-muted px-4 py-3">{READ_FAILED}</p>
{:else if previewState?.driver}
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">Interactive chats</div>
      <p class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {#if previewState.driver === 'codex-app'}Use Codex App Server for chats.{:else}Use the
          Claude Agent SDK with your installed Claude Code. Usage counts against its configured
          account. API charges may apply.{/if}
        The enhanced connector lets your AI pause for approval. These settings stay with this profile
        when you switch AIs. Changing them stops current requests.
        {#if !previewState.allowed}Allow your AI to read text for this profile first.{/if}
      </p>
    </div>
    {#key busy}<Toggle
        label="Interactive chats"
        checked={previewState.enabled}
        disabled={busy || (!previewState.allowed && !previewState.enabled)}
        onchange={(on) => change(on, false)}
      />{/key}
  </div>
  {#if previewState.enabled}
    <div class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">Use connected tools in chats</div>
        <p class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          {previewState.driver === 'codex-app'
            ? 'Use Codex apps and supported HTTPS connections. Some connections that need Mac Keychain access may appear signed out.'
            : 'Use supported HTTPS servers from Claude Code. Local programs and servers with custom headers stay off.'}
          Uuli asks before a service runs unless you always allow it. Computer Use also needs file access
          and your approval for the app. Turning tools off clears saved service and window permissions.
        </p>
      </div>
      {#key busy}<Toggle
          label="Use connected tools in chats"
          checked={previewState.connectors}
          disabled={busy || (!previewState.allowed && !previewState.connectors)}
          onchange={(on) => change(true, on)}
        />{/key}
    </div>
    {#if previewState.connectors}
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
            Some connections, including Linear, need this to recognize your sign-in. During
            connected chats, the verified Codex app can read the entire login Keychain database
            file. This goes beyond Linear. Your Mac still controls access to individual passwords.
            Uuli does not read or copy the file.
          </p>
        </div>
        {#key busy}<Toggle
            label="Let Codex use the login Keychain"
            checked={previewState.keychain}
            disabled={busy || (!previewState.allowed && !previewState.keychain)}
            onchange={(on) => change(true, true, on)}
          />{/key}
      </div>
    {/if}
  {/if}
{:else if previewState?.available && previewState.cli === 'claude'}
  <p class="text-small text-content-muted px-4 py-3">
    Claude Code uses your existing sign-in. Interactive chats are unavailable with an injected OAuth
    token.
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
        Reset interactive chat, skill and tool permissions for all other profiles. This stops
        current requests.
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
