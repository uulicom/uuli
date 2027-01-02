<script lang="ts">
  import { get } from '#lib/api.ts';
  import type { TeamLibrary } from '../chats/team.ts';
  import AgentFace from '../chats/AgentFace.svelte';
  import AgentEditor from '../chats/AgentEditor.svelte';
  import Icon from '../ui/Icon.svelte';
  import Button from '../ui/Button.svelte';
  import { toast } from '../ui/toast.svelte.ts';
  import type { AgentDefinition } from '@uuli/contract';
  import { AI_NAME } from '../chats/progress.ts';

  let {
    agent,
    folder = '',
    compact = false
  }: {
    agent: {
      id: string;
      label?: string;
      name?: string;
      icon?: string;
      role?: AgentDefinition['role'];
      specialty?: string;
      instructions?: string;
      provider?: string;
    };
    folder?: string;
    compact?: boolean;
  } = $props();
  const name = $derived(agent.name ?? agent.label?.split(' · ')[0] ?? 'Teammate');
  const instructions = $derived(agent.instructions?.split('\n').slice(1).join('\n') ?? '');
  const sections = $derived(instructions.split('\nGuardrails\n'));
  let opening = $state(false);
  let saved = $state(false);
  let library = $state<TeamLibrary>();
  async function keep() {
    opening = true;
    try {
      const next = await get<TeamLibrary>(
        '/api/agents?library=1&folder=' + encodeURIComponent(folder)
      );
      if (!next.profiles.length) throw Error();
      library = next;
    } catch {
      toast('Connect an AI to save this teammate.');
    } finally {
      opening = false;
    }
  }
</script>

<details class="rounded-12 border border-border-subtle bg-surface-inset group/guest">
  <summary
    class="cursor-pointer flex items-center gap-3 p-3 rounded-12 hover:bg-surface-card-hover"
  >
    {#if !compact}<AgentFace
        agent={{ id: agent.id, icon: agent.icon ?? '', name }}
        size={38}
      />{/if}
    <span class="min-w-0 flex-1 grid gap-0.5 text-small">
      <span class="flex flex-wrap gap-x-2 wrap-anywhere">
        <strong>{name}</strong><span class="text-content-secondary">{agent.specialty}</span>
      </span>
      <span class="text-caption text-accent-label">
        {saved
          ? 'Saved to My agents'
          : compact
            ? 'Temporary teammate'
            : 'New teammate for this run'}
      </span>
    </span>
    <Icon
      name="chevron-down"
      size={16}
      class="text-content-secondary group-open/guest:rotate-180"
    />
  </summary>
  <div class="border-t border-border-subtle mx-3 py-3 grid gap-2 text-small">
    {#if instructions}
      <div class="grid gap-0.5">
        <h4 class="font-semibold text-caption">Responsibilities</h4>
        <p class="text-content-secondary whitespace-pre-wrap wrap-anywhere">{sections[0]}</p>
      </div>
      {#if sections.length > 1}
        <div class="grid gap-0.5">
          <h4 class="font-semibold text-caption">Guardrails</h4>
          <p class="text-content-secondary whitespace-pre-wrap wrap-anywhere">
            {sections.slice(1).join('\nGuardrails\n')}
          </p>
        </div>
      {/if}
    {/if}
    {#if !saved}
      <div class="flex flex-wrap items-center gap-2">
        {#if !compact}<span class="text-caption text-content-muted grow wrap-anywhere">
            Reuse {name} on future projects.
          </span>{/if}
        <Button variant="secondary" size="sm" busy={opening} disabled={opening} onclick={keep}>
          Keep in My agents
        </Button>
      </div>
    {/if}
  </div>
</details>
{#if library}
  {const profile = $derived(
    library.profiles.find((p) => AI_NAME[p.cli] === agent.provider) ?? library.profiles[0]
  )}
  <AgentEditor
    agent={{
      id: agent.id,
      name,
      icon: agent.icon ?? 'initials',
      role: agent.role ?? 'custom',
      summary: agent.specialty ?? '',
      instructions,
      slug: '',
      createdAt: '',
      updatedAt: '',
      scope: folder ? 'folder' : 'global',
      folderId: folder || null,
      connections: { defaultAccess: 'none' },
      target: { cli: profile.cli, profileId: profile.id, mode: 'plan' }
    }}
    copy={true}
    {folder}
    profiles={library.profiles}
    close={() => (library = undefined)}
    saved={() => {
      saved = true;
      library = undefined;
      toast('Saved to My agents');
    }}
  />
{/if}
