<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';

  let {
    icon,
    label,
    avatar,
    badge,
    title,
    meta,
    busy = false,
    approval = false,
    headerEnd,
    children,
    tone = 'review',
    class: className = ''
  }: {
    icon: IconName;
    label: string;
    avatar?: Snippet;
    badge?: string;
    title: string;
    meta?: string;
    busy?: boolean;
    approval?: boolean;
    headerEnd?: Snippet;
    children?: Snippet;
    tone?: 'review' | 'done' | 'danger' | 'neutral';
    class?: string;
  } = $props();
</script>

<section
  data-approval={approval ? 'review' : undefined}
  class="chat-action {className}"
  data-tone={tone}
  aria-label={title}
  aria-busy={busy}
>
  <div class="@container flex items-start gap-3">
    {#if avatar && !busy}{@render avatar()}{:else}<span class="tile">
        {#if busy}
          <span role="status">
            <span class="sr-only">{label} in progress</span>
            <span
              aria-hidden="true"
              class="block size-5 animate-spin rounded-full border-2 border-current border-e-transparent motion-reduce:hidden"
            ></span>
            <span aria-hidden="true" class="hidden motion-reduce:block">…</span>
          </span>
        {:else}
          <Icon name={icon} size={21} />
        {/if}
      </span>{/if}
    <div class="flex min-w-0 flex-1 flex-col gap-x-3 gap-y-1 @md:flex-row @md:items-start">
      <div class="min-w-0">
        <p class="label text-caption font-semibold">
          {label}
          {#if badge}<span class="ms-1 inline-block rounded-6 bg-accent-surface px-1.5 py-0.5">
              {badge}
            </span>{/if}
        </p>
        <h3 class="font-display text-body font-bold">{title}</h3>
        {#if meta}<p class="text-small text-content-secondary mt-1">{meta}</p>{/if}
      </div>
      {@render headerEnd?.()}
    </div>
  </div>
  {@render children?.()}
</section>

<style>
  .chat-action {
    --ink: var(--color-accent-label);
    --tint: var(--color-accent-surface);
    background: var(--color-surface-card);
    border: 1px solid var(--color-border-control);
    border-radius: 1rem;
    padding-block: clamp(0.75rem, 2vw, 1.125rem);
    padding-inline: clamp(0.75rem, 2vw, 1.1875rem);
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  [data-tone='done'] {
    --ink: var(--color-status-success-label);
    --tint: var(--color-status-success-surface);
  }
  [data-tone='danger'] {
    --ink: var(--color-status-danger-label);
    --tint: var(--color-status-danger-surface);
  }
  [data-tone='neutral'] {
    --ink: var(--color-content-secondary);
    --tint: var(--color-surface-inset);
  }
  .label,
  .tile {
    color: var(--ink);
  }
  .tile {
    background: var(--tint);
    display: grid;
    place-items: center;
    inline-size: 2.625rem;
    block-size: 2.625rem;
    border-radius: 0.75rem;
    flex: none;
  }
  .chat-action :global(.action-detail) {
    background: var(--color-surface-page);
    border: 1px solid var(--color-border-subtle);
    border-radius: 0.625rem;
    padding: 0.75rem 0.875rem;
    min-inline-size: 0;
  }
  :global(.permit-scroll) .chat-action :global(.action-footer) {
    position: sticky;
    inset-block-end: 0;
    z-index: 1;
    background: var(--color-surface-card);
    border-block-start: 1px solid var(--color-border-subtle);
    padding-block: 0.625rem;
  }
  .chat-action :global(.action-footer) {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    align-items: center;
  }
  .chat-action :global(button:where(:not([role='switch']))) {
    max-inline-size: 100%;
    white-space: normal;
    block-size: auto;
    min-block-size: 1.75rem;
  }
  .chat-action :global(.action-footer > button:where(:not([role='switch']))) {
    min-block-size: 2.125rem;
    padding-inline: 0.75rem;
    border-radius: 0.625rem;
    font-size: var(--text-small);
    font-weight: 600;
  }
  .chat-action :global(button.bg-action-primary),
  .chat-action :global(button.action-primary) {
    background: var(--color-accent-label);
    color: var(--color-action-primary-label);
  }
  [data-tone='danger'] :global(button.action-primary),
  [data-tone='danger'] :global(button.bg-action-primary) {
    background: var(--color-status-danger-label);
  }
  .chat-action :global(button:where(:not([role='switch'])):hover:enabled) {
    filter: brightness(1.07);
  }
  .chat-action :global(button:where(:not([role='switch'])):disabled) {
    opacity: 0.5;
  }
</style>
