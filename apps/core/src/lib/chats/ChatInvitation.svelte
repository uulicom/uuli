<script lang="ts">
  import type { AgentDefinition } from '@uuli/contract';
  import Button from '#lib/ui/Button.svelte';
  import AgentFace from './AgentFace.svelte';
  import { AI_NAME } from './progress.ts';
  import { roleLabel } from './team.ts';

  let {
    from,
    to,
    brief,
    approve,
    decline,
    busy = false,
    issue = ''
  }: {
    from: AgentDefinition;
    to: AgentDefinition;
    brief: string;
    approve: (always: boolean, brief: string) => void;
    decline: () => void;
    busy?: boolean;
    issue?: string;
  } = $props();

  const limit = 3000;
  // A new recipient or destination must never inherit another approval.
  const proposal = $derived({
    from: from.id,
    to: to.id,
    profile: to.target.profileId,
    cli: to.target.cli,
    brief,
    always: false
  });
  let message = $derived(proposal.brief);
  let always = $derived(proposal.always);
</script>

<section
  class="min-w-0 space-y-3 rounded-16 border border-border-control bg-surface-card p-4 text-body text-content-primary shadow-1"
  aria-label={'Invite ' + to.name + ' to this chat?'}
>
  <div class="flex flex-wrap items-center gap-2.5">
    <AgentFace agent={to} size={40} />
    <div class="min-w-0 flex-1 basis-40 wrap-anywhere">
      <h3 class="font-display text-heading font-semibold">Invite {to.name} to this chat?</h3>
      <p class="text-small text-content-secondary">{roleLabel(to)} · {AI_NAME[to.target.cli]}</p>
    </div>
  </div>
  <label class="block">
    <span class="mb-1.5 block text-small font-medium text-content-secondary wrap-anywhere">
      Question for {to.name}
    </span>
    <textarea
      class="field w-full resize-y px-3 py-2 text-body text-content-primary"
      placeholder={'What should ' + to.name + ' help with?'}
      rows="3"
      disabled={busy}
      bind:value={message}
      aria-invalid={message.length > limit}></textarea>
  </label>
  {#if message.length > limit}
    <p role="alert" class="text-small text-status-danger-label">
      Shorten the message to {limit} characters.
    </p>
  {/if}
  <details class="text-small text-content-secondary">
    <summary class="w-fit cursor-pointer rounded-6 font-medium hover:text-accent-label">
      What’s shared
    </summary>
    <p class="mt-1.5 wrap-anywhere">
      {AI_NAME[to.target.cli]} receives your question. If needed, {to.name} can search this chat once
      for up to three short excerpts.
      {from.name} can see {to.name}’s reply on the next turn. With file access on, guests can check
      run results and read project files. Starting work requires your approval.
    </p>
  </details>
  {#if issue}<p role="alert" class="text-small text-status-danger-label wrap-anywhere">
      {issue}
    </p>{/if}
  <div class="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-3">
    <label
      class="flex flex-1 basis-56 cursor-pointer items-start gap-2 text-small text-content-secondary"
    >
      <input
        type="checkbox"
        class="mt-0.5 size-4 shrink-0 accent-accent"
        bind:checked={always}
        disabled={busy}
      />
      <span class="wrap-anywhere">
        Always allow {from.name} to invite {to.name} in this chat
        {#if always}
          <span class="mt-1 block text-caption text-content-muted">
            {from.name} can send future questions to {AI_NAME[to.target.cli]} without asking. Change this
            in the chat header.
          </span>
        {/if}
      </span>
    </label>
    <div class="ms-auto flex min-w-0 max-w-full items-center gap-1">
      <Button
        {busy}
        class="min-w-0 shrink!"
        disabled={!message.trim() || message.length > limit}
        onclick={() => approve(always, message.trim())}
      >
        <span class="truncate">{always ? 'Always allow' : 'Invite ' + to.name}</span>
      </Button>
      <Button variant="quiet" disabled={busy} onclick={decline}>Not now</Button>
    </div>
  </div>
</section>
