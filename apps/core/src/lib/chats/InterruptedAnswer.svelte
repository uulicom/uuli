<script lang="ts">
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { changeDiagnostics } from '#lib/settings/diagnostic-export.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import ActionCard from './ActionCard.svelte';
  import type { Trail } from './progress.ts';

  let { diagnostic, retry }: { diagnostic: Trail['diagnostic']; retry?: () => void } = $props();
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

<ActionCard
  icon="refresh"
  label="Interrupted"
  title="Uuli couldn’t finish this answer"
  tone="neutral"
>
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
      to 30 seconds after. Uuli saves it in Downloads without chat text. Nothing is sent.
    </p>
  {/if}
  <div class="action-footer">
    {#if retry}<Button onclick={retry}>Try again</Button>{/if}
    {#if diagnostic}
      <Button variant="secondary" busy={saving} onclick={save}>Export diagnostics</Button>
    {/if}
  </div>
  {#if message}<p class="text-small text-content-secondary copyable" role="status">
      {message}
    </p>{/if}
</ActionCard>
