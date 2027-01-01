<script lang="ts">
  import { page } from '$app/state';
  import { onMount, setContext, tick } from 'svelte';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import WorkSession from '#lib/chats/WorkSession.svelte';
  import WorkspaceTools from '#lib/chats/WorkspaceTools.svelte';
  import { reviewKey } from '#lib/chats/diff-review.ts';
  import type { WorkSession as WorkSessionData } from '#lib/chats/work.svelte.ts';

  type FixtureState = 'clean' | 'staged' | 'unstaged' | 'locked' | 'details' | 'dropdown';
  const STATES: readonly FixtureState[] = [
    'clean',
    'staged',
    'unstaged',
    'locked',
    'details',
    'dropdown'
  ];

  function parseState(raw: string | undefined): FixtureState {
    return raw && (STATES as readonly string[]).includes(raw) ? (raw as FixtureState) : 'clean';
  }

  const mode = $derived(
    parseState(page.params.state ?? page.url.searchParams.get('state') ?? undefined)
  );
  let workSession = $state<WorkSession>();
  let menuOpen = $state(false);
  let lastAction = $state('Ready (fixture only, no real worktrees touched).');
  let checkCount = $state(0);

  setContext(reviewKey, () => {
    lastAction = 'Opened Review changes workbench.';
  });

  function makeSession(state: FixtureState): WorkSessionData {
    const base: WorkSessionData = {
      id: 'fixture-session-1',
      isolated: true,
      folder: '~/Uuli Worktrees/harbor-notes-a1b2c3',
      absolutePath: '/Users/river/Uuli Worktrees/harbor-notes-a1b2c3',
      branch: 'feat/end-session-review',
      base: 'origin/main @ 7c41d09a2f',
      native: 'Managed tools',
      connectors: true,
      commandsFine: true,
      fileSaving: 'auto',
      ends: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
      checks: ['npm test'],
      commitsFine: null,
      fetchesFine: null,
      fetches: true,
      commands: true,
      files: [],
      review: 'fixture-review',
      excluded: 0,
      exclusions: [],
      unavailable: false,
      blocked: false
    };

    if (state === 'staged') {
      const counts = { staged: 2, unstaged: 1 };
      return {
        ...base,
        files: ['src/lib/notes.ts'],
        cleanup: {
          counts,
          reason:
            'Git has staged changes. Keep the files, or save the staged versions in a commit and review again.'
        },
        endReview: {
          counts,
          choices: ['keep']
        }
      };
    }

    if (state === 'locked') {
      return {
        ...base,
        cleanup: {
          reason:
            'A Git operation holds index.lock. Wait for Git to finish and review again, or keep the files.'
        },
        endReview: {
          counts: null,
          choices: ['keep']
        }
      };
    }

    if (state === 'unstaged') {
      const counts = { staged: 0, unstaged: 3 };
      return {
        ...base,
        files: ['src/lib/notes.ts', 'src/routes/+page.svelte', 'test/notes.test.ts'],
        cleanup: {
          token: 'fixture-trash-token',
          deleteToken: 'fixture-delete-token',
          dirty: true,
          counts
        },
        endReview: {
          counts,
          choices: ['keep', 'trash', 'permanent']
        }
      };
    }

    const counts = { staged: 0, unstaged: 0 };
    return {
      ...base,
      cleanup: {
        token: 'fixture-trash-token',
        deleteToken: 'fixture-delete-token',
        dirty: false,
        counts
      },
      endReview: {
        counts,
        choices: ['keep', 'trash', 'permanent']
      }
    };
  }

  let session = $state<WorkSessionData>(makeSession('clean'));

  $effect(() => {
    session = makeSession(mode);
  });

  async function applyMode(target: FixtureState) {
    await tick();
    menuOpen = target === 'dropdown';
    if (target === 'details') {
      workSession?.showDetails();
    } else if (
      target === 'clean' ||
      target === 'staged' ||
      target === 'unstaged' ||
      target === 'locked'
    ) {
      await workSession?.endSession();
    }
  }

  onMount(() => {
    void applyMode(mode);
  });
