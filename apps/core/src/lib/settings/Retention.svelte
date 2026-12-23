<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { AGE_CHOICES, TEXT_SOURCES, type Limits, type TextSource } from '#lib/retention.ts';
  let source = $state<TextSource>('messages');
  // Keep every stored source manageable, including data from an imported profile.
  const labels = $derived(
    platform.os === 'win32'
      ? { ...TEXT_SOURCES, messages: platform.words.chats.name, mail: 'Imported mail' }
      : TEXT_SOURCES
  );
  let limits = $state<Limits>({});
  let days = $state(0);
  let typed = $state('');
  let pending = $state(false);
  let ready = $state(false);
  let busy = $state(false);
  let said = $state('');
  let confirming = $state(false);
  async function request(body?: object) {
    busy = true;
    said = '';
    try {
      const response = await fetch(
        '/api/retention',
        body
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body)
            }
          : {}
      );
      if (!response.ok) throw Error();
      const data = await response.json();
      limits = data.limits;
      pending = data.pending;
      days = limits[source] ?? 0;
      if (data.count !== undefined)
        said = data.count ? `Saved. Cleared ${data.count} old records.` : 'Saved.';
      ready = true;
      confirming = false;
      typed = '';
    } catch {
      said = 'Could not check your changes. Try again.';
    } finally {
      busy = false;
    }
  }
  $effect(() => {
    void request();
  });
</script>

<div id="retention" tabindex="-1" class="card flex flex-col gap-2 px-4 py-3">
  <div class="text-body font-medium">How long to keep source text</div>
  <p class="text-content-muted text-small max-w-[34rem]">
    Clear older passages, writing samples, day entries and message text now and daily. Dates come
    from the source when available. Summaries, titles, list items and chats can still contain words
    from the original.
  </p>
  <div class="flex flex-wrap items-center gap-2">
    <Dropdown
      label="Source"
      disabled={!ready || busy}
      value={source}
      options={Object.entries(labels).map(([value, label]) => ({ value, label }))}
      onchange={(value) => {
        source = value as TextSource;
        days = limits[source] ?? 0;
        confirming = false;
        said = '';
      }}
    />
    <Dropdown
      disabled={!ready || busy}
      label="Keep source text for"
      value={days}
      options={AGE_CHOICES.map((value) => ({
        value,
        label: value ? value + ' days' : 'Until I forget it'
      }))}
      onchange={(value) => {
        days = value;
        confirming = false;
        said = '';
      }}
    />
    {#if days !== (limits[source] ?? 0)}
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onclick={() => {
          if (days && !confirming) confirming = true;
          else void request({ action: 'limit', source, days, confirm: true });
        }}
      >
        {confirming ? 'Clear older text and save' : 'Save'}
      </Button>
    {/if}
  </div>
  {#if confirming}<p class="text-small">
      Older text from {labels[source]} will be removed from Uuli. This cannot be undone. Originals stay
      where they are.
    </p>{/if}
  <div class="text-small" role="status">{said}</div>
  {#if !ready && !busy}<Button variant="quiet" size="sm" onclick={() => request()}>
      Try again
    </Button>{/if}
</div>
<div id="reset" tabindex="-1" class="card flex flex-col gap-2 px-4 py-3">
  <div class="text-body font-medium">Clear local memory</div>
  <p class="text-content-muted text-small max-w-[34rem]">
    At the next start, {platform.os === 'linux' ? '' : 'delete face previews and '}clear the active
    database of chats, your list, learned information and setup choices. Collection stops. Privacy
    rules, time limits and the sharing record stay. Originals, exports, backups, {platform.words
      .keychain} items, logs, Undo files and provider copies stay too.
  </p>
  {#if pending}
    <p class="text-small" role="status">Scheduled. Quit and reopen Uuli to finish.</p>
    <Button variant="quiet" size="sm" disabled={busy} onclick={() => request({ action: 'cancel' })}>
      Cancel reset
    </Button>
  {:else if ready}
    <details>
      <summary class="text-small">Start over</summary>
      <label class="text-small">
        This cannot be undone. Type DELETE to confirm.
        <input autocomplete="off" bind:value={typed} disabled={busy} />
      </label>
      <Button
        variant="secondary"
        size="sm"
        disabled={busy || typed !== 'DELETE'}
        onclick={() => request({ action: 'reset', confirm: typed })}
      >
        Clear on next start
      </Button>
    </details>
  {/if}
</div>
