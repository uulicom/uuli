<script lang="ts">
  import { Tooltip } from 'bits-ui';
  import { fade } from 'svelte/transition';
  import AgentFace from '#lib/chats/AgentFace.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { ms } from '#lib/ui/motion.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import SetupInfo from './SetupInfo.svelte';
  import { PRIVACY_MODES, type PrivacyMode } from './read-my-mac.ts';

  let {
    daily = $bindable(),
    local = false,
    preview = $bindable(),
    oncontinue
  }: {
    daily?: boolean;
    local?: boolean;
    preview?: PrivacyMode;
    oncontinue: (choice: PrivacyMode) => void;
  } = $props();
  let memoryLine = $state<HTMLParagraphElement>();
  let memoryOpen = $state(false);
  const selected = $derived(PRIVACY_MODES.find((item) => item.id === preview) ?? PRIVACY_MODES[0]);
  const team = [
    ['architect', 'Leo'],
    ['pm', 'Mira'],
    ['builder', 'Byte'],
    ['reviewer', 'Scout']
  ];
</script>

<section class="compare rise-in" aria-labelledby="privacy-title">
  <header class="text-center">
    <div class="flex justify-center items-end" aria-hidden="true">
      {#each team as [role, name], i}
        <span class="portrait-wrap" style:animation-delay={ms(80 * i) + 'ms'}>
          <AgentFace
            agent={{ id: 'builtin-' + role, name, icon: 'portrait:' + role }}
            size={i === 1 || i === 2 ? 62 : 50}
          />
        </span>
      {/each}
    </div>
    <h1 id="privacy-title" class="font-bold tracking-tight mt-3">How should Uuli help you?</h1>
    <p class="text-content-secondary text-body mt-1" bind:this={memoryLine}>
      Your memory
      <Tooltip.Provider delayDuration={180}>
        <Tooltip.Root bind:open={memoryOpen} disableCloseOnTriggerClick>
          <Tooltip.Trigger
            type="button"
            class="inline-flex min-h-6 cursor-help items-center gap-1 rounded-4 font-medium text-content-primary hover:text-accent-label"
            onclick={() => (memoryOpen = true)}
          >
            <span class="local-memory">lives on this {platform.words.computer}</span>
            <Icon name="info" size={16} class="text-accent-label" />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              role="tooltip"
              side="top"
              customAnchor={memoryLine}
              collisionPadding={12}
              class="bg-surface-card text-content-secondary border-border-control text-small z-50 grid w-[34rem] max-w-[calc(100vw-1.5rem)] gap-2 rounded-16 border p-4 text-start shadow-xl"
            >
              <strong class="text-content-primary text-body flex items-center gap-2">
                <Icon name="shield" size={17} class="text-accent-label" />
                Stored on this {platform.words.computer}
              </strong>
              <p>Uuli never uploads your memory database to our cloud or to AI providers.</p>
              {#if selected.id === 'private'}
                <p>In Private mode, Uuli sends nothing to an AI provider.</p>
              {:else}
                <p>
                  Your AI can ask Uuli for context to help with a task.
                  {#if selected.id === 'connected'}
                    In Fully connected mode, Uuli can also include relevant details automatically.
                  {/if}
                </p>
                <p>
                  Your settings control what Uuli shares. Your provider may keep what it receives.
                </p>
              {/if}
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
      in every mode. You can change modes anytime.
    </p>
  </header>
  <div class="options" role="group" aria-label="Choose a mode">
    {#each PRIVACY_MODES as item}
      {const active = $derived(item === selected)}
      <button
        type="button"
        class="option text-start"
        aria-pressed={active}
        onclick={() => (preview = item.id)}
      >
        <span class="flex items-center justify-between gap-2">
          <span class="text-level-4 font-semibold tracking-tight">{item.title}</span>
          <span class="indicator">
            {#if active}<Icon name="check" size={14} />{/if}
          </span>
        </span>
        <span class="text-small text-content-secondary">{item.benefit}</span>
        <span class="detail text-small text-content-secondary">
          <strong class="block text-content-primary mb-1 font-medium">
            What your AI receives
          </strong>{item.shared}
        </span>
      </button>
    {/each}
  </div>
  <div class="example flex items-center gap-3 rounded-12 bg-surface-inset px-4 py-3 text-small">
    <span class="text-accent-label"><Icon name={selected.icon} size={19} /></span>
    <div class="flex-1" aria-live="polite">
      <strong class="font-semibold">What did I promise for Friday?</strong>
      {#key selected.id}<p class="mt-1 text-content-secondary" in:fade={{ duration: ms(175) }}>
          {platform.os === 'linux' && selected.id === 'private'
            ? 'Search for “Friday” and check the matching files and tasks.'
            : selected.example}
        </p>{/key}
    </div>
    <SetupInfo title="What your AI receives">
      <p>{selected.detail}</p>
      <p>If you connect an AI, its provider may keep what it receives.</p>
      <a
        class="text-content-link font-medium underline underline-offset-2"
        href="https://uuli.com/zero-data-retention-for-ai"
        target="_blank"
        rel="noopener noreferrer"
      >
        Zero data retention options by provider
      </a>
    </SetupInfo>
  </div>
  <div class="text-center">
    {#if selected.id === 'connected'}
      <p class="text-small text-content-secondary mb-2">
        Includes document text, browser titles, URLs, searches and all your AI prompts.
        {#if platform.os === 'win32' && platform.can('messages')}Also includes saved chat
          notification previews.
        {:else if platform.os === 'darwin'}Also includes Messages, Calendar and Mail with Mac
          permission.{/if}
        You can review sources and tools before the scan.
      </p>
      {#if daily !== undefined}
        <div class="text-small mb-3 flex items-center justify-center gap-3">
          <span id="daily-note">
            Count this installation once each day you use Uuli. {local
              ? 'Dev keeps this count local.'
              : 'Uuli checks the app build and platform without a device ID or personal content.'}
          </span>
          <Toggle
            label="Include in daily active count"
            describedBy="daily-note"
            checked={daily}
            onchange={(v) => (daily = v)}
          />
        </div>
      {/if}
    {/if}
    <Button size="lg" onclick={() => oncontinue(selected.id)}>
      Continue with {selected.title}<Icon name="arrow-right" size={16} />
    </Button>
  </div>
</section>

<style>
  .compare {
    inline-size: min(100%, 61rem);
    display: grid;
    gap: clamp(1rem, 3vh, 1.65rem);
  }
  h1 {
    font-size: clamp(1.85rem, 3.5vw, 2.65rem);
    line-height: 1.15;
    letter-spacing: -0.04em;
  }
  .local-memory {
    position: relative;
    white-space: nowrap;
  }
  .local-memory::after {
    content: '';
    position: absolute;
    inset-inline: 0;
    inset-block-end: -1px;
    block-size: 2px;
    border-radius: 2px;
    background: linear-gradient(
      90deg,
      var(--color-mark-gold),
      var(--color-mark-orange),
      var(--color-mark-pink),
      var(--color-mark-orchid)
    );
  }
  @media (forced-colors: active) {
    .local-memory {
      text-decoration: underline;
    }
  }
  .portrait-wrap {
    display: grid;
    border-radius: 50%;
    box-shadow: 0 0 0 3px var(--color-surface-window);
  }
  .portrait-wrap + .portrait-wrap {
    margin-inline-start: -8px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .portrait-wrap {
      animation: join var(--motion-slow) var(--ease-out-soft) both;
    }
    @keyframes join {
      from {
        opacity: 0;
        transform: translateY(8px) scale(0.9);
      }
    }
  }
  .options {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: clamp(0.65rem, 1.45vw, 1.25rem);
  }
  .option {
    display: grid;
    grid-row: span 3;
    grid-template-rows: subgrid;
    gap: 0.65rem;
    padding: clamp(1rem, 1.8vw, 1.5rem);
    border-radius: 1rem;
    border: 1px solid var(--color-border-control);
    background: var(--color-surface-card);
    transition:
      background-color var(--motion-base),
      border-color var(--motion-base);
  }
  .option:hover {
    border-color: var(--color-accent);
  }
  .option[aria-pressed='true'] {
    border-color: var(--color-accent);
    box-shadow: inset 0 0 0 1px var(--color-accent);
    background: color-mix(in srgb, var(--color-accent-surface) 65%, var(--color-surface-card));
  }
  .option[aria-pressed='true'] > :first-child {
    color: var(--color-accent-label);
  }
  .indicator {
    border-radius: 50%;
    display: grid;
    place-items: center;
    inline-size: 1.2rem;
    block-size: 1.2rem;
    border: 1px solid var(--color-border-control);
    flex: none;
  }
  [aria-pressed='true'] .indicator {
    background: var(--color-accent);
    color: var(--color-action-primary-label);
    border-color: transparent;
  }
  .detail {
    border-block-start: 1px solid var(--color-border-subtle);
    padding-block-start: 0.8rem;
  }
  .example {
    min-block-size: 4.5rem;
  }
  @media (max-width: 43rem) {
    .options {
      grid-template-columns: 1fr;
    }
    .option {
      grid-template-rows: auto;
      gap: 0.45rem;
    }
  }
</style>
