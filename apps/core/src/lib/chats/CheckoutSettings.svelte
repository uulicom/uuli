<script lang="ts">
  import { send } from '../api.ts';
  import Button from '../ui/Button.svelte';
  import type { CheckoutSetup } from './models.ts';
  let {
    id,
    selectedProject,
    project,
    setup = $bindable(),
    trusted,
    busy
  }: {
    id: string;
    project?: string;
    selectedProject: string;
    setup: CheckoutSetup;
    trusted: boolean;
    busy: boolean;
  } = $props();
  type Suggestions = { command?: string; cargoTarget?: string };
  let suggestions = $state<Suggestions>();
  $effect(() => {
    suggestions = undefined;
    if (!trusted || !selectedProject) return;
    let current = true;
    void send<Suggestions>('/api/chats/folders/' + encodeURIComponent(id), 'POST', {
      project: selectedProject,
      suggestSetup: true
    })
      .then((result) => {
        if (current) suggestions = result;
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  });
  const command = $derived(!setup.command?.trim() && suggestions?.command);
  const target = $derived(!setup.cargoTarget?.trim() && suggestions?.cargoTarget);
  type Result = { ready: { name: string; token: string }[]; moved: number };
  let review = $state<Result>();
  let pending = $state(false);
  let note = $state('');
  async function check(move = false) {
    if (pending || busy || (move && !review?.ready.length)) return;
    pending = true;
    note = '';
    const tokens = move ? review?.ready.map((r) => r.token) : undefined;
    review = undefined;
    try {
      const result = await send<Result>('/api/chats/folders/' + encodeURIComponent(id), 'POST', {
        mergedTrees: true,
        project,
        tokens
      });
      if (tokens)
        note =
          'Moved ' +
          result.moved +
          ' of ' +
          tokens.length +
          ' to Trash. Git branches stay in the project.';
      else if (!result.ready.length) note = 'No clean, merged worktrees to move.';
      else review = result;
    } catch {
      note = 'Couldn’t check worktrees. Refresh Folder Settings and try again.';
    } finally {
      pending = false;
    }
  }
</script>

<details class="text-small">
  <summary class="text-accent-label cursor-pointer font-medium">
    Worktree setup and cleanup{#if trusted && (command || target)}<span class="text-caption ms-2">
        Suggestion available
      </span>{/if}
  </summary>
  <div class="mt-3 grid gap-3">
    {#if trusted}
      {#if command || target}
        <div class="rounded-10 bg-surface-inset p-3 flex gap-2 items-center flex-wrap">
          <p class="flex-1 min-w-48">
            {#if command}Install dependencies with <code>{command}</code>.{/if}
            {#if target}Reuse the project’s Cargo target folder.{/if}
            <span class="text-caption block text-content-muted">
              Review below before saving. Nothing runs now.
            </span>
          </p>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => {
              if (command) setup.command = command;
              if (target) setup.cargoTarget = target;
            }}
          >
            Use suggested setup
          </Button>
        </div>
      {/if}
      <p class="text-caption">
        Each new worktree with commands enabled shares these ignored folders with the project.
        Changes to their contents affect both checkouts.
      </p>
      <label class="grid gap-1">
        Linked folders, one per line
        <textarea
          class="field text-small min-h-16 px-2 py-1.5 font-mono"
          rows="3"
          spellcheck="false"
          placeholder={'packages/models/assets\npackages/postgres/assets'}
          value={setup.links.join('\n')}
          oninput={(e) => (setup.links = e.currentTarget.value.split('\n'))}></textarea>
      </label>
      <label class="grid gap-1">
        Shared CARGO_TARGET_DIR
        <input
          class="field text-small h-8 px-2 font-mono"
          placeholder="apps/desktop/src-tauri/target"
          bind:value={setup.cargoTarget}
        />
      </label>
      <p class="text-caption">
        Use paths relative to the project. Git must ignore links as well as directories.
      </p>
      <label class="grid gap-1">
        Setup command
        <input
          class="field text-small h-8 px-2 font-mono"
          autocomplete="off"
          spellcheck="false"
          placeholder="Optional Bash command"
          bind:value={setup.command}
        />
      </label>
      <p class="text-caption text-content-secondary">
        Saving lets this command run automatically as your Mac user, with network access, in each
        new checkout. Only use trusted projects and branches. Keep credentials out of the command.
      </p>
    {:else}
      <p class="text-caption">
        Choose Developer Mode and isolated worktrees to share build folders and run a setup command.
      </p>
    {/if}
    <label class="flex items-start gap-2">
      <input
        class="accent-(--color-accent) mt-0.5 size-4 shrink-0"
        type="checkbox"
        bind:checked={setup.docs}
      />
      Auto-save CLAUDE.md and Markdown under docs/ in managed sessions for this project. These edits can
      change what other AI tools do.
    </label>
    {#if project}
      <Button variant="secondary" size="sm" disabled={pending || busy} onclick={() => void check()}>
        Find merged worktrees
      </Button>
      {#if review}
        <p class="text-caption">
          Only idle, clean checkouts whose commits are already merged qualify. Trash includes their
          ignored files. Git branches stay in the project.
        </p>
        <ul class="max-h-28 overflow-y-auto text-caption font-mono">
          {#each review.ready as row}<li>{row.name}</li>{/each}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          disabled={pending || busy}
          onclick={() => void check(true)}
        >
          Move {review.ready.length} to Trash
        </Button>
      {/if}
      {#if note || pending}<p class="text-caption" role="status">
          {pending ? 'Checking worktrees…' : note}
        </p>{/if}
    {/if}
  </div>
</details>
