<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { get } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import { chatModes, faster, modes, type ChatMode, type ModeScope } from './models.ts';
  let {
    value,
    chat,
    locked,
    managedOnly = false,
    active = false,
    style,
    provider,
    onchange
  }: {
    value: ChatMode;
    chat?: string;
    locked: boolean;
    managedOnly?: boolean;
    active?: boolean;
    style: string;
    provider: string;
    onchange: (value: ChatMode, scope?: ModeScope) => void;
  } = $props();
  const uid = $props.id();
  let compare: HTMLDialogElement;
  let pending = $state<{ mode: ChatMode; scope: ModeScope } | undefined>();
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
      const scope = chat
        ? await get<ModeScope>('/api/chat-models?scope=1&chat=' + encodeURIComponent(chat))
        : { downloads: false };
      pending = { mode, scope };
    } catch {
      toast('Couldn’t check this session. Try again.');
    } finally {
      loading = false;
    }
  }
</script>

<div class="flex items-center">
  <Dropdown
    label="Chat mode"
    size="sm"
    class={style}
    disabled={locked || loading}
    options={choices}
    {value}
    onchange={select}
  />
  <button
    type="button"
    class="pressable text-content-muted hover:text-accent-label hover:bg-surface-card-hover rounded-full grid size-7 place-items-center"
    title="Compare chat modes"
    aria-label="Compare chat modes"
    onclick={() => compare.showModal()}
  >
    <Icon name="info" size={16} />
  </button>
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
      onclick={() => compare.close()}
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
{#if pending}
  {@const next = pending}
  <Confirm
    title={'Use ' + modes.find((m) => m.value === next.mode)?.label + ' in this chat?'}
    confirm="Use mode"
    danger={false}
    busy={locked}
    oncancel={() => (pending = undefined)}
    onconfirm={() => {
      onchange(next.mode, next.scope);
      pending = undefined;
    }}
  >
    <div class="text-small text-content-secondary grid gap-2">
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
            Allow public page reads in this chat. Sites receive full addresses.{#if !linux}
              Allow package and Git downloads when enabled.{/if}
            {#if platform.macDesktop}When you ask, Uuli can check out a PR, run its code in the
              sandbox and open the preview in your browser without asking again. The page can make
              network requests. Uuli can publish commits and merge when green on explicit request.{/if}
          </p>
        {/if}
        <p>Switch back to Ask me to remove these shortcuts.</p>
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
{/if}
