<script lang="ts">
  import { spelling, setSpelling } from '#lib/settings/spelling.svelte.ts';
  import AppearanceDensity from './AppearanceDensity.svelte';
  import DesktopStartup from './DesktopStartup.svelte';
  import { onMount } from 'svelte';
  import { get, READ_FAILED } from '#lib/api.ts';
  import { watch } from '#lib/shell/watch.svelte.ts';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { appearance, chooseAppearance, type Appearance } from './appearance.svelte.ts';
  import Segmented from '#lib/ui/Segmented.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { learning, showLearning, watchLearning } from '#lib/ideas/learning.svelte.ts';
  import { lessons } from '#lib/ideas/lessons.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { settingsFor } from './catalog.ts';
  const modes: { id: Appearance; label: string }[] = [
    { id: 'system', label: 'System' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' }
  ];
  type Summary = {
    agent: 'claude' | 'codex' | 'grok' | 'agy' | 'ollama' | 'lmstudio' | null;
    learning: 'ask' | 'manual' | 'automatic';
    study: boolean;
    personalized: boolean;
    due: number;
  };
  let info = $state<Summary | null>(null);
  let failed = $state(false);
  const screen = new AbortController();
  async function load() {
    failed = false;
    try {
      const data = await get<Summary>('/api/settings', screen.signal);
      if (!screen.signal.aborted) info = data;
    } catch {
      if (!screen.signal.aborted) failed = true;
    }
  }
  onMount(() => {
    void load();
    return () => screen.abort();
  });
  onMount(watchLearning);
  const v = $derived(watch.view);
  const tracking = $derived(!v ? 'Checking…' : !v.on ? 'Off' : v.paused ? 'Paused' : 'On');
  const sorting = $derived(
    !v || !info
      ? failed
        ? 'Unavailable'
        : 'Checking…'
      : !v.aiSort
        ? 'Off'
        : !info.agent
          ? 'Choose an AI'
          : !v.on
            ? 'Tracking off'
            : v.paused
              ? 'Paused'
              : !v.messages && !v.mail
                ? 'Choose a source'
                : 'On'
  );
</script>

{#snippet row(id: string, icon: IconName, value = '', cta = false)}
  {const item = $derived(settingsFor(platform.os).find((r) => r.id === id)!)}
  <a
    class="hover:bg-surface-inset/60 flex flex-wrap items-center gap-3 px-4 py-4"
    href="/settings#{id}"
  >
    <span
      class="hidden size-9 place-items-center rounded-10 sm:grid {cta
        ? 'bg-accent-surface text-accent-label'
        : 'bg-surface-inset text-status-busy'}"
    >
      <Icon name={icon} />
    </span>
    <span class="flex min-w-0 flex-1 basis-44 flex-col gap-1">
      <strong class="text-body font-semibold">{item.title}</strong><span
        class="text-small text-content-secondary"
      >
        {item.about}
      </span>
    </span>
    {#if cta}<span
        class="text-small bg-accent-label text-content-inverted rounded-8 px-3 py-2 font-semibold"
      >
        {value}
      </span>
    {:else}<span
        class="text-small font-medium {value === 'On'
          ? 'text-status-success-label'
          : 'text-content-secondary'}"
      >
        {value}
      </span><Icon name="chevron-right" size={16} class="text-content-muted" />{/if}
  </a>
{/snippet}
{#snippet group(title: string, href: string, label: string)}
  <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
    <h2 class="text-heading font-semibold">{title}</h2>
    <a
      href="/settings#{href}"
      class="text-small text-status-busy flex items-center gap-1 hover:underline"
    >
      {label}<Icon name="chevron-right" size={14} />
    </a>
  </div>
{/snippet}
{#if failed}<p role="alert">
    {READ_FAILED} <button class="underline" onclick={load}>Reload</button>
  </p>{/if}
<div class="card divide-y divide-border-subtle">
  <section
    id="appearance"
    tabindex="-1"
    class="flex flex-wrap items-center justify-between gap-3 p-4"
  >
    <div class="min-w-0 flex-1 basis-56">
      <h2 class="text-body font-semibold">Appearance</h2>
      <p class="text-small text-content-secondary mt-1">
        Choose System to match your {platform.words.computer} automatically.
      </p>
    </div>
    <Segmented
      label="Appearance"
      options={modes}
      bind:value={() => appearance.choice, chooseAppearance}
    />
  </section>
  <AppearanceDensity />
  {#if platform.os === 'darwin'}
    <section id="spelling" tabindex="-1" class="space-y-3 p-4">
      <div>
        <h2 class="text-body font-semibold">Spelling</h2>
        <p class="text-small text-content-secondary mt-1">
          Applies to messages you type in Uuli. Your Mac settings stay the same.
        </p>
      </div>
      {#each ['check', 'correct'] as const as field}
        {const label = $derived(
          field === 'check' ? 'Check spelling while typing' : 'Correct spelling automatically'
        )}
        <div class="flex items-center justify-between gap-3 text-body">
          {label}
          <Toggle
            {label}
            checked={spelling[field]}
            onchange={(value) => setSpelling(field, value)}
          />
        </div>
      {/each}
    </section>
  {/if}
  {#if !platform.sample}
    <section id="learn-uuli" tabindex="-1" class="flex items-center justify-between gap-3 p-4">
      <div>
        <h2 class="text-body font-semibold">Show Learn Uuli on Home</h2>
        <p id="learn-uuli-detail" class="mt-1 text-small text-content-secondary">
          {#if learning.progress.completed.length === 0}
            Try short lessons on working with Uuli.
          {:else if learning.progress.completed.length === lessons.length}
            All lessons complete. You can revisit them anytime.
          {:else}
            {learning.progress.completed.length} of {lessons.length} lessons complete. You keep your progress
            even when lessons are hidden.
          {/if}
        </p>
      </div>
      <Toggle
        label="Show Learn Uuli on Home"
        describedBy="learn-uuli-detail"
        checked={learning.progress.visible}
        onchange={showLearning}
      />
    </section>
  {/if}
</div>
{#if platform.os !== 'darwin' && !platform.sample}
  <DesktopStartup />
{/if}
<section>
  {@render group('Make Uuli yours', 'memory', 'Memory & writing')}
  <div
    class="card divide-border-subtle divide-y overflow-hidden bg-linear-to-br from-accent-surface to-transparent"
  >
    {@render row(
      'writing',
      'pencil',
      !info
        ? 'Review'
        : info.study
          ? 'Study on'
          : info.personalized
            ? 'Personalized'
            : 'Set up writing',
      !!info && !info.study && !info.personalized
    )}
    {@render row(
      'learns',
      'memory',
      !info
        ? 'Review'
        : info.learning === 'ask'
          ? 'Ask first'
          : info.learning === 'automatic'
            ? 'Automatic'
            : 'Manual'
    )}
  </div>
</section>
<section>
  {@render group('How Uuli is working', 'day', 'Tasks & day')}
  <div class="card divide-border-subtle divide-y overflow-hidden">
    {@render row(
      'primary',
      'sparkle',
      !info
        ? 'Review'
        : info.agent
          ? ({
              claude: 'Claude Code',
              codex: 'Codex',
              grok: 'Grok Build',
              agy: 'Antigravity',
              lmstudio: 'LM Studio',
              ollama: 'Ollama (Local)'
            }[info.agent] ?? info.agent)
          : 'None'
    )}
    {#if platform.os === 'linux'}{@render row('speech', 'speaker')}{:else}{@render row(
        'pill',
        'mic'
      )}{/if}
    {@render row('track', 'refresh', tracking)}
    {@render row('sort', 'list', sorting)}
    {#if platform.os === 'darwin'}
      {@render row(
        'due',
        'clock',
        !info ? 'Review' : info.due ? 'Up to ' + info.due + ' a day' : 'Off'
      )}
    {/if}
  </div>
</section>
<section>
  {@render group('Review your activity', 'activity', 'Activity & undo')}
  <div class="card divide-border-subtle divide-y overflow-hidden">
    {@render row('left', 'external')}
    {@render row('changed', 'undo')}
  </div>
</section>
