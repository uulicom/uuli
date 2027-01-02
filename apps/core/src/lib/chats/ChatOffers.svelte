<script lang="ts">
  import { untrack } from 'svelte';
  import ActionCard from './ActionCard.svelte';
  import ModePicker from './ModePicker.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import Icon from '../ui/Icon.svelte';
  import ProviderMark from './ProviderMark.svelte';
  import { acpMark } from './provider-marks.ts';
  import Dropdown from '../ui/Dropdown.svelte';
  import Button from '../ui/Button.svelte';
  import { AI_NAME, type ChatOffer } from './progress.ts';
  import { send } from '#lib/api.ts';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { readAgain, startChat } from './store.svelte.ts';
  import {
    standaloneChoice,
    supportsAuto,
    type ChatMode,
    type ModeScope,
    prettyModelLabel,
    withPin,
    type ChatProfile,
    type ModelChoice
  } from './models.ts';

  let {
    chat,
    offers,
    folder,
    options,
    line
  }: {
    chat: string;
    offers: ChatOffer[];
    folder?: string;
    options?: { profiles: ChatProfile[]; active?: string; override?: ModelChoice };
    line: string;
  } = $props();

  let busy = $state(false);
  const rows = $state(
    untrack(() =>
      offers.map((offer, i) => {
        // Keep decisions made before offers were grouped.
        const key = 'chat-offer:' + line + ':' + i;
        return {
          ...offer,
          key,
          index: i,
          checked: true,
          review: undefined as
            { profile: string; mode: ChatMode; folder?: string; scope?: ModeScope } | undefined,
          profileId: '',
          model: undefined as string | undefined,
          result:
            offer.result ??
            (typeof window === 'undefined' ? '' : (sessionStorage.getItem(key) ?? '')),
          failed: false
        };
      })
    )
  );
  type Row = (typeof rows)[number];
  const profiles = $derived(options?.profiles ?? []);
  const current = $derived(profiles.find((p) => p.id === options?.active));
  const choices = $derived(
    profiles.map((p) => ({ value: p.id, label: AI_NAME[p.cli] + ' · ' + p.label }))
  );
  function profileFor(row: Row) {
    if (row.profileId) return profiles.find((p) => p.id === row.profileId);
    if (!row.provider || current?.cli === row.provider) return current;
    const matches = profiles.filter((p) => p.cli === row.provider);
    return matches.length === 1 ? matches[0] : undefined;
  }
  function overrideFor(row: Row, profile: ChatProfile) {
    if (row.model !== undefined) return { model: row.model, effort: '' };
    return profile.id === current?.id ? options?.override : undefined;
  }
  const resultFor = (row: Row) => offers[row.index]?.result || row.result;
  const pending = $derived(rows.filter((row) => !resultFor(row)));
  const selected = $derived(pending.filter((row) => row.checked));
  function modeFor(row: Row, profile: ChatProfile) {
    return row.review?.profile === profile.id && row.review.folder === folder
      ? row.review.mode
      : 'plan';
  }
  const eligible = $derived(
    pending.flatMap((row) => {
      const profile = profileFor(row);
      return profile && supportsAuto(profile.cli) ? [{ row, profile }] : [];
    })
  );
  const blocked = $derived(
    !selected.length ||
      selected.some((row) => !profileFor(row) || !row.title.trim() || !row.prompt.trim())
  );
  async function dismiss() {
    if (busy) return;
    busy = true;
    const batch = pending.slice();
    try {
      await send('/api/chats/' + encodeURIComponent(chat), 'POST', {
        dismissOffers: { line, indices: batch.map((row) => row.index) }
      });
      for (const row of batch) row.result = 'dismissed';
    } catch {
      toast('Couldn’t dismiss these offers. Try again.');
    } finally {
      busy = false;
      void readAgain(chat);
    }
  }
  async function start() {
    if (busy || blocked) return;
    const destination = folder;
    const batch = selected.map((row) => {
      const profile = profileFor(row)!;
      const choice = standaloneChoice(profile, overrideFor(row, profile));
      if (choice.mode) choice.mode = modeFor(row, profile);
      const reviewed = destination && choice.mode === 'auto' ? row.review?.scope : undefined;
      return { row, choice, reviewed };
    });
    busy = true;
    try {
      for (const { row, choice, reviewed } of batch) {
        const id = await startChat(
          row.prompt.trim(),
          undefined,
          {
            folder: destination,
            reviewed,
            title: row.title.trim(),
            inSlot: true,
            offer: { chat, line, index: row.index }
          },
          choice
        );
        if (id) row.result = id;
        else {
          row.failed = true;
          // A stale scope must be reviewable again, including via Set all to Auto.
          if (reviewed) row.review = undefined;
        }
      }
    } finally {
      busy = false;
      void readAgain(chat);
    }
  }
</script>

