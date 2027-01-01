<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { get } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import { chatModes, faster, modes, type ChatMode, type ModeScope } from './models.ts';
  let {
    value,
    chat,
    locked,
    managedOnly = false,
    offerCount = 0,
    compact = false,
    active = false,
    style,
    provider,
    profile,
    onchange
  }: {
    value: ChatMode;
    chat?: string;
    locked: boolean;
    managedOnly?: boolean;
    /** Chat offers review modes without changing account-wide tool access. */
    offerCount?: number;
    compact?: boolean;
    active?: boolean;
    style: string;
    provider: string;
    profile: string;
    onchange: (value: ChatMode, scope?: ModeScope, autoDriver?: string) => void;
  } = $props();
  const uid = $props.id();
  let compare = $state<HTMLDialogElement>();
  // A floating menu would otherwise confine the confirmation to the menu bounds.
  function showReview(dialog: HTMLDialogElement) {
    dialog.showModal();
    return { destroy: () => dialog.close() };
  }
  type Tools = { toolProfile: string; driver: string; autoTools: boolean };
  let pending = $state<{ mode: ChatMode; scope: ModeScope; tools: Tools | null; optIn: boolean }>();
  let loading = $state(false);
  const commands = $derived(!managedOnly && platform.can('live-commands'));
  const choices = $derived(chatModes(commands, value));
  const linux = $derived(platform.os === 'linux');
  const detail: Record<ChatMode, string> = $derived({
    plan: 'Inspect files, search and propose next steps. No project edits, commands or app actions. Connected tools are limited to verified Linear lookups.',
    ask: 'Use your existing approvals. Review new requests as they come up. This is the default.',
    edits: linux
      ? 'Save ordinary project edits automatically, even after reading outside sources.'
      : 'Save ordinary project edits automatically, even after reading outside sources. Commands and downloads use your existing permissions.',
    approve: linux
      ? 'On Linux, this mode can save ordinary project edits automatically. Checks and commands are unavailable.'
      : 'Also run checks and commands in the checkout sandbox. Commands can change files. Choose downloads separately when starting work.',
    auto: linux
      ? 'Also read public pages and start a new isolated worktree for an approved project. Resuming one still asks.'
      : 'Also read public pages and allow package and Git downloads where enabled. Uuli can start a new isolated worktree. Resuming one still asks.'
  });
  async function select(mode: ChatMode) {
    if (locked || loading || mode === value) return;
    if (!faster(mode) && !active) return onchange(mode);
    loading = true;
    try {
      const [scope, tools] = await Promise.all([
        chat
          ? get<ModeScope>('/api/chat-models?scope=1&chat=' + encodeURIComponent(chat))
          : { downloads: false },
        mode === 'auto' && !managedOnly && !offerCount
          ? get<Tools | null>(
              '/api/agent-tools?autoTools&profile=' + encodeURIComponent(profile)
            ).catch(() => null)
          : null
      ]);
      pending = { mode, scope, tools: tools?.toolProfile === profile ? tools : null, optIn: false };
    } catch {
      toast('Couldn’t check this session. Try again.');
    } finally {
      loading = false;
    }
  }
</script>

