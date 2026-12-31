<script lang="ts">
  import Button from '../ui/Button.svelte';
  import { AI_NAME, type ChatOffer } from './progress.ts';
  import { startChat } from './store.svelte.ts';
  import { standaloneChoice, type ChatProfile, type ModelChoice } from './models.ts';
  import { untrack } from 'svelte';
  let {
    offer,
    folder,
    options,
    line
  }: {
    offer: ChatOffer;
    folder?: string;
    options?: { profiles: ChatProfile[]; active?: string; override?: ModelChoice };
    line: string;
  } = $props();
  let prompt = $state(untrack(() => offer.prompt));
  let title = $state(untrack(() => offer.title));
  let selected = $state('');
  let busy = $state(false);
  const key = untrack(() => 'chat-offer:' + line);
  let result = $state(typeof window === 'undefined' ? '' : (sessionStorage.getItem(key) ?? ''));
  function finish(value: string) {
    result = value;
    sessionStorage.setItem(key, value);
  }
  const profiles = $derived(options?.profiles ?? []);
  const current = $derived(profiles.find((p) => p.id === options?.active));
  const matches = $derived(profiles.filter((p) => p.cli === offer.provider));
  const profile = $derived(
    profiles.find((p) => p.id === selected) ??
      (!offer.provider || current?.cli === offer.provider
        ? current
        : matches.length === 1
          ? matches[0]
          : undefined)
  );
  async function start() {
    if (!profile || busy) return;
    busy = true;
    try {
      const id = await startChat(
        prompt.trim(),
        undefined,
        { folder, title: title.trim() },
        standaloneChoice(profile, profile.id === current?.id ? options?.override : undefined)
      );
      if (id) finish(id);
    } finally {
      busy = false;
    }
  }
</script>

{#if result === 'dismissed'}
  <Button variant="quiet" onclick={() => finish('')}>Show dismissed chat</Button>
{:else if result}
  <a class="text-small underline" href={'/chats/' + encodeURIComponent(result)}>Open new chat</a>
{:else}
  <section class="my-3 grid gap-3 rounded-16 border border-border-control bg-surface-card p-4">
    <h3 class="font-semibold">
      New chat{profile && standaloneChoice(profile).mode ? ' · Plan' : ''}
    </h3>
    <input
      aria-label="Chat title"
      maxlength="96"
      class="min-w-0 rounded-8 border border-border-control p-2"
      bind:value={title}
    />
    <textarea
      aria-label="Opening message"
      rows="5"
      maxlength="8000"
      class="min-w-0 rounded-8 border border-border-control p-2"
      bind:value={prompt}></textarea>
    <select
      aria-label="AI for new chat"
      class="min-w-0 rounded-8 border border-border-control p-2"
      value={profile?.id ?? ''}
      onchange={(e) => (selected = e.currentTarget.value)}
    >
      <option disabled value="">Choose an AI</option>
      {#each profiles as p}<option value={p.id}>{AI_NAME[p.cli]} · {p.label}</option>{/each}
    </select>
    {#if offer.provider && !matches.length}<p>
        {AI_NAME[offer.provider]} is unavailable. Choose another AI to continue.
      </p>{/if}
    <p class="text-small text-content-secondary">
      Only this opening message will be sent. Review it before sending.
    </p>
    <div class="flex gap-2">
      <Button disabled={!profile || !prompt.trim() || !title.trim()} {busy} onclick={start}>
        Start chat
      </Button><Button variant="quiet" disabled={busy} onclick={() => finish('dismissed')}>
        Dismiss
      </Button>
    </div>
  </section>
{/if}
