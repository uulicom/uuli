<script lang="ts">
  import { installSwitch } from '#lib/capabilities.ts';
  import { dateWords, dayOf } from '@uuli/contract';
  import { READ_FAILED, send } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave, runUndo } from '#lib/ui/undo.ts';

  /**
   * "Let Uuli install tools when you say yes", under the write switch: a chat may ask to install a
   * tool through Homebrew, npm, pipx, pip or uv, and a work session's package commands may download
   * packages, each only on the user's click. Off until they turn it on. Below it, "Tools Uuli
   * installed", each with Uninstall. docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md
   */
  type Tool = {
    id: string;
    name: string;
    manager: string;
    installed?: string;
    undoCommand: string;
  };
  let checked = $state(false);
  let writes = $state(false);
  let failed = $state(false);
  let tools = $state<Tool[]>([]);
  let busy = $state('');

  async function load() {
    try {
      const r = await fetch('/api/installs');
      if (!r.ok) throw new Error(`installs: ${r.status}`);
      const j = (await r.json()) as { on: boolean; writes: boolean; tools: Tool[] };
      checked = j.on;
      writes = j.writes;
      tools = j.tools;
      failed = false;
    } catch {
      failed = true;
    }
  }

  $effect(() => {
    void load();
  });

  async function changed(on: boolean) {
    if (!(await runSave(() => send('/api/installs', 'POST', { on }), toast))) checked = !on;
  }

  async function remove(t: Tool) {
    busy = t.id;
    const r = await runUndo(
      () => send<{ ok: boolean; message?: string }>('/api/installs', 'POST', { uninstall: t.id }),
      toast
    );
    if (r && !r.value.ok && r.value.message) toast(r.value.message);
    await load();
    busy = '';
  }

  const day = (iso?: string) => (iso ? dateWords(dayOf(new Date(iso))) : '');
</script>

<div class="flex flex-col gap-2 px-4 py-3">
  <div class="flex items-center gap-4">
    <div class="min-w-0 flex-1">
      <div class="text-body font-medium">{installSwitch}</div>
      <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
        {#if failed}
          {READ_FAILED}
        {:else}
          Off until you turn it on. When a job needs a tool, a chat shows an Install card: the
          package, where it comes from and the exact command. It installs only when you press
          Install, never on words in the chat, because a package's install script runs as you.
          Uninstall removes the tool. In a work session, "Allow downloads" lets npm install and the
          like fetch packages.{writes ? '' : ' Needs "Let Uuli change files when you ask".'}
        {/if}
      </div>
    </div>
    <Toggle bind:checked disabled={failed} label={installSwitch} onchange={changed} />
  </div>
  {#if tools.length}
    <div class="text-small font-medium">Tools Uuli installed</div>
    <ul class="flex flex-col gap-1">
      {#each tools as t (t.id)}
        <li class="text-small flex items-center gap-2">
          <Icon name="box" size={14} />
          <span class="min-w-0 flex-1 truncate">{t.name}</span>
          <span class="text-content-muted text-caption">{t.manager}, {day(t.installed)}</span>
          <button
            type="button"
            class="pressable text-accent-label text-caption flex items-center gap-1 rounded-4 hover:underline"
            disabled={!!busy}
            title={t.undoCommand}
            onclick={() => void remove(t)}
          >
            <Icon name="undo" size={12} />
            {busy === t.id ? 'Uninstalling' : 'Uninstall'}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
