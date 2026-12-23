<script module lang="ts">
  import { platform } from '#lib/platform.svelte.ts';

  declare const __UULI_VERSION__: string;
  const version = __UULI_VERSION__;
  const beta = version.startsWith('0.') || version.includes('-beta');
</script>

<div
  class="text-caption text-content-secondary flex shrink-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-1 py-1"
  data-build-label
>
  <span class="font-semibold">Uuli</span>
  <span>{platform.words.system}</span>
  <span
    class="bg-accent-surface text-accent-label rounded-full px-2 py-0.5 font-medium tabular-nums"
  >
    {beta ? `Beta (${version})` : version}
  </span>
</div>
