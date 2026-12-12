<script lang="ts">
  import type { SourceKind } from '@uuli/contract';

  /**
   * One small line drawing per source, so a receipt says where it came from
   * before a word is read. Decorative: the source's name is always beside it
   * as text, so the drawing is hidden from a screen reader.
   */
  let { source, size = 20 }: { source: SourceKind; size?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if source === 'messages'}
    <path
      d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V16.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5Z"
    />
  {:else if source === 'calendar'}
    <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
    <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
  {:else if source === 'apps'}
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.8" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8" />
  {:else if source === 'system'}
    <rect x="5" y="5" width="14" height="10" rx="1.8" />
    <path d="M2.5 18.5h19" />
  {:else if source === 'tools'}
    <rect x="3.5" y="5" width="17" height="14" rx="2.4" />
    <path d="m7.5 10 3 2.5-3 2.5M13 15h3.5" />
  {:else if source === 'git'}
    <circle cx="7" cy="6" r="2.2" />
    <circle cx="7" cy="18" r="2.2" />
    <circle cx="17" cy="8.5" r="2.2" />
    <path d="M7 8.2v7.6M17 10.7c0 3.3-3.4 3.6-7.6 4.6" />
  {:else if source === 'agents'}
    <path
      d="M10 4.5c.5 3.6 1.9 5 5.5 5.5-3.6.5-5 1.9-5.5 5.5-.5-3.6-1.9-5-5.5-5.5 3.6-.5 5-1.9 5.5-5.5Z"
    />
    <path
      d="M18 14.5c.25 1.7.8 2.25 2.5 2.5-1.7.25-2.25.8-2.5 2.5-.25-1.7-.8-2.25-2.5-2.5 1.7-.25 2.25-.8 2.5-2.5Z"
    />
  {:else if source === 'browser'}
    <circle cx="12" cy="12" r="8.5" />
    <path
      d="M3.5 12h17M12 3.5c2.6 2.3 3.8 5.1 3.8 8.5s-1.2 6.2-3.8 8.5c-2.6-2.3-3.8-5.1-3.8-8.5s1.2-6.2 3.8-8.5Z"
    />
  {:else if source === 'files'}
    <path d="M6.5 3.5h7l4.5 4.5v10.5a2 2 0 0 1-2 2h-9.5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z" />
    <path d="M13.5 3.5v4.5h4.5M8.5 13h7M8.5 16.5h4.5" />
  {:else if source === 'screenshots'}
    <path
      d="M4 8.5v-2.5a2 2 0 0 1 2-2h2.5M15.5 4h2.5a2 2 0 0 1 2 2v2.5M20 15.5v2.5a2 2 0 0 1-2 2h-2.5M8.5 20h-2.5a2 2 0 0 1-2-2v-2.5"
    />
    <circle cx="12" cy="12" r="2.6" />
  {:else}
    <path d="M9 17.5v-11l10-2v11" />
    <circle cx="6.5" cy="17.5" r="2.5" />
    <circle cx="16.5" cy="15.5" r="2.5" />
  {/if}
</svg>
