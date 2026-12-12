<script lang="ts">
  import { fileWritePrerequisite, writeSwitch } from '#lib/capabilities.ts';
  import { READ_FAILED, send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';
  import { platform } from '#lib/platform.svelte.ts';

  /**
   * "Let Uuli change files when you ask": a chat may change, create, move and delete files in the
   * folders added here: what the user asked for in their own words at once, with Undo, anything
   * else waiting for Apply; in a repo, a work session started in the
   * chat lets changes apply as made and runs the repo's checks and commands in a box. On for a new
   * setup. On the access screen it reports the choice through `checked`; in Settings (`save`) it
   * saves at once and lists the folders. docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
   */
  let {
    checked = $bindable(true),
    readsOn = true,
    save = false,
    compact = false
  }: { checked?: boolean; readsOn?: boolean; save?: boolean; compact?: boolean } = $props();

  type Folder = { path: string; shown: string; kind: 'code' | 'everyday' };
  let failed = $state(false);
  let folders = $state<Folder[]>([]);
  let adding = $state('');
  let busy = $state(false);
  let refused = $state('');
  const w = $derived(platform.words);
  const permissionHelp = $derived(fileWritePrerequisite(readsOn, checked));

  async function load() {
    try {
      const r = await fetch('/api/live-writes');
      if (!r.ok) throw new Error(`live writes: ${r.status}`);
      const j = (await r.json()) as { on: boolean; folders: Folder[] };
      checked = j.on;
      folders = j.folders;
      failed = false;
    } catch {
      failed = true;
    }
  }

  $effect(() => {
    if (save) void load();
  });

  async function changed(on: boolean) {
    if (save && !(await runSave(() => send('/api/live-writes', 'POST', { on }), toast)))
      checked = !on;
  }

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (!adding.trim()) return;
    busy = true;
    refused = '';
    const r = await runSave(
      () =>
        send<{ ok: boolean; message?: string }>('/api/live-writes', 'POST', { add: adding.trim() }),
      toast
    );
    if (r?.value.ok) {
      adding = '';
      await load();
    } else if (r) refused = r.value.message ?? '';
    busy = false;
  }

  async function remove(path: string) {
    if (await runSave(() => send('/api/live-writes', 'POST', { remove: path }), toast))
      await load();
  }

  const MORE = $derived(
    `For example: "fix the typo in my notes" or, in a repo, "make the failing test pass". A change you ask for in your own words is made at once, with Undo, however large; one you did not ask for waits for your Apply, with the reason on its card. A work session in a repo lets Uuli change files as it goes, run the repo's checks and commands in a box with no internet, and commit when you say so. Everything is journaled with Undo, and nothing is ever deleted for good. What a chat changed is under each answer and in What Uuli changed, each with Undo.`
  );
</script>

{#if compact}
  <div class="bg-surface-inset/50 flex items-start justify-between gap-4 rounded-12 px-3 py-2">
    <div class="min-w-0">
      <div class="text-small font-semibold">{writeSwitch}</div>
      <div class="text-content-muted text-caption mt-0.5 max-w-[40rem]">
        In a chat, Uuli changes files in the folders you add: what you ask for at once, anything
        else after your Apply. It works in a repo you start a session in. Everything has Undo.
      </div>
    </div>
    <Toggle bind:checked label={writeSwitch} onchange={changed} />
  </div>
{:else}
  <div class="flex flex-col gap-2 px-4 py-3">
    <div class="flex items-center gap-4">
      <div class="min-w-0 flex-1">
        <div class="text-body flex items-center gap-1 font-medium">
          {writeSwitch}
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
          {#if failed}
            {READ_FAILED}
          {:else}
            A chat changes files in the folders below: what you ask for in your own words at once,
            with Undo, and anything else only after your Apply. It works in a repo you start a work
            session in from the chat.
            {permissionHelp}
          {/if}
        </div>
      </div>
      <Toggle bind:checked disabled={failed} label={writeSwitch} onchange={changed} />
    </div>
    {#if checked && !failed}
      <ul class="flex flex-col gap-1">
        {#each folders as f (f.path)}
          <li class="text-small flex items-center gap-2">
            <Icon name="folder" size={14} />
            <span class="min-w-0 flex-1 truncate">{f.shown}</span>
            <span class="text-content-muted text-caption">
              {f.kind === 'code' ? 'Code folder' : 'Everyday folder'}
            </span>
            <Button variant="quiet" size="sm" onclick={() => void remove(f.path)}>Remove</Button>
          </li>
        {/each}
      </ul>
      <form class="flex items-center gap-2" onsubmit={add}>
        <input
          class="field text-small h-8 min-w-0 flex-1 px-2"
          placeholder="A folder, such as ~/Documents/Notes"
          aria-label="A folder Uuli may change files in"
          bind:value={adding}
        />
        <Button variant="secondary" size="sm" type="submit" disabled={busy || !adding.trim()}>
          Add folder
        </Button>
      </form>
      {#if refused}<p class="text-content-muted text-caption" role="status">{refused}</p>{/if}
    {/if}
  </div>
{/if}
