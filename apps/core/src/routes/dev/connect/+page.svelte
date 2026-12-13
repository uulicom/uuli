<script lang="ts">
  import { page } from '$app/state';
  import type { AgentCli } from '@uuli/contract';
  import ConnectWelcome from '#lib/flow/ConnectWelcome.svelte';
  import Button from '#lib/ui/Button.svelte';
  import { NO_AI, pickedAgent } from '#lib/flow/agent-pick.ts';

  const providers: { cli: AgentCli; label: string; dirs: string[] }[] = [
    { cli: 'claude', label: 'Claude Code', dirs: ['.claude', '.claude-studio'] },
    { cli: 'codex', label: 'Codex', dirs: ['.codex', '.codex-work'] }
  ];
  const many = $derived(page.url.searchParams.get('profiles') === '80');
  const connected = $derived(Number(page.url.searchParams.get('connected')) || 0);
  // Five projects with eight distinct logins each, in each provider's own config folders.
  const projects = ['atlas', 'cedar', 'harbor', 'lumen', 'orchard'];
  const roles = ['design', 'research', 'docs', 'build', 'release', 'studio', 'review', 'ops'];
  const findProfiles = async () =>
    providers.map(({ cli, label, dirs }, providerIndex) => ({
      cli,
      label,
      version: null,
      path: '/bin/' + cli,
      profiles: (many
        ? projects.flatMap((project) => roles.map((role) => `.${cli}-${project}-${role}`))
        : dirs
      ).map((dir, index) => ({
        dir: '/Users/river/' + dir,
        label: dir,
        account: null,
        primary: connected > 0 && providerIndex === 0 && index === 0,
        transcriptBytes: ((index * 37 + providerIndex * 19 + 7) % 83) * 1024 * 1024,
        connected: index * providers.length + providerIndex < connected
      }))
    }));
  let finished = $state('');
</script>

<main
  class="relative flex h-full flex-col items-center justify-center-safe overflow-y-auto px-6 py-12"
>
  {#key page.url.search}
    <ConnectWelcome
      picking={!finished}
      {findProfiles}
      addConnection={async (agent) => ({
        ok: true,
        message: 'Uuli is connected to ' + providers.find((p) => p.cli === agent?.cli)?.label + '.'
      })}
      oncontinue={(key) => (finished = key)}
    />
  {/key}
  {#if finished}
    <div class="flex flex-col items-center gap-4 text-center">
      <h1 class="text-display">Ready for permissions</h1>
      <p class="text-body text-content-secondary">
        {finished === NO_AI
          ? 'Continue without a primary AI.'
          : 'Uuli’s primary AI · ' + pickedAgent(finished)?.profileDir}
      </p>
      <Button onclick={() => (finished = '')}>Replay the welcome</Button>
    </div>
  {:else}
    <nav
      aria-label="Preview size"
      class="text-caption text-content-secondary flex items-center gap-4"
    >
      <a href="/dev/connect" aria-current={!many ? 'page' : undefined}>4 profiles</a>
      <a href="/dev/connect?profiles=80" aria-current={many ? 'page' : undefined}>80 profiles</a>
    </nav>
  {/if}
</main>
