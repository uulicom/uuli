<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { changeDiagnostics } from '#lib/settings/diagnostic-export.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import ActionCard from './ActionCard.svelte';
  import { claudeRecovery, type ClaudeStop } from './claude-recovery.ts';
  import type { Snippet } from 'svelte';
  import type { Trail } from './progress.ts';

  let {
    diagnostic,
    retry,
    reason,
    children
  }: {
    diagnostic: Trail['diagnostic'];
    retry?: () => void;
    reason?: ClaudeStop;
    children?: Snippet;
  } = $props();
  const notice = $derived(reason && claudeRecovery[reason]);
  let sharing = $state(false);
  let sent = $state(false);
  async function share() {
    if (!diagnostic || sharing || sent) return;
    sharing = true;
    try {
      const { queued } = await send<{ queued: boolean }>('/api/telemetry', 'POST', {
        reference: diagnostic.reference,
        request: diagnostic.request
      });
      sent = queued;
      message = queued
        ? 'Report queued. Your sharing preference hasn’t changed.'
        : 'Couldn’t queue this report. Check Diagnostics in Settings or export a local copy.';
    } catch {
      message = 'Couldn’t queue this report.';
    } finally {
      sharing = false;
    }
  }
  let saving = $state(false);
  let message = $state('');

  async function save() {
    if (!diagnostic || saving) return;
    saving = true;
    message = '';
    message = await changeDiagnostics({
      action: 'export',
      range: 'incident',
      request: diagnostic.request
    });
    saving = false;
  }

  let copying = $state(false);
  async function copy() {
    if (!diagnostic || copying) return;
    copying = true;
    try {
      await navigator.clipboard.writeText(diagnostic.reference);
      toast('Reference copied.');
    } catch {
      toast('Select the reference to copy it.');
    } finally {
      copying = false;
    }
  }
</script>

{#snippet details()}
  {#if diagnostic}
    <div class="text-small text-content-secondary flex flex-wrap items-center gap-1">
      Reference <code class="copyable font-semibold">{diagnostic.reference}</code>
      <Button
        variant="quiet"
        size="sm"
        aria-label="Copy reference"
        title="Copy reference"
        busy={copying}
        onclick={copy}
      >
        <Icon name="copy" size={14} />
      </Button>
    </div>
    <p class="text-small text-content-muted">
      The ZIP covers this request and app activity in the 5 minutes before the interruption and up
      to 30 seconds after. Uuli saves it in Downloads without chat text. Exporting keeps it local.
      Sending shares error codes, timings and device details with Uuli.
    </p>
  {/if}
  {#if message}<p class="text-small text-content-secondary copyable" role="status">
      {message}
    </p>{/if}
{/snippet}

<ActionCard
  icon="refresh"
  label="Interrupted"
  title={notice?.title ?? 'Uuli couldn’t finish this answer'}
  meta={notice?.help}
  tone={notice ? 'review' : 'neutral'}
>
  {#if !notice}{@render details()}{/if}
  {#if children || retry || (diagnostic && !notice)}
    <div class="action-footer {notice ? 'sm:ps-13.5' : ''}">
      {@render children?.()}
      {#if retry}<Button onclick={retry}>Try again</Button>{/if}
      {#if diagnostic && !notice}
        <Button variant="secondary" busy={saving} onclick={save}>Export diagnostics</Button>
        <Button variant="quiet" busy={sharing} disabled={sent} onclick={share}>
          {sent ? 'Report queued' : 'Send this error report'}
        </Button>
      {/if}
    </div>
  {/if}
  {#if notice && diagnostic}
    <details class="text-small text-content-muted border-t border-border-subtle pt-2">
      <summary class="cursor-pointer">Diagnostics</summary>
      <div class="mt-2 grid gap-2">
        {@render details()}
        <div>
          <Button variant="secondary" size="sm" busy={saving} onclick={save}>
            Export diagnostics
          </Button>
        </div>
      </div>
    </details>
  {/if}
</ActionCard>
