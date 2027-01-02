<script lang="ts">
  import { messageSpelling } from '#lib/settings/spelling.svelte.ts';
  import { onDestroy } from 'svelte';
  import type { AgentDefinition } from '@uuli/contract';
  import { unfinished } from '#lib/unfinished.svelte.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import { MicrophoneError } from '#lib/voice/inputs.ts';
  import { Listener, SpeechModelError } from '#lib/voice/listen.ts';
  import Button from '#lib/ui/Button.svelte';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import TextLimit from './TextLimit.svelte';
  import Attachments from './Attachments.svelte';
  import { AI_NAME } from './progress.ts';
  import { startChat } from './store.svelte.ts';
  import { agentChoice, suggestion } from './team.ts';
  import type { ChatProfile } from './models.ts';
  let {
    agent,
    folder,
    profiles
  }: { agent: AgentDefinition; folder: string; profiles: ChatProfile[] } = $props();
  const slot = $derived('agent:' + folder + ':' + agent.id);
  const composer = $derived(unfinished(slot));
  let provider = $state('');
  const profile = $derived(profiles.find((p) => p.id === (provider || agent.target.profileId)));
  let box = $state<HTMLTextAreaElement>();
  let busy = $state(false);
  let mic = $state.raw<Listener>();
  let problem = $state('');
  const ready = $derived(
    !busy && !mic && profile && !!composer.text.trim() && !composer.files.some((f) => f.problem)
  );
  async function submit() {
    if (!ready || !profile) return;
    busy = true;
    try {
      await startChat(
        composer.text.trim(),
        'agent:' + agent.id,
        { folder: folder || undefined, agentSlot: slot },
        agentChoice(agent, profile)
      );
    } finally {
      busy = false;
    }
  }
  async function dictate() {
    if (busy) return;
    problem = '';
    busy = true;
    const current = mic ?? new Listener(platform.os);
    try {
      if (!mic) {
        mic = current;
        await current.start();
      } else {
        const words = await current.stop();
        if (mic === current)
          composer.text = [composer.text, words.trim()].filter(Boolean).join(' ');
        mic = undefined;
        box?.focus();
      }
    } catch (error) {
      current.cancel();
      mic = undefined;
      problem =
        error instanceof MicrophoneError || error instanceof SpeechModelError
          ? error.message
          : 'Couldn’t take dictation. Check your microphone and voice settings.';
    } finally {
      busy = false;
    }
  }
  onDestroy(() => {
    mic?.cancel();
    mic = undefined;
  });
</script>

<form
  class="mt-5 rounded-16 border border-border-control px-3 py-3 shadow-1 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-surface"
  onsubmit={(e) => {
    e.preventDefault();
    void submit();
  }}
>
  <Attachments toolbar {composer} {box} disabled={busy}>
    <textarea
      {...messageSpelling()}
      class="mb-1 w-full resize-none bg-transparent px-1.5 py-1 text-reading focus:outline-none"
      aria-label={'Message ' + agent.name}
      placeholder={mic
        ? 'Listening…'
        : 'Message ' + agent.name + (agent.role === 'pm' ? ' about your idea…' : '…')}
      bind:this={box}
      bind:value={composer.text}
      disabled={busy}
      rows="2"
      onkeydown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          void submit();
        }
      }}></textarea>
    {#snippet actions()}
      <div class="me-auto min-w-0 max-w-48">
        <Dropdown
          label="AI profile"
          options={profiles.map((p) => ({
            value: p.id,
            label: profiles.some((other) => other.id !== p.id && other.cli === p.cli)
              ? AI_NAME[p.cli] + ' · ' + p.label
              : AI_NAME[p.cli]
          }))}
          value={profile?.id ?? ''}
          onchange={(v) => (provider = v)}
        />
      </div>
      <Button
        variant="quiet"
        size="sm"
        aria-label={mic ? 'Stop dictation' : 'Dictate message'}
        disabled={busy}
        onclick={dictate}
      >
        <Icon name={mic ? 'stop' : 'mic'} />
      </Button>
      <Button type="submit" size="sm" class="max-w-full" disabled={!ready}>
        <span class="truncate">Send to {agent.name}</span><Icon name="send" size={16} />
      </Button>
    {/snippet}
  </Attachments>
  {#if profile?.textLimit}<TextLimit limit={profile.textLimit} agent />{/if}
</form>
{#if !profile}<p class="mt-2 text-small text-content-secondary">
    This agent’s profile is unavailable. Choose another to send a message.
  </p>{/if}
{#if problem}<p role="alert" class="mt-2 text-small text-status-danger-label">{problem}</p>{/if}
{#if agent.builtin && suggestion[agent.role] && !composer.text.trim()}
  <div class="mt-4 flex flex-wrap items-center gap-2.5 text-small text-content-secondary">
    Try asking
    {#each suggestion[agent.role].slice(1) as prompt}
      <button
        class="rounded-full border border-border-subtle bg-surface-inset px-3 py-1.5 font-medium hover:border-accent-line hover:text-accent-label"
        onclick={() => {
          composer.text = prompt + ' ';
          box?.focus();
        }}
      >
        {prompt}
      </button>
    {/each}
  </div>
{/if}
