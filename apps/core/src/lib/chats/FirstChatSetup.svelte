<script lang="ts">
  import { onMount, tick, untrack, type Snippet } from 'svelte';
  import { get, send, Refused } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Confirm from '#lib/ui/Confirm.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import TeamLogins from './TeamLogins.svelte';
  import DeveloperReview from './DeveloperReview.svelte';
  import { projectPath, projectSlug } from './projects.ts';
  import type { firstChatSetup } from '#lib/server/first-chat.ts';

  let {
    folder,
    chat,
    changed,
    finish,
    children
  }: {
    folder: { id: string; name: string };
    chat: string;
    changed: (chat: string, enabled: boolean) => void;
    finish: () => void;
    children?: Snippet;
  } = $props();
  const path = $derived('/api/chats/folders/' + encodeURIComponent(folder.id));
  type Offer = Awaited<ReturnType<typeof firstChatSetup>>;
  let offer = $state<Offer>();
  let teamLogins = $state<Record<string, string>>({});
  let name = $state(untrack(() => folder.name.slice(0, 100)));
  let dialog = $state<'create' | 'enable'>();
  let enableNext = $state(false);
  let busy = $state(false);
  let problem = $state('');
  const project = $derived(offer && 'project' in offer ? offer.project : undefined);
  const load = () => get<Offer>(path + '?setup=' + encodeURIComponent(chat));
  let active = false;
  onMount(() => {
    active = true;
    void load()
      .then((result) => (offer = result))
      .catch(() => (offer = null));
    return () => {
      active = false;
    };
  });

  function review(enable: boolean) {
    problem = '';
    enableNext = enable;
    teamLogins = { ...(offer && 'teamLogins' in offer ? offer.teamLogins : {}) };
    dialog = project ? 'enable' : 'create';
  }
  function cancel() {
    if (busy) return;
    dialog = undefined;
    problem = '';
  }
  async function dismiss() {
    problem = '';
    offer = null;
    await tick();
    if (active) finish();
  }
  async function save(action: 'create' | 'enable') {
    if (dialog !== action || !offer || busy) return;
    busy = true;
    const enable = dialog === 'enable';
    problem = '';
    try {
      await send(
        path,
        'PUT',
        enable
          ? { setupChat: chat, action: 'enable', ...offer }
          : { setupChat: chat, action: 'create', name, teamLogins }
      );
      changed(chat, enable);
      dialog = undefined;
      offer = enable ? null : await load().catch(() => null);
      if (!offer) await dismiss();
      else if (enableNext && offer.canEnable && 'project' in offer) dialog = 'enable';
    } catch (e) {
      if (!enable && e instanceof Refused && e.status === 422) {
        problem =
          'That name may already be in use. Try another name or link an existing project in Folder settings.';
      } else {
        dialog = undefined;
        if (e instanceof Refused && e.status === 412) {
          problem = 'Uuli created the project but couldn’t link it. Choose it in Folder settings.';
        } else if (e instanceof Refused && e.status === 409) {
          offer = await load().catch(() => null);
          problem = offer
            ? 'Setup changed. Review the folder again before continuing.'
            : 'Setup changed. Check the project and Developer Mode in Folder settings.';
        } else
          problem = 'Couldn’t finish setup. Check file access and the project in Folder settings.';
      }
    } finally {
      busy = false;
    }
  }
  const row = 'flex w-full items-center gap-3 p-4 text-start';
  const interactive =
    'hover:bg-surface-inset focus-visible:outline-accent focus-visible:outline-2 focus-visible:-outline-offset-2';
</script>

{#if offer}
  <section
    class="settle-in m-auto flex w-full min-w-0 max-w-[27rem] flex-col items-center gap-4 py-6"
    aria-label="Folder setup"
  >
    <div class="min-w-0 max-w-full text-center">
      <h2 class="text-heading font-semibold wrap-anywhere">Ready to build in {folder.name}?</h2>
      <p class="text-content-secondary text-body mt-1">Set up this folder or start typing below.</p>
    </div>
    <div class="bg-surface-card border-border-subtle w-full overflow-hidden rounded-16 border">
      {#if project}
        <div class={row}>
          <span class="text-status-success-label grid size-9 shrink-0 place-items-center">
            <Icon name="check" size={20} />
          </span>
          <div class="min-w-0">
            <p class="font-medium">Project ready</p>
            <p class="text-content-secondary text-small wrap-anywhere">{project}</p>
          </div>
        </div>
      {:else}
        <button
          type="button"
          class="{row} {interactive}"
          disabled={busy}
          onclick={() => review(false)}
        >
          <span
            class="text-accent-label bg-accent-surface grid size-9 shrink-0 place-items-center rounded-10"
          >
            <Icon name="folder-plus" size={20} />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block font-medium">Create project</span>
            <span class="text-content-secondary text-small block">
              Give each chat its own working copy.
            </span>
          </span>
          <Icon name="arrow-right" size={16} />
        </button>
      {/if}
      {#if offer.canEnable}
        <button
          type="button"
          class="{row} {interactive} border-border-subtle border-t"
          disabled={busy}
          onclick={() => review(true)}
        >
          <span
            class="text-accent-label bg-accent-surface grid size-9 shrink-0 place-items-center rounded-10"
          >
            <Icon name="rocket" size={20} />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block font-medium">Enable Developer Mode</span>
            <span class="text-content-secondary text-small block">
              {project
                ? 'Use Auto to edit files and run commands.'
                : 'Create a project, then review Auto permissions.'}
            </span>
          </span>
          <Icon name="arrow-right" size={16} />
        </button>
      {/if}
    </div>
    {#if problem && !dialog}<p role="alert" class="text-status-danger-label text-small">
        {problem}
      </p>{/if}
    <Button variant="quiet" size="sm" disabled={busy} onclick={dismiss}>Just chat</Button>
  </section>
  {#if dialog === 'create'}
    <Confirm
      title="Create a new project?"
      confirm="Create project"
      danger={false}
      contained
      {busy}
      disabled={!projectSlug(name)}
      onconfirm={() => save('create')}
      oncancel={cancel}
    >
      <div class="flex min-h-0 flex-col gap-2 overflow-y-auto p-1">
        <label class="grid gap-1">
          Project name
          <input
            class="bg-surface-inset border-border-control text-content-primary min-w-0 rounded-8 border px-3 py-2"
            bind:value={name}
            maxlength="100"
            disabled={busy}
            oninput={() => (problem = '')}
          />
        </label>
        <p class="text-small wrap-anywhere">{projectPath(name)}</p>
        <p>
          Uuli will create a local Git project with an empty first commit. This chat and new chats
          in this folder will each use a separate working copy.
        </p>
        <TeamLogins compact bind:value={teamLogins} />
        {#if enableNext}<p>Next, review Developer Mode permissions.</p>{/if}
        {#if problem}<p role="alert" class="text-status-danger-label">{problem}</p>{/if}
      </div>
    </Confirm>
  {:else if dialog === 'enable' && project && 'connectionsOff' in offer}
    <DeveloperReview
      {project}
      firstChat
      connectionsOff={offer.connectionsOff}
      {busy}
      onconfirm={() => save('enable')}
      oncancel={cancel}
    />
  {/if}
{:else if problem}
  <section class="m-auto grid max-w-[27rem] justify-items-center gap-3 py-6 text-center">
    <p role="alert" class="text-status-danger-label text-small">{problem}</p>
    <Button variant="quiet" size="sm" onclick={dismiss}>Just chat</Button>
  </section>
{:else}
  {@render children?.()}
{/if}
