<script lang="ts">
  import { getPreviewTabs } from '../chats/preview-tabs.svelte.ts';
  import { scopeLabels } from '#lib/permits/scope-labels.ts';
  import ChangeCard from '../chats/ChangeCard.svelte';
  import { platform } from '#lib/platform.svelte.ts';
  import Dropdown from '#lib/ui/Dropdown.svelte';
  import { pullSteps, merges, type PullStep } from '../chats/pull-status.ts';
  import CliSetup from './CliSetup.svelte';
  import CredentialForm from '../settings/CredentialForm.svelte';
  import OrchestrationCard from './OrchestrationCard.svelte';
  import QuestionCard from './QuestionCard.svelte';
  import HandoffCard from './HandoffCard.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import PageOptions from '#lib/chats/PageOptions.svelte';
  import ActionCard from '#lib/chats/ActionCard.svelte';
  import Button from '#lib/ui/Button.svelte';

  import { toast } from '#lib/ui/toast.svelte.ts';
  import { Refused } from '#lib/api.ts';
  import { answer } from './permits.svelte.ts';
  import { scope } from '../chats/permission-switches.ts';
  import type { PermitAsk } from './types.ts';

  /**
   * One of the user's own tools, waiting for their yes before it runs: the service, the tool and
   * exactly what it would be sent, as plain text. Allow lets that tool run for the rest of the chat
   * (or this one request); Not now refuses this call only.
   * docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
   */
  let { ask, where = false }: { ask: PermitAsk; where?: boolean } = $props();

  /** A value longer than this shows cut, with Show all. */
  const previews = getPreviewTabs();
  const SHORT = 400;

  let chosen = $state<{ id: string; step: PullStep }>();
  const step = $derived(
    chosen?.id === ask.id ? chosen.step : (ask.local?.pullRequest?.suggested ?? 'create')
  );
  const steps = Object.keys(pullSteps) as PullStep[];
  let confirming = $state(false);
  let busy = $state(false);
  let whole = $state<Record<string, boolean>>({});
  const allowWords = $derived(
    ask.local?.install
      ? 'Install'
      : ask.local?.folderSettings
        ? 'Save settings'
        : ask.local?.commit
          ? 'Commit locally'
          : ask.once
            ? scopeLabels.once
            : ask.chat
              ? scopeLabels.chat
              : scopeLabels.once
  );

  const fields = $derived(
    ask.once ? ask.fields.filter((f) => f.name !== 'arguments' || f.value !== '{}') : ask.fields
  );
  function readable(name: string) {
    const words = name.replace(/_+/g, ' ').trim();
    return words ? words[0].toUpperCase() + words.slice(1) : name;
  }
  const summary = $derived.by(() => {
    if (ask.local) return [];
    return fields
      .flatMap(({ name, value }) => {
        if (name === 'arguments' && value.trimStart().startsWith('{')) {
          try {
            const args = JSON.parse(value);
            return Object.entries(args)
              .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
              .map(([name, v]) => ({ name, value: String(v) }));
          } catch {
            return [];
          }
        }
        return [{ name, value }];
      })
      .filter((f) => f.value.trim() && !/^[{[]/.test(f.value.trim()))
      .slice(0, 3);
  });
  const setup = $derived(ask.setup);
  const copy = $derived(
    setup?.setting === 'connector-reconnect'
      ? {
          title: 'Sign in to ' + setup.service + ' again?',
          detail:
            setup.provider +
            ' needs a fresh sign-in for ' +
            setup.host +
            '. ' +
            (setup.retry
              ? 'Finish signing in through your browser and Uuli will retry once.'
              : 'Uuli won’t repeat any actions. You can continue after signing in.') +
            ' Your tool approvals stay the same.',
          action: 'Reconnect ' + setup.service
        }
      : setup &&
          {
            connectors: {
              title: 'Let ' + setup.provider + ' use connected tools?',
              detail:
                'Choose which services to always allow as you go. Changes affect your real accounts.',
              action: 'Enable connected tools'
            },
            keychain: {
              title: 'Let Codex use the login Keychain?',
              detail:
                'Codex couldn’t use the saved sign-in. During connected chats, the verified Codex app can read your entire login Keychain database file. This goes beyond one service. Uuli does not read or copy it.',
              action: 'Allow Keychain access'
            }
          }[setup.setting]
  );
  let selected = $state(-1);
  const needsChoice = $derived(!!ask.launch && ask.launch.choices.length > 1 && selected < 0);
  async function reply(
    allow: boolean,
    remember: boolean | 'chat' = false,
    launchScope?: 'chat' | 'always',
    privateChoice?: 'session' | 'always' | 'save' | 'prefix'
  ) {
    if (busy) return;
    busy = true;
    try {
      if (allow && ask.local?.previewRequest) previews?.reserve(ask.local.previewRequest);
      await answer(
        ask,
        allow,
        remember,
        launchScope,
        allow && ask.launch && selected >= 0 ? selected : undefined,
        allow && ask.local?.pullRequest ? step : privateChoice
      );
      if ((ask.local?.downloads || ask.local?.commands) && allow)
        window.dispatchEvent(new Event('uuli-download-access'));
      if (ask.local?.pages && remember) window.dispatchEvent(new Event('uuli-page-access'));
    } catch (error) {
      const status = error instanceof Refused ? error.status : undefined;
      toast(
        status === 404
          ? 'This request is no longer available. Check the chat for updates.'
          : status === 403
            ? 'Uuli couldn’t verify this window while a command was running. Try again when it stops.'
            : status === 401
              ? 'Uuli couldn’t verify this window. Reopen Uuli to reconnect.'
              : 'Uuli couldn’t confirm your choice. Check the chat before trying again.'
      );
    }
    busy = false;
  }
</script>

{#snippet parameters()}
  {#if fields.length}
    <dl class="action-detail text-small flex flex-col gap-1.5">
      {#each fields as f (f.name)}
        {const long = $derived(!ask.local && f.value.length > SHORT)}
        <div class="flex flex-col gap-0.5">
          <dt class="text-content-muted">{f.name}</dt>
          <dd>
            <pre
              class="bg-surface-inset max-h-80 overflow-auto rounded-8 px-2 py-1.5 font-mono break-words whitespace-pre-wrap">{long &&
              !whole[f.name]
                ? `${f.value.slice(0, SHORT)}…`
                : f.value}</pre>
            {#if long}
              <button
                type="button"
                class="pressable text-content-muted hover:text-content-primary text-caption mt-0.5 rounded-4"
                aria-expanded={!!whole[f.name]}
                onclick={() => (whole[f.name] = !whole[f.name])}
              >
                {whole[f.name] ? 'Show less' : `Show all ${f.value.length} characters`}
              </button>
            {/if}
          </dd>
        </div>
      {/each}
    </dl>
    {#if ask.cut}
      <p class="text-content-muted text-caption">
        It is longer than a card can show. The rest is not shown here.
      </p>
    {/if}
  {:else if !ask.once}
    <p class="text-content-muted text-caption">It would send nothing.</p>
  {/if}
{/snippet}

{#if ask.local?.fileReview && ask.chat}
  <ChangeCard set={ask.local.fileReview} chat={ask.chat} wholeSet={false} />
{:else if ask.local?.planChange}
  <ActionCard
    {busy}
    icon="branch"
    approval
    label="Plan change"
    title={ask.local.title}
    meta={ask.local.detail}
  >
    <dl class="grid gap-2.5 text-small wrap-anywhere">
      {#each fields as field (field.name)}
        <div>
          <dt class="text-caption text-content-muted">{field.name}</dt>
          <dd class="whitespace-pre-wrap">{field.value}</dd>
        </div>
      {/each}
    </dl>
    <div class="flex items-center justify-end gap-2">
      <Button size="sm" disabled={busy} onclick={() => reply(true)}>Apply change</Button>
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => reply(false)}>
        Keep plan
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.orchestration}
  <OrchestrationCard
    review={ask.local.orchestration}
    title={ask.local.title}
    detail={ask.local.detail}
    source={where ? ask.where : undefined}
    {busy}
    {reply}
  />
{:else if ask.local?.credential}
  {const prompt = $derived(ask.local.credential)}
  <ActionCard
    {busy}
    icon="key"
    approval
    label="Credential request"
    title={ask.local.title}
    meta={ask.local.detail}
  >
    {#if prompt.setupSteps?.length}
      <div class="grid gap-1 text-small">
        <h4 class="font-medium">
          Where to find your values <span class="text-caption text-content-secondary">
            · AI guidance
          </span>
        </h4>
        <ol class="list-decimal ps-5 space-y-1 text-content-secondary wrap-anywhere">
          {#each prompt.setupSteps as step}<li>{step}</li>{/each}
        </ol>
        <p class="font-medium">Enter values only in this form. Keep them out of chat.</p>
      </div>
    {/if}
    {#if prompt.cliSetup}
      {#key ask.id}<CliSetup {ask} setup={prompt.cliSetup} cancel={() => void reply(false)} />{/key}
    {:else}
      {#key ask.id}<CredentialForm
          {prompt}
          folders={prompt.folders}
          cancel={() => void reply(false)}
          save={async (_service, _target, choice) => {
            await answer(ask, true, false, undefined, undefined, choice);
            return true;
          }}
        />{/key}
    {/if}
  </ActionCard>
{:else if ask.questions}
  {#key ask.id}<QuestionCard {ask} questions={ask.questions} />{/key}
{:else if ask.chats}
  {#key ask.code}<HandoffCard {ask} batch={ask.chats} />{/key}
{:else if ask.launch}
  <ActionCard {busy} icon="app" label="App permission" title={'Open ' + ask.launch.app + '?'}>
    {#if ask.launch.choices.length > 1}
      <div class="text-small flex flex-col gap-1">
        Choose the application
        <Dropdown
          class="w-full"
          label="Choose the application"
          bind:value={selected}
          options={[
            { value: -1, label: 'Select an installed copy', disabled: true },
            ...ask.launch.choices.map((name, i) => ({ value: i, label: name }))
          ]}
        />
      </div>
    {:else}
      <p class="text-small text-content-secondary wrap-anywhere">{ask.launch.choices[0]}</p>
    {/if}
    {#if ask.launch.target}<p class="action-detail text-small copyable wrap-anywhere">
        {ask.launch.target}
      </p>{/if}
    <p class="text-small text-content-secondary">
      Remembered permission covers direct requests naming this app and any file or folder. You can
      forget it in Settings.
    </p>
    <div class="action-footer">
      <Button size="sm" disabled={busy || needsChoice} onclick={() => void reply(true)}>
        Open once
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || needsChoice}
        onclick={() => void reply(true, false, 'chat')}
      >
        {scopeLabels.chat}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy || needsChoice}
        onclick={() => void reply(true, false, 'always')}
      >
        <Icon name="rocket" size={16} class="inline-block align-text-bottom" /> Always allow this app
      </Button>
      <Button size="sm" variant="quiet" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.upload}
  {const file = $derived(ask.upload)}
  <ActionCard
    {busy}
    icon="file"
    label="Linear upload"
    title={'Upload ' + file.marker + ' to Linear?'}
    meta={file.format + ' · ' + Math.ceil(file.bytes / 1024) + ' KB · For ' + file.issue}
  >
    <p class="text-small text-content-muted">
      This shares the file with Linear. Posting the comment uses your existing permissions.
      {#if file.remember}
        Always allow covers future checked attachments for this issue with {ask.profileLabel ??
          'this profile'}.{/if}
    </p>
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>Upload once</Button>
      {#if file.remember}
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onclick={() => void reply(true, true)}
        >
          <Icon name="rocket" size={16} class="inline-block align-text-bottom" /> Always allow uploads
          to {file.issue}
        </Button>
      {/if}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.setting}
  <ActionCard
    {busy}
    icon="key"
    label="Chat permission"
    title={ask.local.title}
    meta={scope[ask.local.setting]}
  >
    <p class="text-small text-content-secondary">{ask.local.detail}</p>
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>
        {scopeLabels.continue}
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.pullRequest}
  {const mr = $derived(ask.local.pullRequest.service === 'GitLab')}
  {const abbr = $derived(mr ? 'MR' : 'PR')}
  <ActionCard
    {busy}
    icon="layers"
    label={(ask.local.pullRequest.service ?? 'GitHub') + ' · ' + ask.local.detail}
    title={ask.local.title}
  >
    <dl class="text-small grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {#each fields as field (field.name)}
        <dt class="text-content-muted">{field.name}</dt>
        <dd class="min-w-0 wrap-anywhere" dir="ltr">{field.value}</dd>
      {/each}
    </dl>
    <fieldset class="grid gap-1" disabled={busy}>
      <legend class="text-small font-medium mb-1">How far should Uuli go?</legend>
      {#each steps.filter((o) => !ask.local?.pullRequest?.service || o !== 'ci') as option, i}
        <label
          class="flex items-center gap-2 cursor-pointer rounded-8 px-2 py-1.5 text-small {step ===
          option
            ? 'bg-accent-surface text-accent-label'
            : 'hover:bg-surface-card-hover'}"
        >
          <input
            type="radio"
            name={'pull-' + ask.id}
            checked={step === option}
            onchange={() => (chosen = { id: ask.id, step: option })}
            class="accent-accent"
          />
          <span>{i + 1}. {pullSteps[option].replace('PR', abbr)}</span>
        </label>
      {/each}
    </fieldset>
    <p class="text-small text-content-secondary">
      {#if step === 'create'}
        Push this commit and open or update the {abbr}. Stop there.
      {:else if step === 'checks'}
        Open or update the {abbr} and report check results. Leave merging to you.
      {:else if step === 'merge'}
        Open or update the {abbr}, watch checks and merge this commit when green. Stop at merge.
      {:else}
        Open or update the {abbr}, merge when green and follow GitHub Actions on the merged commit.
        A passing workflow alone cannot confirm a release.
      {/if}
      {#if merges(step)}
        Repository rules may deploy on merge.{/if}
      {#if step !== 'create'}
        Watch for up to 24 hours while Uuli is open.{/if}
    </p>
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>
        {merges(step)
          ? 'Approve ' + abbr + ' and merge when green'
          : step === 'checks'
            ? 'Create ' + abbr + ' and monitor'
            : 'Create ' + abbr + ' only'}
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.nativeCli}
  <ActionCard {busy} icon="terminal" label="Saved CLI" title={ask.local.title}>
    <p class="text-small text-content-secondary">{ask.local.detail}</p>
    <dl class="action-detail grid gap-2 text-small">
      {#each fields as field (field.name)}
        <div>
          <dt class="text-caption text-content-muted font-semibold">{field.name}</dt>
          <dd class="whitespace-pre-wrap wrap-anywhere" dir="ltr">{field.value}</dd>
        </div>
      {/each}
    </dl>
    <div class="flex flex-wrap gap-2">
      {#if ask.local.developer}
        <Button
          variant="primary"
          size="sm"
          disabled={busy}
          onclick={() => void reply(true, false, undefined, 'always')}
        >
          {scopeLabels.folder}
        </Button>
      {/if}
      <Button
        variant={ask.local.developer ? 'secondary' : 'primary'}
        size="sm"
        disabled={busy}
        onclick={() => void reply(true)}
      >
        {scopeLabels.session}
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        Decline
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.nativeWork}
  <ActionCard {busy} icon="terminal" label="Auto · Work session" title={ask.local.title}>
    <p class="text-small text-content-secondary">{ask.local.detail}</p>
    <dl class="action-detail grid gap-2 text-small">
      {#each fields as field (field.name)}
        <div>
          <dt class="text-caption text-content-muted font-semibold">{field.name}</dt>
          <dd class="whitespace-pre-wrap wrap-anywhere" dir="ltr">{field.value}</dd>
        </div>
      {/each}
    </dl>
    <p class="text-small text-content-secondary">
      Only use this for trusted code. Commands can use signed-in accounts, read personal files,
      deploy or delete remote resources and spend money. File contents and output can go directly to {ask
        .local.nativeWork} without Uuli’s filters or Undo.
    </p>
    <p class="text-caption text-content-muted">
      {#if fields.some((f) => f.name.startsWith('Keychain overrides'))}Uuli passes these credentials
        only to the listed tools and their children. They can read this checkout and use the
        internet. Your AI receives filtered results.{' '}{/if}Switch modes or end this work session
      to turn it off.
    </p>
    {#if ask.local.developer}
      <p class="text-small text-content-secondary">
        Developer Mode lets all compatible AI profiles use their own tools and the listed
        connections in this folder’s project. New chats here and in inheriting subfolders use Auto
        and isolated worktrees. Your provider reviews commands automatically and can use project
        settings and MCP servers. Commands can run under your account on this {platform.words
          .computer}. The provider may keep session history. Preview servers keep separate
        permissions. Turn it off in Folder Settings.
      </p>
    {/if}
    <div class="action-footer">
      {#if ask.local.developer}
        <Button
          size="sm"
          disabled={busy}
          onclick={() => void reply(true, false, undefined, 'always')}
        >
          Enable Developer Mode and continue
        </Button>
      {/if}
      <Button
        variant={ask.local.developer ? 'secondary' : 'primary'}
        size="sm"
        disabled={busy}
        onclick={() => void reply(true)}
      >
        Use {ask.local.nativeWork} this session
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        Keep Uuli controls
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.macCommand || ask.local?.nativeCommand}
  <ActionCard
    {busy}
    icon="terminal"
    label={ask.local.detail +
      ' · ' +
      (platform.os === 'linux' ? 'Computer' : platform.words.computer) +
      ' access'}
    title={ask.local.title}
  >
    <dl class="text-small grid min-w-0 gap-1">
      {#each fields as field (field.name)}
        <dt class="text-caption text-content-muted font-semibold">{field.name}</dt>
        <dd class="min-w-0 mb-1 wrap-anywhere whitespace-pre-wrap" dir="ltr">
          {#if field.name === 'Command' || field.name === 'Request'}<code
              class="action-detail block whitespace-pre-wrap wrap-anywhere"
            >
              {field.value}
            </code>{:else}{field.value}{/if}
        </dd>
      {/each}
    </dl>
    <p class="text-small text-content-secondary">
      This runs as you. It can change files outside the project, use signed-in accounts, send data
      or spend tokens. {ask.local.nativeCommand
        ? 'Uuli Undo does not cover this action.'
        : 'Undo only covers tracked project files.'}
    </p>
    {#if ask.local.nativeCommand && ask.local.repeat}
      {#if ask.local.repeat.suggestSession}
        <p class="text-small text-content-primary">
          You’ve approved this twice. <strong>{scopeLabels.session}</strong> covers this exact command
          in this folder until the session ends.
        </p>
      {/if}
      <p class="text-caption text-content-muted">
        {#if !ask.local.repeat.suggestSession}Session approval covers this exact command in this
          folder.{/if}
        {#if ask.local.repeat.prefix}
          Prefix approval covers <code>{ask.local.repeat.prefix}</code> alone or with any of these
          arguments. <code class="wrap-anywhere">{ask.local.repeat.flags}</code>
        {/if}
      </p>
    {/if}
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>
        {ask.local.nativeCommand ? scopeLabels.once : 'Run once and continue'}
      </Button>
      {#if ask.local.repeat}
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={() => void reply(true, false, undefined, 'session')}
        >
          {scopeLabels.session}
        </Button>
        {#if ask.local.repeat.prefix}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => void reply(true, false, undefined, 'prefix')}
          >
            Allow {ask.local.repeat.prefix} variants this session
          </Button>
        {/if}
      {/if}
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.commands}
  <ActionCard
    {busy}
    icon="key"
    label="Work session"
    title={ask.local.title}
    meta={ask.local.detail}
  >
    <p class="text-small text-content-secondary">
      Checks and commands can read and edit files here until the session ends. Downloads need
      separate approval.
    </p>
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>
        {scopeLabels.continue}
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.downloads}
  <ActionCard
    {busy}
    icon="key"
    label="Work session"
    title={ask.local.title}
    meta={ask.local.detail}
  >
    <code class="action-detail text-small wrap-anywhere whitespace-pre-wrap">
      {ask.fields[0]?.value}
    </code>
    <p class="text-small text-content-secondary">
      {#if ask.local.workerSetup}
        Install dependencies in this working copy with package scripts off. Only this command can
        download packages.
      {:else}
        Run this command and allow package and Git downloads in this checkout until the session
        ends.
      {/if}
    </p>
    {#if ask.local.enable}
      <p class="text-small text-content-secondary">
        This also turns on install requests in Settings. Installing tools still requires approval.
      </p>
    {/if}
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>
        {ask.local.workerSetup
          ? ask.local.enable
            ? 'Enable requests and install once'
            : 'Install once'
          : ask.local.enable
            ? 'Enable requests and allow downloads'
            : 'Allow downloads and continue'}
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.pages}
  <ActionCard {busy} icon="key" label="A web page" title={ask.local.title}>
    <PageOptions
      profileLabel={ask.profileLabel}
      {busy}
      choose={(answer) =>
        void reply(answer !== 'no', answer === 'chat' ? 'chat' : answer === 'always')}
    />
  </ActionCard>
{:else if ask.local?.navigation}
  <ActionCard
    {busy}
    icon="key"
    label="Computer use"
    title={ask.local.title}
    meta={ask.local.detail}
  >
    <p class="text-caption text-content-secondary">
      Always allow applies across chats with {ask.profileLabel ?? 'this AI profile'}.
    </p>
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>{scopeLabels.once}</Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onclick={() => void reply(true, 'chat')}
      >
        {scopeLabels.chat}
      </Button>
      <Button variant="secondary" size="sm" disabled={busy} onclick={() => void reply(true, true)}>
        <Icon name="rocket" size={16} class="inline-block align-text-bottom" />
        {scopeLabels.always}
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if ask.local?.skills}
  <ActionCard {busy} icon="key" label="Skills" title={ask.local.title} meta={ask.local.detail}>
    <p class="text-caption text-content-secondary">
      Always allow applies across chats with {ask.profileLabel ?? 'this AI profile'}.
    </p>
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>{scopeLabels.once}</Button>
      <Button variant="secondary" size="sm" disabled={busy} onclick={() => void reply(true, true)}>
        <Icon name="rocket" size={16} class="inline-block align-text-bottom" /> Always allow skills
      </Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else if copy}
  <ActionCard {busy} icon="key" label="Chat settings" title={copy.title} meta={copy.detail}>
    {#if setup?.setting !== 'connector-reconnect'}
      <p class="text-small text-content-muted">
        Applies across chats with {ask.profileLabel ?? 'this profile'}. Turn off in Settings → AI
        providers.
      </p>
    {/if}
    <div class="action-footer">
      <Button size="sm" disabled={busy} onclick={() => void reply(true)}>{copy.action}</Button>
      <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
        {scopeLabels.no}
      </Button>
    </div>
  </ActionCard>
{:else}
  <ActionCard
    {busy}
    icon="key"
    label={ask.local?.folderSettings
      ? 'Folder settings'
      : ask.local?.trusted
        ? 'Outside the sandbox'
        : ask.local?.internet
          ? 'Development server'
          : ask.local?.connectionWrite
            ? 'Connected tool'
            : ask.local?.preview === 'inspect-preview'
              ? 'Preview inspection'
              : ask.local?.privatePreview
                ? 'Private access in Auto'
                : ask.connection
                  ? 'Connected tool'
                  : ask.chat && !ask.once
                    ? 'Permission for this chat'
                    : 'One-time permission'}
    title={ask.local?.title ?? `${readable(ask.tool)} on ${ask.connection?.label ?? ask.server}?`}
  >
    {#if where}<p class="text-content-muted text-caption">From: {ask.where}</p>{/if}
    {#if ask.local}<p class="text-small text-content-muted">{ask.local.detail}</p>{/if}
    {#if summary.length}
      <dl class="grid gap-2 text-small">
        {#each summary as field}
          <div>
            <dt class="text-caption text-content-secondary">{readable(field.name)}</dt>
            <dd class="copyable whitespace-pre-wrap wrap-anywhere">
              {field.value.length > 180 ? field.value.slice(0, 180) + '…' : field.value}
            </dd>
          </div>
        {/each}
      </dl>
    {/if}

    {#if ask.local}{@render parameters()}{:else}
      <details class="min-w-0 text-small">
        <summary class="cursor-pointer font-medium text-accent-label">Technical details</summary>
        <p class="my-2 copyable font-mono wrap-anywhere">{ask.tool}</p>
        {@render parameters()}
      </details>
      {#if ask.cut}<p class="text-caption text-content-secondary">
          Some arguments are too long to show in full.
        </p>{/if}
    {/if}
    {#if ask.connection && ask.profileLabel}<p class="text-caption text-content-secondary">
        Always allow applies to all {ask.connection.label} tools across chats with {ask.profileLabel}.
      </p>{/if}
    {#if confirming && ask.connection}
      <p class="text-small">
        Allow all {ask.connection.label} tools ({ask.connection.host}) across chats with this {ask
          .connection.provider} profile? This approves pending {ask.connection.label} requests in this
        turn and future reads, edits and deletions without asking again. Change this in Settings → AI
        providers.
      </p>
      <div class="action-footer">
        <Button size="sm" disabled={busy} onclick={() => void reply(true, true)}>
          <Icon name="rocket" size={16} class="inline-block align-text-bottom" />
          {scopeLabels.always}
        </Button>
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => (confirming = false)}>
          Back
        </Button>
      </div>
    {:else}
      <p class="text-content-muted text-caption">
        {#if ask.local?.setupPreview}
          Saving adds this configuration to the folder. Private access is for this run only.
        {:else if ask.local?.connectionWrite}Saved access applies to this tool and account,
          including different arguments.{:else if ask.local?.privatePreview}
          {#if ask.local.preview === 'inspect-preview'}Session access includes later clicks and form
            entries on this running preview. It ends when the preview stops or the work session
            ends.
          {:else if ask.local.privatePreview.revisionOnly}This permission ends when the revision,
            configuration or session changes.
          {:else}Always allow saves access for this configuration across this folder’s chats.
            External or unverified pull requests still ask.{/if}
        {:else}Allow it only if it is what you asked for. Words from messages or pages can try to
          steer your AI.{/if}
      </p>
      <div class="action-footer">
        {#if ask.local?.setupPreview}
          <Button size="sm" disabled={busy} onclick={() => void reply(true)}>Start once</Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => void reply(true, false, undefined, 'save')}
          >
            Save and start
          </Button>
        {:else if ask.local?.privatePreview}
          <Button
            size="sm"
            disabled={busy}
            onclick={() =>
              void reply(
                true,
                false,
                undefined,
                ask.local?.privatePreview?.sessionDefault ? 'session' : undefined
              )}
          >
            {ask.local.privatePreview.sessionDefault ? scopeLabels.session : scopeLabels.once}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() =>
              void reply(
                true,
                false,
                undefined,
                ask.local?.privatePreview?.sessionDefault ? undefined : 'session'
              )}
          >
            {ask.local.privatePreview.sessionDefault ? scopeLabels.once : scopeLabels.session}
          </Button>
          {#if !ask.local.privatePreview.revisionOnly}
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onclick={() => void reply(true, false, undefined, 'always')}
            >
              <Icon name="rocket" size={16} />
              {ask.local.connectionWrite ? scopeLabels.folder : scopeLabels.always}
            </Button>{/if}
        {:else}<Button size="sm" disabled={busy} onclick={() => void reply(true)}>
            {allowWords}
          </Button>{/if}
        {#if ask.local?.command}
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onclick={() => void reply(true, true)}
          >
            <Icon name="rocket" size={16} /> Always allow this command
          </Button>
        {/if}
        {#if ask.connection}
          <Button variant="secondary" size="sm" disabled={busy} onclick={() => (confirming = true)}>
            <Icon name="rocket" size={16} class="inline-block align-text-bottom" /> Always allow all {ask
              .connection.label} tools
          </Button>
        {/if}
        <Button variant="quiet" size="sm" disabled={busy} onclick={() => void reply(false)}>
          {scopeLabels.no}
        </Button>
      </div>
    {/if}
  </ActionCard>
{/if}
