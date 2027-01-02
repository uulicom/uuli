<script lang="ts">
  import { onDestroy } from 'svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';

  let { command }: { command: string } = $props();
  let feedback = $state<'copied' | 'failed'>();
  let reset: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(reset));

  async function copy() {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(command);
      feedback = 'copied';
      reset = setTimeout(() => (feedback = undefined), 2200);
    } catch {
      feedback = 'failed';
    }
  }
</script>

<div class="my-2 w-full min-w-0 text-start text-small text-content-secondary">
  <p>Run this in {platform.os === 'win32' ? 'PowerShell' : 'Terminal'}, then try again.</p>
  <div
    class="mt-1.5 flex items-center gap-2 rounded-10 border border-border-subtle bg-surface-well py-1.5 ps-3 pe-1.5"
  >
    <Icon name="terminal" size={16} />
    <code dir="ltr" class="min-w-0 flex-1 select-text font-mono text-content-primary wrap-anywhere">
      {command}
    </code>
    <Button size="sm" variant="quiet" aria-label="Copy sign-in command" onclick={copy}>
      <Icon name={feedback === 'copied' ? 'check' : 'copy'} size={14} />
      {feedback === 'copied' ? 'Copied' : 'Copy'}
    </Button>
  </div>
  <span role="status" class={{ 'sr-only': feedback !== 'failed' }}>
    {feedback === 'failed'
      ? 'Couldn’t copy. Select the command and copy it manually.'
      : feedback === 'copied'
        ? 'Command copied.'
        : ''}
  </span>
</div>