</script>

<div class="bg-surface-window text-content-primary flex h-dvh w-full overflow-hidden">
  <!-- Mirrors the real app sidebar at z-30 to verify top-layer modal layering and focus. -->
  <aside
    id="sidebar"
    aria-label="Fixture sidebar"
    class="border-border-subtle bg-surface-window relative z-30 flex w-64 shrink-0 flex-col gap-3 border-e p-4 max-sm:hidden"
  >
    <p class="text-heading font-semibold">Uuli Fixture</p>
    <nav aria-label="Fixture states" class="flex flex-col gap-1">
      {#each STATES as target}
        <a
          href="/dev/end-session/{target}"
          class="text-small rounded-8 px-2.5 py-1.5 font-medium {mode === target
            ? 'bg-accent-surface text-accent-label'
            : 'text-content-secondary hover:bg-surface-card-hover hover:text-content-primary'}"
        >
          {target === 'clean'
            ? 'Clean worktree'
            : target === 'staged'
              ? 'Staged lock'
              : target === 'unstaged'
                ? 'Unstaged warning'
                : target === 'locked'
                  ? 'Git lock'
                  : target === 'details'
                    ? 'Session details'
                    : 'Session dropdown'}
        </a>
      {/each}
    </nav>
    <p class="text-caption text-content-muted mt-auto">
      Safe fictional fixture. No real worktrees are read or modified.
    </p>
  </aside>

  <main class="relative flex min-w-0 flex-1 flex-col p-1.5">
    <div
      class="bg-surface-page border-border-subtle relative flex min-h-0 flex-1 flex-col rounded-14 border p-6"
    >
      <header
        class="border-border-subtle mb-6 flex flex-wrap items-center justify-between gap-3 border-b pb-4"
      >
        <div class="flex min-w-0 items-center gap-3">
          <h1 class="text-title font-bold">Harbor notes</h1>
          <WorkspaceTools
            chat="fixture-chat"
            project="harbor-notes"
            {session}
            bind:openMenu={menuOpen}
            toggleTerminal={() => {
              lastAction = 'Toggled terminal.';
            }}
          >
            <button
              type="button"
              class="flex min-h-9 w-full items-center gap-2.5 rounded-8 px-2.5 hover:bg-surface-inset"
              onclick={() => {
                menuOpen = false;
                workSession?.showDetails();
              }}
            >
              <Icon name="clock" size={16} />Session details
            </button>
            <button
              type="button"
              class="flex min-h-9 w-full items-center gap-2.5 rounded-8 px-2.5 hover:bg-surface-inset"
              onclick={() => {
                menuOpen = false;
                void workSession?.endSession();
              }}
            >
              <Icon name="stop" size={16} />End session
            </button>
          </WorkspaceTools>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onclick={() => workSession?.showDetails()}>
            Session details
          </Button>
          <Button variant="primary" size="sm" onclick={() => void workSession?.endSession()}>
            End session
          </Button>
        </div>
      </header>

      <div class="text-body text-content-secondary flex flex-col gap-3">
        <p>Active fixture state: <strong class="text-content-primary">{mode}</strong></p>
        <p role="status" class="text-small text-content-muted">{lastAction}</p>
        {#if checkCount > 0}
          <p class="text-caption text-content-muted">Refreshed review {checkCount} time(s).</p>
        {/if}
      </div>

      <WorkSession
        bind:this={workSession}
        chat="fixture-chat"
        {session}
        busy={false}
        answering={false}
        read={async () => {
          checkCount += 1;
          lastAction = 'Checked worktree status (' + checkCount + ').';
          return { session, offers: [], project: null };
        }}
        post={async (body) => {
          lastAction = 'Submitted: ' + JSON.stringify(body);
          return true;
        }}
      />
    </div>
  </main>
</div>
