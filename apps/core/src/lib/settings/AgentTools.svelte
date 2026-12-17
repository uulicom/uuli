<script lang="ts">
  import { api, READ_FAILED } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';

  /**
   * Your AI's tools: whether chats and the list's Change box may use the MCP servers set up for the
   * chosen AI login. Off by default. Each tool asks the user once per chat before it runs; Codex
   * cannot stop to ask, so with Codex the switch does nothing and says so
   * (docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md). On the access screen it reports the choice through `onchange`;
   * in Settings (`save`) it saves at once.
   */
  let {
    cli,
    dir,
    checked = $bindable(false),
    save = false,
    interactive = false,
    compact = false
  }: {
    cli?: string;
    dir?: string;
    checked?: boolean;
    save?: boolean;
    interactive?: boolean;
    compact?: boolean;
  } = $props();

  let servers = $state<string[]>([]);
  let canAsk = $state(true);
  let failed = $state(false);

  $effect(() => {
    const q = cli ? `?cli=${encodeURIComponent(cli)}&dir=${encodeURIComponent(dir ?? '')}` : '';
    void fetch(`/api/agent-tools${q}`)
      .then((r) => {
        if (!r.ok) throw new Error(`agent tools: ${r.status}`);
        return r.json();
      })
      .then((j: { on: boolean; servers: string[]; canAsk?: boolean }) => {
        servers = j.servers;
        canAsk = j.canAsk !== false;
        if (save) checked = j.on;
        failed = false;
      })
      .catch(() => (failed = true));
  });

  /** In Settings the switch goes back when the core refuses it, so it never shows what is not saved. */
  async function changed(on: boolean) {
    if (save && !(await runSave(() => api.setAgentTools(on), toast))) checked = !on;
  }

  /** Said in place of the switch's reach when the AI cannot stop to ask. */
  const NEEDS_CLAUDE =
    'This setting is for standard Claude requests. On Mac, use Interactive chats for Codex tools.';

  const MORE =
    "Ask your AI to block time on your calendar, for example. Each tool asks you once in a chat before it first runs, showing exactly what it would send. Background work (the reveal, sorting your messages, drafts in other apps) never gets them. Interactive chats and Uuli's file tools follow their own switches.";
</script>

{#if compact}
  <!-- The first run's access screen: a box of its own, with the whole explanation. -->
  <div class="bg-surface-inset/50 flex items-start justify-between gap-4 rounded-12 px-3 py-2">
    <div class="min-w-0">
      <div class="text-small font-semibold">Let Uuli use this AI's tools</div>
      <div class="text-content-muted text-caption mt-0.5 max-w-[40rem]">
        {#if failed}
          {READ_FAILED}
        {:else if servers.length}
          Its connected tools: {servers.join(', ')}.
        {:else}
          This login has no connected tools (MCP servers) yet.
        {/if}
        {#if canAsk}
          With this on, a chat, Make something or a Change on your list can use them when you ask.
          Each tool asks you once in a chat before it first runs. Background work never gets them.
        {:else}
          {NEEDS_CLAUDE}
        {/if}
        Off, your AI uses none of its own tools; Uuli's own, to open and change files, follow their own
        switches.
      </div>
    </div>
    <Toggle
      bind:checked
      disabled={!canAsk}
      label="Let Uuli use this AI's tools"
      onchange={changed}
    />
  </div>
{:else}
  <!-- A row in Settings: the card around it is the page's. -->
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body flex items-center gap-1 font-medium">
        {interactive ? 'Claude tools for standard requests' : "Let Uuli use this AI's tools"}
        <button
          type="button"
          class="pressable text-content-muted hover:text-content-primary grid size-6 place-items-center rounded-6"
          aria-label="More about this: {MORE}"
          title={MORE}
        >
          <Icon name="info" size={14} />
        </button>
      </div>
      <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {#if canAsk}
          {#if interactive}This covers standard chats and changes to your list. When you enable
            interactive chats, those chats use their own tool permissions.{:else}A chat, Make
            something or a Change on your list can use them when you ask.{/if} Each tool asks you once
          in a chat before it first runs. Background work never does.
        {:else}
          {NEEDS_CLAUDE}
        {/if}
      </div>
      <div
        class="text-content-muted text-small mt-0.5 line-clamp-2 max-w-[34rem]"
        title={servers.join(', ')}
      >
        {#if failed}
          {READ_FAILED}
        {:else if servers.length}
          Connected: {servers.join(', ')}.
        {:else}
          This login has no connected tools (MCP servers) yet.
        {/if}
      </div>
    </div>
    <Toggle
      bind:checked
      disabled={failed || !canAsk}
      label={interactive ? 'Claude tools for standard requests' : "Let Uuli use this AI's tools"}
      onchange={changed}
    />
  </div>
{/if}