{#if offerCount > 1}
  <Button variant="quiet" size="sm" disabled={locked || loading} onclick={() => select('auto')}>
    Set all to Auto
  </Button>
{:else}
  <div class="flex min-w-0 items-center {compact ? 'shrink-0 max-w-[46%]' : ''}">
    <Dropdown
      label="Chat mode"
      size="sm"
      class={style}
      disabled={locked || loading}
      options={compact
        ? choices.map((option) => ({
            ...option,
            label: option.value === 'ask' ? 'Ask' : option.label
          }))
        : choices}
      {value}
      onchange={select}
    />
    {#if !compact}
      <button
        type="button"
        class="pressable text-content-muted hover:text-accent-label hover:bg-surface-card-hover rounded-full grid size-7 place-items-center"
        title="Compare chat modes"
        aria-label="Compare chat modes"
        onclick={() => compare?.showModal()}
      >
        <Icon name="info" size={16} />
      </button>
    {/if}
  </div>
  <dialog
    bind:this={compare}
    aria-labelledby={uid}
    class="bg-surface-card text-content border-border-subtle rounded-16 m-auto w-[min(36rem,94vw)] max-h-[85dvh] overflow-y-auto border p-0 shadow-xl backdrop:bg-surface-window/70"
  >
    <header
      class="bg-surface-card sticky inset-bs-0 flex items-center justify-between px-5 pt-4 pb-2"
    >
      <h2 id={uid} class="text-body font-semibold">Chat modes</h2>
      <button
        type="button"
        aria-label="Close comparison"
        class="pressable text-content-muted hover:bg-surface-card-hover grid size-8 place-items-center rounded-full"
        onclick={() => compare?.close()}
      >
        <Icon name="x" size={17} />
      </button>
    </header>
    <p class="text-small text-content-secondary px-5 pb-3">
      {provider} · {managedOnly
        ? 'Uuli reviews tool requests from this agent. Choose Plan to keep the project read-only.'
        : commands
          ? 'Auto uses your provider’s automatic review when supported. Other modes use Uuli’s controls.'
          : 'Choose how Uuli handles requests. Work sessions and commands are unavailable on this computer.'}
    </p>
    <div class="mx-3 grid gap-1">
      {#each choices as mode (mode.value)}
        <section class="rounded-10 px-3 py-2 {value === mode.value ? 'bg-surface-card-hover' : ''}">
          <h3 class="text-small flex items-center justify-between font-semibold">
            {mode.label}
            {#if value === mode.value}<span class="text-caption text-accent-label">
                Selected
              </span>{/if}
          </h3>
          <p class="text-small text-content-secondary mt-1">
            {#if !commands && faster(mode.value)}
              Work sessions are unavailable on this computer. {#if mode.value === 'auto'}Auto can
                still allow public page reads.{/if}
              Choose Ask me to remove this shortcut.
            {:else}{detail[mode.value]}{/if}{#if mode.value === 'auto' && platform.macDesktop}{' '}
              In a trusted work session, you can let your provider run its own tools and review commands.
              Uuli can also check out a PR, run a local server and open the preview in your chosen browser.
              It can publish commits and merge when green on explicit request.{/if}
          </p>
        </section>
      {/each}
    </div>
    <p class="text-caption text-content-muted border-border-subtle mx-5 mt-3 border-t py-4">
      The mode stays with this chat and profile. Switching back removes mode shortcuts. Manual
      approvals still apply. Uuli’s tools keep their approval rules.{#if platform.macDesktop}
        With native tools, your provider can approve its own actions automatically, including edits,
        deletions and remote changes.{/if}
    </p>
  </dialog>
{/if}
{#if pending}
  {@const next = pending}
  <dialog
    use:showReview
    aria-label="Review permissions"
    class="m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 backdrop:bg-transparent"
    oncancel={() => (pending = undefined)}
  >
    <Confirm
      title={offerCount > 1
        ? 'Use Auto in all ' + offerCount + ' chats?'
        : 'Use ' + modes.find((m) => m.value === next.mode)?.label + ' in this chat?'}
      confirm="Use mode"
      wide={next.mode === 'auto'}
      contained
      danger={false}
      busy={locked}
      oncancel={() => (pending = undefined)}
      onconfirm={() => {
        onchange(next.mode, next.scope, next.optIn ? next.tools?.driver : undefined);
        pending = undefined;
      }}
    >
      <div class="text-small text-content-secondary grid gap-2 overflow-y-auto">
        <p class="text-content font-medium wrap-anywhere">
          {provider} · {next.scope.folder ??
            next.scope.project ??
            'Choose a checkout when work starts'}
        </p>
        {#if active && value === 'auto' && next.mode !== 'auto'}
          <p>
            Switching away from Auto will pause an active native turn so it stops acting without
            asking.
          </p>
        {/if}
        {#if faster(next.mode)}
          <p>
            Auto-save ordinary edits in the approved checkout, even after reading outside sources.{#if !linux && next.mode !== 'edits'}{' '}
              Sandboxed commands can also change files.{/if}
          </p>
          {#if next.mode === 'auto'}
            {#if next.scope.project}<p>
                {next.scope.direct
                  ? 'Your AI can work directly in this project. Changes affect the files you use.'
                  : 'Uuli can start a new isolated worktree for this project.'}
              </p>{/if}
            <p>
              Read public pages. Sites receive full addresses.{#if !linux}{' '}
                Use package and Git downloads when enabled.{/if}
            </p>
            {#if platform.macDesktop}<p>
                On request, Uuli can check out a PR, run it in the sandbox and open a browser
                preview with network access. Publishing commits and merging when green need an
                explicit request.
              </p>{/if}
          {/if}
          <p>Switch back to Ask me to remove these shortcuts.</p>
          {#if offerCount && next.mode === 'auto'}
            <p>
              Existing connected tool permissions apply. Where enabled, Auto can send messages, edit
              and delete data without asking. Review each AI in Settings → Sharing &amp; tools.
            </p>
          {/if}
          {#if next.mode === 'auto' && next.tools}
            <div class="border-border-subtle mt-1 flex items-start gap-3 border-t pt-3">
              <div class="min-w-0 flex-1">
                <p class="text-content font-medium">
                  {next.tools.autoTools
                    ? 'Connected tools allowed in Auto'
                    : 'Allow connected tools in Auto'}
                </p>
                <p id={uid + '-tools'} class="mt-1">
                  In all Auto chats, {provider} can send messages, edit and delete data without asking.
                  This includes connections you enable later.
                  {#if next.tools.autoTools}Manage in Settings → Sharing &amp; tools.{/if}
                </p>
              </div>
              {#if !next.tools.autoTools}
                <Toggle
                  label="Allow connected tools in Auto"
                  describedBy={uid + '-tools'}
                  checked={next.optIn}
                  onchange={(on) => (next.optIn = on)}
                />
              {/if}
            </div>
          {/if}
        {:else}
          <p>{detail[next.mode]} Mode shortcuts end now. Manual approvals stay in place.</p>
        {/if}
        {#if active}
          <p>
            Uuli checks the new permissions on the next tool call. Existing requests still need a
            response.{#if !linux}
              Native tools use the new mode on the next turn.{/if}
          </p>
        {/if}
      </div>
    </Confirm>
  </dialog>
{/if}
