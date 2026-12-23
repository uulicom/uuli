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

  const MORE = $derived(
    platform.os === 'linux'
      ? 'For example, ask what a project README says. Uuli skips keys, passwords, hidden settings folders and its own data. A page you ask about is read from its site without signing in. Its address appears in What left this computer.'
      : `For example: "what does the README in my app folder say?" or "what's on my calendar next week?". Uuli never opens Mail's own folder (a chat searches the mail Uuli keeps, with Read my mail on), keys and passwords, hidden settings folders or its own data, and keeps nothing it opened this way but a web page's text. A page you ask about is read from its own site, once, with no login; its address is counted in What left this ${w.computer}, like what a chat opened.`
  );
</script>

{#if compact}
  <!-- The first run's access screen: a box of its own, with the whole explanation. -->
  <div class="bg-surface-inset/50 flex items-start justify-between gap-4 rounded-12 px-3 py-2">
    <div class="min-w-0">
      <div class="text-small font-semibold">{readSwitch}</div>
      <div class="text-content-muted text-caption mt-0.5 max-w-[40rem]">
        {#if platform.os === 'linux'}For one question, Uuli can open or search files, list folders
          and read a project’s history. Uuli skips keys and passwords. A page you ask about is
          fetched from the site and its text is kept.{:else}In a chat, Uuli can open a file, list a
          folder, search your files, read a repo's history and read your calendar, messages and
          mail, on this {w.computer}, for that one question. A web page you ask about is read from
          its own site. Mail only with "Read my mail" on; never keys or passwords. Nothing it opens
          is kept but a page's text.{/if}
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
        {:else if platform.os === 'linux'}
          A chat can read files and folders in your home and the folders you pick for the question
          you ask. A web page you ask about is read from its site. Turn this off to use only what
          Uuli already keeps.
        {:else}
          A chat can open files and folders in your home folder and the folders you picked, and read
          your calendar and messages, and your mail with Read my mail on, for the question you
          asked. A web page you ask about is read from its own site. Off, a chat answers only from
          what Uuli already keeps.
        {/if}
      </div>
    </div>
    <Toggle bind:checked disabled={failed} label={readSwitch} onchange={changed} />
  </div>
{/if}
