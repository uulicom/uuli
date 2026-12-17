<script lang="ts">
  import { send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import Button from '#lib/ui/Button.svelte';

  let { chat }: { chat?: string } = $props();
  type Mode = 'ask' | 'chat' | 'always';
  type Folder = {
    path: string;
    shown: string;
    kind: string;
    mode: Mode | null;
    overrides: number;
    global: boolean;
  };
  type View = { on: boolean; reads: boolean; create: boolean; edit: boolean; folders: Folder[] };
  let view = $state<View>();
  let busy = $state(false);
  let failed = $state(false);
  let revision = 0;
  const folders = $derived(view?.folders.filter((f) => f.kind === 'everyday') ?? []);
  async function load() {
    const current = ++revision;
    try {
      const response = await fetch(
        '/api/live-writes' + (chat ? '?chat=' + encodeURIComponent(chat) : '')
      );
      if (!response.ok) throw new Error();
      const data = (await response.json()) as View;
      if (current === revision) {
        view = data;
        failed = false;
      }
    } catch {
      if (current === revision) failed = true;
    }
  }
  $effect(() => {
    void load();
  });
  async function save(folder: string, saving: Mode) {
    busy = true;
    const saved = await runSave(
      () => send('/api/live-writes', 'POST', { folder, saving, chat }),
      toast
    );
    await load();
    if (saved)
      toast(
        saving === 'always'
          ? 'Automatic saving enabled for all chats.'
          : saving === 'chat'
            ? 'Automatic saving enabled for this chat.'
            : chat
              ? 'This chat will ask before saving.'
              : 'All chats will ask before saving.'
      );
    busy = false;
  }
</script>

<div class="bg-surface-inset/50 flex flex-col gap-2 rounded-12 px-3 py-2 text-small">
  <div class="font-medium">Automatic file saving</div>
  {#if failed}
    <p role="alert">Couldn’t load file permissions.</p>
    <Button size="sm" variant="quiet" onclick={() => void load()}>Try again</Button>
  {:else if !view}
    <p role="status">Loading file permissions…</p>
  {:else if !view.on || !view.reads || !folders.length}
    <p>
      Enable file reading and writing and choose an everyday folder in
      <a class="text-accent-label underline" href="/settings#write">Settings</a>.
    </p>
  {:else}
    <p class="text-content-secondary text-caption">
      Allow requested documents and web pages to be created and edited in these folders, even after
      reading messages or websites. Untrusted content could influence edits. Choose a dedicated
      folder when possible. Moves, deletions and sensitive files still need review. Undo is
      available in chat.
    </p>
    {#each folders as f (f.path)}
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="min-w-0 flex-1 break-words" title={f.shown}>{f.shown}</span>
        <select
          class="field text-small max-w-full py-1"
          aria-label={'Automatic saving in ' + f.shown}
          value={f.mode ?? (view.create || view.edit ? 'shortcuts' : 'ask')}
          disabled={busy}
          onchange={(e) => void save(f.path, e.currentTarget.value as Mode)}
        >
          {#if !f.mode && (view.create || view.edit)}<option disabled value="shortcuts">
              Direct requests only
            </option>{/if}
          <option value="ask">Ask every time</option>
          {#if chat && !f.global}<option value="chat">Allow for this chat</option>{/if}
          <option value="always">🚀 Always allow in all chats</option>
        </select>
        {#if !chat && f.overrides}
          <Button
            variant="quiet"
            size="sm"
            disabled={busy}
            onclick={() => void save(f.path, 'ask')}
          >
            Reset all chats to Ask
          </Button>
        {/if}
      </div>
    {/each}
    <p class="text-caption text-content-muted">
      {#if chat}Ask applies to this chat. Always allow sets the default for all chats. To turn it
        off everywhere, use <a class="text-accent-label underline" href="/settings#write">
          Settings
        </a>.
      {:else}Folder choices override direct request shortcuts. Changing a default resets individual
        chat choices for that folder.{/if}
      Changes affect future writes. Pending edits still need review.
    </p>
  {/if}
</div>
