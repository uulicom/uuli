<script lang="ts">
  import { readSwitch } from '#lib/capabilities.ts';
  import { READ_FAILED, send } from '#lib/api.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { runSave } from '#lib/ui/undo.ts';
  import { platform } from '#lib/platform.svelte.ts';

  /**
   * "Let Uuli open files when you ask": a chat may read this Mac during the turn (folders, files,
   * a repo's history, the calendar and messages under their own switches) through Uuli's own read
   * tools. On for a new setup. On the access screen it reports the choice through `checked`; in
   * Settings (`save`) it saves at once and goes back when the core refuses.
   * docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md
   */
  let {
    checked = $bindable(true),
    save = false,
    compact = false
  }: { checked?: boolean; save?: boolean; compact?: boolean } = $props();

  let failed = $state(false);
  const w = $derived(platform.words);

  $effect(() => {
    if (!save) return;
    void fetch('/api/live-reads')
      .then((r) => {
        if (!r.ok) throw new Error(`live reads: ${r.status}`);
        return r.json();
      })
      .then((j: { on: boolean }) => {
        checked = j.on;
        failed = false;
      })
      .catch(() => (failed = true));
  });

  async function changed(on: boolean) {
    if (save && !(await runSave(() => send('/api/live-reads', 'POST', { on }), toast)))
      checked = !on;
  }

  const windows = $derived(platform.os === 'win32');
  const computerReads =
    "For one question, Uuli can open files in your home folder and folders you pick, read a repo's history, open your past sessions in other AI apps and search chat alerts you allowed. It can read a public web page you ask about without signing in.";
  const MORE = $derived(
    windows
      ? 'Uuli skips hidden settings, AppData, keys, passwords and its own data. It keeps the text of a web page you ask it to read and lists the address in What left this computer.'
      : `For example: "what does the README in my app folder say?" or "what's on my calendar next week?". Uuli never opens Mail's own folder (a chat searches the mail Uuli keeps, with Read my mail on), keys and passwords, hidden settings folders or its own data, and keeps nothing it opened this way but a web page's text. A page you ask about is read from its own site, once, with no login; its address is counted in What left this ${w.computer}, like what a chat opened.`
  );
</script>

{#if compact}
  <!-- The first run's access screen: a box of its own, with the whole explanation. -->
  <div class="bg-surface-inset/50 flex items-start justify-between gap-4 rounded-12 px-3 py-2">
    <div class="min-w-0">
      <div class="text-small font-semibold">{readSwitch}</div>
      <div class="text-content-muted text-caption mt-0.5 max-w-[40rem]">
        {#if windows}
          {computerReads} {MORE}
        {:else}
          In a chat, Uuli can open a file, list a folder, search your files, read a repo's history
          and read your calendar, messages and mail, on this {w.computer}, for that one question. A
          web page you ask about is read from its own site. Mail only with "Read my mail" on; never
          keys or passwords. Nothing it opens is kept but a page's text.
        {/if}
      </div>
    </div>
    <Toggle bind:checked label={readSwitch} onchange={changed} />
  </div>
{:else}
  <!-- A row in Settings: the card around it is the page's. -->
  <div class="flex items-center gap-4 px-4 py-3">
    <div class="min-w-0 flex-1">
      <div class="text-body flex items-center gap-1 font-medium">
        Let Uuli open files when you ask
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
        {:else if windows}
          {computerReads} With this off, Uuli uses what it already keeps.
        {:else}
          A chat can open files and folders in your home folder and the folders you picked, and read
          your calendar and messages, and your mail with Read my mail on, for the question you
          asked. It can also open your past sessions in other AI apps, such as Claude Code and
          Codex, with their replies, commands and output. A web page you ask about is read from its
          own site. Off, a chat answers only from what Uuli already keeps.
        {/if}
      </div>
    </div>
    <Toggle bind:checked disabled={failed} label={readSwitch} onchange={changed} />
  </div>
{/if}
