<script lang="ts">
  import { onDestroy } from 'svelte';
  import { api, type WelcomeAgent } from '#lib/api.ts';
  import Confirm from '#lib/ui/Confirm.svelte';

  let {
    provider = $bindable(),
    busy = $bindable(false),
    refresh,
    ready
  }: {
    provider?: WelcomeAgent;
    busy?: boolean;
    refresh: () => Promise<void>;
    ready: (agent: WelcomeAgent) => void;
  } = $props();

  const guides = {
    claude: 'https://code.claude.com/docs/en/setup',
    codex: 'https://developers.openai.com/codex/cli/',
    grok: 'https://x.ai/cli',
    acp: 'https://agentclientprotocol.com/',
    agy: 'https://antigravity.google/docs/getting-started',
    lmstudio: 'https://lmstudio.ai/',
    ollama: 'https://ollama.com/download'
  };
  let current = $state<WelcomeAgent>();
  let message = $state('');
  let visible = true;
  onDestroy(() => {
    visible = false;
    busy = false;
  });

  async function install(agent: WelcomeAgent) {
    if (busy) return;
    current = agent;
    provider = undefined;
    busy = true;
    message = 'Checking for ' + agent.label + '…';
    let ok = false;
    try {
      let result = agent.installing
        ? await api.providerProgress(agent.installing)
        : await api.installProvider(agent.cli);
      while (result.pending && visible) {
        message = result.message;
        await new Promise((resolve) => setTimeout(resolve, 950));
        if (!visible) return;
        result = await api.providerProgress(result.pending);
      }
      if (!visible) return;
      message = result.message;
      if (result.ok) {
        message = 'Checking ' + agent.label + '…';
        await refresh();
        ok = true;
      }
    } catch {
      message = 'Uuli lost track of this install. Check again before retrying.';
    } finally {
      if (visible) busy = false;
    }
    if (visible && ok) {
      current = undefined;
      ready(agent);
    }
  }
</script>

{#if provider}
  {const agent = $derived(provider)}
  <Confirm
    title={agent.installing
      ? 'Continue setting up ' + agent.label + '?'
      : 'Install ' + agent.label + '?'}
    danger={false}
    confirm={agent.installing ? 'Continue setup' : 'Install and connect'}
    oncancel={() => (provider = undefined)}
    onconfirm={() => install(agent)}
  >
    <p>
      {agent.installing
        ? 'Installation is already in progress.'
        : 'The official installer adds the command-line tool to your Mac account and may update your shell settings.'}
    </p>
    <p>
      Uuli will connect the default profile and open your browser if you need to sign in. Your
      provider’s usage charges may apply.
    </p>
  </Confirm>
{/if}
{#if current}
  <div
    class="text-small text-content-secondary mx-auto text-center flex max-w-[38rem] flex-wrap items-center justify-center gap-x-4 gap-y-1"
  >
    <span role="status">{message}</span>
    {#if !busy}
      <button
        class="underline underline-offset-2"
        onclick={() => {
          current = undefined;
          void refresh();
        }}
      >
        Check again
      </button>
      <a
        href={guides[current.cli]}
        target="_blank"
        rel="noopener noreferrer"
        class="text-content-link underline underline-offset-2"
      >
        {current.label} instructions
      </a>
    {/if}
  </div>
{/if}
