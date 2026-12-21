<script lang="ts">
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave, runUndo } from '#lib/ui/undo.ts';
  import { readAgain } from './store.svelte.ts';
  import { installs, type InstallCardView } from './installs.svelte.ts';

  /**
   * A tool the chat's AI asked to install: the package, its manager, where it comes from, why, and
   * the exact command. Install runs it on this click (with the page's one-time code); Uninstall is
   * its Undo. The output shows trimmed. docs/decisions/2026-12-07_uuli-installs-tools-with-a-yes.md
   */
  let {
    item,
    chat,
    latest = false
  }: { latest?: boolean; item: InstallCardView; chat: string } = $props();

  let busy = $state(false);
  let open = $state(false);

  const STATE: Record<InstallCardView['state'], string> = {
    waiting: 'Install a tool?',
    running: 'Installing',
    installed: 'Installed',
    there: 'Already on this Mac, so nothing was installed',
    failed: 'Did not install',
    missing: 'Its installer is not on this Mac',
    dismissed: 'Not now',
    uninstalling: 'Uninstalling',
    uninstalled: 'Uninstalled'
  };

  async function act(body: Record<string, unknown>, undo = false) {
    if (busy) return;
    busy = true;
    try {
      const run = () =>
        send<{ ok: boolean; message?: string }>(
          `/api/chats/${encodeURIComponent(chat)}/installs`,
          'POST',
          body
        );
      const r = undo ? await runUndo(run, toast) : await runSave(run, toast);
      if (r && !r.value.ok && r.value.message) toast(r.value.message);
      if (r?.value.ok && (body.dismiss || body.continue)) await readAgain(chat);
      await installs.load(chat);
    } finally {
      busy = false;
    }
  }

  const heading = $derived(
    `${item.state === 'waiting' ? 'Install ' : ''}${item.name}, a ${item.kind} from ${item.manager}`
  );
  const out = $derived(item.undo?.out ?? item.ran?.out ?? '');
  const ended = $derived(
    item.ran
      ? item.ran.timedOut
        ? `stopped at its 10 minute limit after ${item.ran.seconds} s`
        : `exit ${item.ran.code ?? 'none'} after ${item.ran.seconds} s`
      : ''
  );
</script>

<ActionCard
  busy={busy || item.state === 'running' || item.state === 'uninstalling'}
  icon="box"
  label={STATE[item.state]}
  title={heading}
  tone={item.state === 'installed'
    ? 'done'
    : item.state === 'failed'
      ? 'danger'
      : item.state === 'waiting'
        ? 'review'
        : 'neutral'}
>
  {#if item.why}<p class="text-small">{item.why}</p>{/if}
  <dl class="action-detail text-small grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
    <dt class="text-content-muted">Comes from</dt>
    <dd>{item.from}</dd>
    <dt class="text-content-muted">Command</dt>
    <dd><code class="bg-surface-inset rounded-4 px-1 break-all">{item.command}</code></dd>
    {#if item.size}
      <dt class="text-content-muted">Size</dt>
      <dd>{item.size}</dd>
    {/if}
    {#if ended}
      <dt class="text-content-muted">Ran</dt>
      <dd>
        {ended}{item.by === 'word' ? ', as you said installs are fine' : ''}
      </dd>
    {/if}
  </dl>
  {#if item.state === 'waiting'}
    <p class="text-content-muted text-caption">
      It runs as you, with the internet, for at most 10 minutes. The package's name goes to its
      registry, and the package's own install steps may run. Uninstall takes it back.
    </p>
  {/if}
  {#if item.missing}
    <p class="text-caption whitespace-pre-wrap">{item.missing}</p>
  {/if}
  {#if out}
    <button
      type="button"
      class="pressable text-content-muted hover:text-content-primary text-caption self-start rounded-4"
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      {open ? 'Hide what it printed' : 'Show what it printed'}
    </button>
    {#if open}
      <pre
        class="bg-surface-inset text-caption max-h-80 overflow-auto rounded-8 px-2 py-1.5 font-mono whitespace-pre-wrap">{out}</pre>
    {/if}
  {/if}
  {#if item.state === 'waiting' && item.code}
    <div class="action-footer">
      <Button
        size="sm"
        disabled={busy}
        onclick={() => void act({ install: item.id, code: item.code, continue: latest })}
      >
        {latest ? 'Install & continue' : 'Install'}
      </Button>
      {#if latest}
        <Button
          variant="quiet"
          size="sm"
          disabled={busy}
          onclick={() => void act({ install: item.id, code: item.code })}
        >
          Install only
        </Button>
      {/if}
      <Button
        variant="quiet"
        size="sm"
        disabled={busy}
        onclick={() => void act({ dismiss: item.id })}
      >
        Not now
      </Button>
    </div>
  {:else if item.state === 'installed'}
    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        class="pressable text-accent-label text-caption flex items-center gap-1 rounded-4 hover:underline"
        disabled={busy}
        title={item.undoCommand}
        onclick={() => void act({ uninstall: item.id }, true)}
      >
        <Icon name="undo" size={12} />
        Uninstall
      </button>
    </div>
  {/if}
</ActionCard>
