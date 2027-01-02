<script lang="ts">
  import { send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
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
  let showDetails = $state(false);
  let revision = 0;
  const folders = $derived(view?.folders.filter((f) => f.kind === 'everyday') ?? []);
  function choices(folder: Folder, shortcuts: boolean) {
    const options: { value: Mode | 'shortcuts'; label: string; disabled?: boolean }[] = [];
    if (!folder.mode && shortcuts)
      options.push({ value: 'shortcuts', label: 'Direct requests only', disabled: true });
    options.push({ value: 'ask', label: 'Ask every time' });
    if (chat && !folder.global) options.push({ value: 'chat', label: 'Allow for this chat' });
    options.push({ value: 'always', label: '🚀 Always allow in all chats' });
    return options;
  }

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

<section class="card @container min-w-0 px-4 py-3 text-small" aria-label="Automatic file saving">
  <header class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
    <h3 class="font-display text-body font-bold">Automatic file saving</h3>
    {#if busy}<span role="status">Saving…</span>{/if}
    {#if chat}
      <a
        class="text-accent-label inline-flex items-center gap-1.5 rounded-4 font-medium hover:underline"
        href="/settings#write"
      >
        <Icon name="settings" size={15} />Settings
      </a>
    {/if}
  </header>
  {#if failed}
    <p class="mt-2" role="alert">Couldn’t load file permissions.</p>
    <Button size="sm" variant="quiet" onclick={() => void load()}>Try again</Button>
  {:else if !view}
    <p class="mt-2" role="status">Loading file permissions…</p>
  {:else if !view.on || !view.reads || !folders.length}
    <p class="text-content-secondary mt-1">
      Turn on file reading and writing and choose an everyday folder in Settings.
    </p>
  {:else}
    {const shortcuts = $derived(view.create || view.edit)}
    <p class="text-content-secondary mt-1">
      Choose where Uuli can create and edit documents and web pages without asking.
    </p>
    {#if !chat}
      <p class="text-caption text-content-muted mt-1">
        Changing a folder’s default resets its chat choices and overrides direct request shortcuts.
      </p>
    {/if}
    <ul class="divide-border-subtle my-2 divide-y">
      {#each folders as f (f.path)}
        {const allowed = $derived(f.mode === 'chat' || f.mode === 'always')}
        <li class="flex flex-col gap-1.5 py-2">
          <div class="flex min-w-0 flex-col gap-2 @sm:flex-row @sm:items-center">
            <span class="flex min-w-0 flex-1 items-center gap-2 font-medium" title={f.shown}>
              <Icon
                name="folder"
                size={17}
                class={allowed ? 'text-accent-label' : 'text-content-muted'}
              />
              <span class="wrap-anywhere">
                {f.shown.replace(/^~\/(Documents|Desktop|Downloads)$/, '$1')}
              </span>
            </span>
            <Dropdown
              label={'Automatic saving in ' + f.shown}
              options={choices(f, shortcuts)}
              value={f.mode ?? (shortcuts ? 'shortcuts' : 'ask')}
              disabled={busy}
              class="w-full @sm:w-56 {allowed
                ? 'bg-accent-surface border-accent-line text-accent-label font-medium'
                : ''}"
              onchange={(mode) => {
                if (mode !== 'shortcuts') void save(f.path, mode);
              }}
            />
          </div>
          {#if !chat && f.overrides}
            <Button
              variant="quiet"
              size="sm"
              class="self-end"
              aria-label={'Reset all chats to Ask for ' + f.shown}
              disabled={busy}
              onclick={() => void save(f.path, 'ask')}
            >
              Reset all chats to Ask
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
    <div class="text-caption text-content-secondary">
      <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p>Messages and websites can influence edits. Use a dedicated folder when possible.</p>
        <button
          type="button"
          class="text-accent-label pressable inline-flex items-center gap-1 rounded-4 font-medium hover:underline"
          aria-expanded={showDetails}
          onclick={() => (showDetails = !showDetails)}
        >
          How it works <Icon
            name="chevron-down"
            size={13}
            class={showDetails ? 'rotate-180' : ''}
          />
        </button>
      </div>
      {#if showDetails}
        <p class="mt-1.5">
          {#if chat}
            Ask every time applies to this chat. Always allow sets the default for all chats. To
            turn it off everywhere, open Settings.
          {/if}
          Pending edits, moves, deletions and sensitive files still need review. You can undo saved changes
          in chat.
        </p>
      {/if}
    </div>
  {/if}
</section>
