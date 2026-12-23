<script lang="ts">
  import { onMount } from 'svelte';
  import type { WatchChange } from '#lib/api.ts';
  import { refreshWatch, setWatch, watch } from '#lib/shell/watch.svelte.ts';
  import Icon from '#lib/ui/Icon.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Unavailable from '#lib/ui/Unavailable.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import {
    MAIL_ATTACHMENTS_READS,
    mailRowText,
    messagesRowText,
    readsHere,
    SWITCHES
  } from '#lib/switches.ts';
  import { readWhen } from './read-label.ts';
  import {
    answerTitles,
    asksForTitles,
    readTitles,
    titles,
    whereTitlesGo
  } from './window-titles.svelte.ts';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  /** Noting your day: on or off, and whether your AI may sort what Uuli flags. */
  let { sources = false }: { sources?: boolean } = $props();
  onMount(refreshWatch);
  // Window titles have their own switch where no system step asks first.
  onMount(() => {
    if (!sources) void readTitles();
  });
  const v = $derived(watch.view);

  /** What each switch shows: what is saved, or a press at once. A refused press goes back. */
  const shown = $state({
    on: false,
    messages: false,
    calendar: false,
    mail: false,
    aiSort: false
  });
  $effect(() => {
    shown.on = !!v?.on;
    // A switch that cannot work on this computer is never shown on.
    shown.messages = !!v?.messages && platform.can('messages');
    shown.calendar = !!v?.calendar && platform.can('calendar');
    shown.mail = !!v?.mail && platform.can('mail');
    shown.aiSort = !!v?.aiSort;
  });
  async function flip(key: keyof typeof shown, on: boolean, change: WatchChange) {
    if (!(await setWatch(change))) shown[key] = !on;
    // Mail off turns Read attachments off with it.
    if (key === 'mail') void loadAttachments();
  }

  /** "Read attachments", under Mail: its own yes, off until turned on, and only with Mail. */
  let attachments = $state(false);
  async function loadAttachments() {
    try {
      const r = await fetch('/api/mail-attachments');
      if (r.ok) attachments = ((await r.json()) as { on: boolean }).on;
    } catch {
      // The core is restarting; the row shows off until the next read.
    }
  }
  onMount(() => {
    if (sources && platform.can('mail')) void loadAttachments();
  });
  async function flipAttachments(on: boolean) {
    try {
      const r = await fetch('/api/mail-attachments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on })
      });
      attachments = r.ok ? ((await r.json()) as { on: boolean }).on : !on;
    } catch {
      attachments = !on;
    }
  }

  const SORT_MORE = $derived(
    `Your AI says which item on your list each new line is about, or that it is a new one, and words each as a job. Uuli checks what comes back on this ${w.computer}.`
  );
</script>

<div class="card divide-border-subtle divide-y">
  {#if !v}<div class="text-small p-4">Checking your day…</div>{:else if !sources}
    <div id="track" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">Note my day</div>
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          {v?.lastSweep ? `Last looked ${readWhen(v.lastSweep, new Date())}.` : 'Not started yet.'}
          {#if v.daySource === 'none'}
            <a class="text-accent-label underline" href="/settings#choices">Choose sources</a>
            to note app time, site visits, Claude Code projects or changes in selected folders.
          {:else}
            {#if platform.os === 'linux'}Uuli checks the sources you allow while it’s open.
              {#if v.daySource === 'apps'}Some apps can’t report when they’re in front.{/if}
            {/if} Take a breather from the sidebar any time.
          {/if}
        </div>
      </div>
      <Toggle
        bind:checked={shown.on}
        label="Note my day"
        disabled={v.daySource === 'none' && !v.on}
        onchange={(on: boolean) => flip('on', on, { action: on ? 'on' : 'off' })}
      />
    </div>
    {#if asksForTitles()}
      <div id="window-titles" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">Note window titles</div>
          <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
            {#if platform.os === 'linux'}
              {#if v.daySource !== 'apps'}
                Choose <a class="text-accent-label underline" href="/settings#source-apps">
                  Installed apps
                </a> to include app activity.
              {:else if !v.on}
                Turn on Note my day to include app activity.
              {:else}
                Only when an app reports its active window.
              {/if}
              Browser titles also need Sites you visit and Searches and pages.
            {:else}The page, file or folder in front, not only the app.{/if}
            {whereTitlesGo(w.computer)}
          </div>
        </div>
        <Toggle bind:checked={titles.on} label="Note window titles" onchange={answerTitles} />
      </div>
    {/if}
    {#if platform.can('messages') || platform.can('mail')}<div
        id="sort"
        tabindex="-1"
        class="flex items-center gap-4 px-4 py-3"
      >
        <div class="min-w-0 flex-1">
          <div class="text-body flex items-center gap-1 font-medium">
            Let my AI sort what Uuli flags
            <button
              type="button"
              class="pressable text-content-muted hover:text-content-primary grid size-6 place-items-center rounded-6"
              aria-label="More about this: {SORT_MORE}"
              title={SORT_MORE}
            >
              <Icon name="info" size={14} />
            </button>
          </div>
          <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
            On to start. Every new line from the last day in the chats and mail Uuli reads, the two
            before each, and the titles of your open items go to your own AI, each call listed in
            What left this {w.computer}. Off, a reader on this {w.computer} finds asks, promises and changed
            plans with the multilingual model and nothing with the English one, and you pick each date.
          </div>
        </div>
        <Toggle
          bind:checked={shown.aiSort}
          label="Let my AI sort what Uuli flags"
          onchange={(on: boolean) => flip('aiSort', on, { aiSort: on })}
        />
      </div>
    {/if}
  {:else}
    <div id="messages" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">{w.chats.read}</div>
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          {platform.can('messages') ? messagesRowText(w) : w.chats.reads}
        </div>
        <Unavailable feature="messages" />
      </div>
      <Toggle
        bind:checked={shown.messages}
        disabled={!platform.can('messages')}
        label={w.chats.read}
        onchange={(on: boolean) => flip('messages', on, { messages: on })}
      />
    </div>
    <div id="calendar" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">Read my calendar</div>
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          {platform.os === 'linux'
            ? 'Appointments and upcoming events.'
            : readsHere(SWITCHES.calendar, w)}
        </div>
        <Unavailable feature="calendar" />
      </div>
      <Toggle
        bind:checked={shown.calendar}
        disabled={!platform.can('calendar')}
        label="Read my calendar"
        onchange={(on: boolean) => flip('calendar', on, { calendar: on })}
      />
    </div>
    <div id="mail" tabindex="-1" class="flex items-center gap-4 px-4 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-body font-medium">Read my mail</div>
        <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
          {platform.os === 'linux' ? 'Mail messages and attachments.' : mailRowText}
        </div>
        <Unavailable feature="mail" />
      </div>
      <Toggle
        bind:checked={shown.mail}
        disabled={!platform.can('mail')}
        label="Read my mail"
        onchange={(on: boolean) => flip('mail', on, { mail: on })}
      />
    </div>
    {#if platform.can('mail')}
      <div id="attachments" tabindex="-1" class="flex items-center gap-4 py-3 ps-8 pe-4">
        <div class="min-w-0 flex-1">
          <div class="text-body font-medium">Read attachments</div>
          <div class="text-content-muted text-small mt-0.5 max-w-[34rem]">
            {MAIL_ATTACHMENTS_READS}
          </div>
        </div>
        <Toggle
          bind:checked={attachments}
          disabled={!shown.mail}
          label="Read attachments"
          onchange={flipAttachments}
        />
      </div>
    {/if}
  {/if}
</div>
