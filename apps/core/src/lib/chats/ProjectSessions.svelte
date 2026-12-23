<script lang="ts">
  import { send } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { sessionDraft, type ProjectDiscovery, type ProjectSession } from './project-discovery.ts';

  let { path, oncontinue }: { path: string; oncontinue: (draft: string) => Promise<void> } =
    $props();
  let open = $state(false);
  let result = $state<ProjectDiscovery>();
  let loading = $state(false);
  let busy = $state('');
  let problem = $state('');
  let selected = $state<ProjectSession>();
  const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  $effect(() => {
    const target = path;
    result = undefined;
    selected = undefined;
    problem = '';
    if (!open) return;
    loading = true;
    const ctrl = new AbortController();
    void send<ProjectDiscovery>(
      '/api/projects/discover',
      'POST',
      { path: target },
      undefined,
      ctrl.signal
    )
      .then((data) => {
        if (!ctrl.signal.aborted) result = data;
      })
      .catch(() => {
        if (!ctrl.signal.aborted)
          problem = 'Couldn’t load recent sessions. Close and reopen this section to retry.';
      })
      .finally(() => {
        if (!ctrl.signal.aborted) loading = false;
      });
    return () => ctrl.abort();
  });

  async function start(session: ProjectSession) {
    if (busy) return;
    busy = session.id;
    problem = '';
    try {
      await oncontinue(sessionDraft(session));
    } catch {
      problem = 'Couldn’t start the chat. Try again.';
    } finally {
      busy = '';
    }
  }
</script>

<details bind:open class="mt-5 border-t border-border-subtle pt-4">
  <summary class="cursor-pointer text-small font-medium text-accent-label">
    Continue from an AI session
  </summary>
  {#if loading}
    <p role="status" class="mt-3 text-small text-content-secondary">
      Finding recent sessions for this folder…
    </p>
  {:else if result?.status === 'ready'}
    {#if result.sessions.length}
      <p class="my-3 text-small text-content-secondary">
        Pick a session to prepare an editable message. Sending it asks your chat’s AI to read the
        session, including commands and output.
      </p>
      <div class="divide-y divide-border-subtle">
        {#each result.sessions as session (session.id)}
          <button
            type="button"
            class="pressable flex w-full items-center justify-between gap-3 rounded-8 px-3 py-3 text-start hover:bg-surface-card-hover {selected?.id ===
            session.id
              ? 'bg-accent-surface'
              : ''}"
            aria-pressed={selected?.id === session.id}
            disabled={!!busy}
            onclick={() => (selected = session)}
          >
            <span class="min-w-0">
              <span class="font-medium">{session.provider}</span>
              <span class="ms-1 text-small text-content-secondary">
                {formatter.format(session.updatedAt)}
              </span>
              <span class="mt-0.5 block font-mono text-caption text-content-muted wrap-anywhere">
                {session.id}
              </span>
            </span>
            {#if selected?.id === session.id}<Icon
                name="check"
                class="text-accent-label"
                size={16}
              />{/if}
          </button>
          {#if selected?.id === session.id}
            <div class="grid gap-3 p-3">
              <p class="text-small text-content-secondary wrap-anywhere">{sessionDraft(session)}</p>
              <div class="flex justify-end">
                <Button size="sm" busy={busy === session.id} onclick={() => start(session)}>
                  Open draft <Icon name="arrow-right" size={15} />
                </Button>
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {:else}
      <p class="mt-3 text-small text-content-secondary">
        No recent sessions matched this working folder.
      </p>
    {/if}
  {:else if result}
    <p class="mt-3 text-small text-content-secondary">
      Check AI session history, file access and full text sharing in Settings.
    </p>
  {/if}
  {#if problem}<p role="alert" class="mt-3 text-small text-status-danger-label">{problem}</p>{/if}
</details>