{#snippet providerIcon(id: string)}
  {@const profile = profiles.find((p) => p.id === id)}
  {@const mark = profile?.cli === 'acp' ? acpMark(profile.label) : profile?.cli}
  <span aria-hidden="true" class="inline-flex shrink-0">
    {#if mark}<ProviderMark id={mark} />{:else}<Icon name="sparkle" size={16} />{/if}
  </span>
{/snippet}

{#if pending.length}
  <ActionCard
    approval
    {busy}
    icon="chat-plus"
    label="Independent chats"
    title={offers.length === 1 ? 'Start new chat' : 'Start new chats'}
    meta="Each chat receives only its opening message."
    class="my-3"
  >
    {#snippet headerEnd()}
      {#if platform.can('live-commands') && eligible.length > 1}
        {#key JSON.stringify([folder, eligible.map(({ row, profile }) => [row.key, profile.id])])}
          <div class="ms-auto">
            <ModePicker
              {folder}
              offerCount={eligible.length}
              profile=""
              provider={eligible
                .map(({ profile }) => AI_NAME[profile.cli] + ' · ' + profile.label)
                .join(', ')}
              locked={busy ||
                eligible.every(({ row, profile }) => modeFor(row, profile) === 'auto')}
              value="plan"
              style=""
              onchange={(mode, scope) => {
                for (const { row, profile } of eligible)
                  row.review = { profile: profile.id, mode, folder, scope };
              }}
            />
            {#if eligible.length < pending.length}<p class="text-caption text-content-secondary">
                {eligible.length} of {pending.length} support Auto
              </p>{/if}
          </div>
        {/key}
      {/if}
    {/snippet}
    {#each pending as row (row.key)}
      {@const profile = profileFor(row)}
      <fieldset disabled={busy} class="grid min-w-0 gap-1.5 border-t border-border-subtle pt-3">
        <div class="flex min-w-0 items-center">
          <label class="relative grid size-8 shrink-0 cursor-pointer place-items-center -ms-1.5">
            <input
              type="checkbox"
              class="peer absolute inset-0 size-full cursor-pointer opacity-0"
              aria-label={'Select ' + row.title}
              bind:checked={row.checked}
            />
            <span
              class="pointer-events-none grid size-5 place-items-center rounded-6 border border-border-strong text-transparent peer-hover:border-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus-ring peer-checked:bg-accent-label peer-checked:border-accent-label peer-checked:text-action-primary-label"
            >
              <Icon name="check" size={15} />
            </span>
          </label>
          <input
            aria-label="Chat title"
            maxlength="96"
            class="min-w-0 flex-1 rounded-8 border border-transparent bg-transparent px-1.5 py-1 font-semibold hover:bg-surface-inset focus:border-accent-line focus:bg-surface-inset"
            bind:value={row.title}
          />
        </div>
        <div class="ms-8 flex flex-wrap items-center gap-2">
          <Dropdown
            size="sm"
            label="Choose an AI"
            disabled={busy}
            value={profile?.id ?? ''}
            options={choices}
            leading={providerIcon}
            onchange={(id) => {
              row.profileId = id;
              row.review = undefined;
              row.model = undefined;
            }}
          />
          {#if profile}
            {@const pin = overrideFor(row, profile)?.model ?? profile.saved.model}
            {#if profile.models.length || pin}
              <Dropdown
                size="sm"
                label="Model"
                disabled={busy}
                value={overrideFor(row, profile)?.model ?? profile.saved.model}
                options={[
                  { value: '', label: 'Default model' },
                  ...withPin(
                    profile.models.map((m) => ({
                      value: m.id,
                      label: m.label ?? prettyModelLabel(m.id)
                    })),
                    pin,
                    profile.discovery === 'offline'
                  )
                ]}
                onchange={(model) => (row.model = model)}
              />
            {/if}
            {#if standaloneChoice(profile).mode}
              {#key JSON.stringify([folder, profile.id])}
                <ModePicker
                  {folder}
                  offerCount={1}
                  managedOnly={profile.cli === 'acp'}
                  profile={profile.id}
                  provider={AI_NAME[profile.cli] + ' · ' + profile.label}
                  locked={busy}
                  value={modeFor(row, profile)}
                  style=""
                  onchange={(mode, scope) =>
                    (row.review = { profile: profile.id, mode, folder, scope })}
                />
              {/key}
            {/if}
          {:else if row.provider && !profiles.some((p) => p.cli === row.provider)}
            <span class="text-small">
              {AI_NAME[row.provider]} is unavailable. Choose another AI.
            </span>
          {/if}
        </div>
        <details class="group ms-8 min-w-0 text-small" open={offers.length === 1}>
          <summary
            class="flex w-fit items-center gap-1 cursor-pointer list-none text-content-secondary hover:text-content-link [&::-webkit-details-marker]:hidden"
          >
            <Icon name="chevron-right" size={14} class="group-open:rotate-90" />Opening message{row.prompt.trim()
              ? ''
              : ' (required)'}
          </summary>
          <textarea
            aria-label="Opening message"
            rows="4"
            maxlength="8000"
            class="field mt-2 w-full resize-y p-2"
            bind:value={row.prompt}></textarea>
        </details>
        {#if row.failed}<p role="alert">
            Couldn’t start this chat. Check the mode and try again.
          </p>{/if}
      </fieldset>
    {/each}
    <div class="action-footer border-t border-border-subtle pt-3">
      <Button variant="primary" size="sm" disabled={blocked} {busy} onclick={start}>
        {offers.length === 1 ? 'Start chat' : 'Start selected chats'}
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={dismiss}>
        {offers.length === 1 ? 'Dismiss' : 'Dismiss all'}
      </Button>
    </div>
  </ActionCard>
{/if}
{#each rows as row (row.key)}
  {@const result = resultFor(row)}
  {#if result && result !== 'dismissed'}
    <a class="block text-small underline" href={'/chats/' + encodeURIComponent(result)}>
      Open {row.title}
    </a>
  {/if}
{/each}
