<script lang="ts">
  import { settingsSections } from '#lib/capabilities.ts';
  import { AGENT_CONTEXT } from '#lib/agent-context.ts';
  import { platform } from '#lib/platform.svelte.ts';
  import type { AgentChoice, DetectedAgent, Guardrail, ReaderGroup } from '@uuli/contract';
  import { onMount } from 'svelte';
  import { flip } from 'svelte/animate';
  import { api, READ_FAILED, saveRule, type WelcomeAgent } from '#lib/api.ts';
  import Button from '#lib/ui/Button.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon from '#lib/ui/Icon.svelte';
  import { FLIP, glideFrom, glideTo, land, leave, settle } from '#lib/ui/motion.ts';
  import Page from '#lib/ui/Page.svelte';
  import Toggle from '#lib/ui/Toggle.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import { runSave } from '#lib/ui/undo.ts';
  import CollectionSettings from '#lib/settings/CollectionSettings.svelte';
  import Notices from '#lib/settings/Notices.svelte';
  import VoiceSettings from '#lib/settings/VoiceSettings.svelte';
  import Setup from '#lib/flow/Setup.svelte';
  import AgentTools from '#lib/settings/AgentTools.svelte';
  import LiveReads from '#lib/settings/LiveReads.svelte';
  import LiveWrites from '#lib/settings/LiveWrites.svelte';
  import LiveInstalls from '#lib/settings/LiveInstalls.svelte';
  import LiveCalendar from '#lib/settings/LiveCalendar.svelte';
  import PillSees from '#lib/settings/PillSees.svelte';
  import AnswersWith from '#lib/settings/AnswersWith.svelte';
  import AiKnowsNames from '#lib/settings/AiKnowsNames.svelte';
  import AiSeesList from '#lib/settings/AiSeesList.svelte';
  import AiAccess from '#lib/settings/AiAccess.svelte';
  import YourData from '#lib/settings/YourData.svelte';
  import Reactions from '#lib/settings/Reactions.svelte';
  import Slipping from '#lib/settings/Slipping.svelte';
  import ChatDebug from '#lib/settings/ChatDebug.svelte';
  import ReadChoices from '#lib/settings/ReadChoices.svelte';
  import ReadSources from '#lib/settings/ReadSources.svelte';
  import FolderModes from '#lib/settings/FolderModes.svelte';
  import KeptPrivate from '#lib/settings/KeptPrivate.svelte';
  import RuleReaders from '#lib/settings/RuleReaders.svelte';
  import OwnSetup from '#lib/settings/OwnSetup.svelte';
  import WhatLeft from '#lib/settings/WhatLeft.svelte';
  import WhatUuliLearns from '#lib/settings/WhatUuliLearns.svelte';
  import WhatChanged from '#lib/settings/WhatChanged.svelte';
  import WritingStudy from '#lib/settings/WritingStudy.svelte';

  /** The computer's own words: "this Mac", "this PC". */
  const w = $derived(platform.words);

  const CATEGORY_WORDS: Record<string, string> = {
    money: 'Money: banks, bills, taxes, investing, insurance',
    health: 'Health: medical, therapy, diagnoses',
    location: 'Where you live and where you are',
    'home-security': 'Home security and cameras',
    children: 'Children and anything about them',
    relationships: 'Relationships and dating',
    religion: 'Religion',
    politics: 'Politics',
    sexuality: 'Sexuality',
    'career-move': 'Job searches and career moves',
    'other-people': "Other people's employment and HR",
    legal: 'Legal matters',
    body: 'Fitness and your body',
    credentials: 'Passwords, keys and secrets',
    // Not a rule: a message on your list that looked written to steer an AI.
    'aimed-at-an-ai': 'Messages written to steer an AI'
  };

  let builtins = $state<Guardrail[]>([]);
  let rules = $state<Guardrail[]>([]);
  /** A new rule: its topic, who it is kept from, and who may still know. */
  let phrase = $state('');
  let groups = $state<ReaderGroup[]>(['anyone I write to']);
  let keptFrom = $state('');
  let mayKnow = $state('');
  let adding = $state(false);

  /** The groups a new rule can keep its topic from, a box each. */
  const GROUPS: { key: ReaderGroup; label: string }[] = [
    { key: 'anyone I write to', label: 'Anything written for someone else' },
    { key: 'work', label: 'Work people' },
    { key: 'family', label: 'Family' },
    { key: 'clients', label: 'Clients' },
    { key: 'friends', label: 'Friends' }
  ];

  /** Names typed with commas between, each once. */
  const names = (typed: string): string[] => [
    ...new Set(
      typed
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
    )
  ];
  let agents = $state<DetectedAgent[]>([]);
  let status = $state<
    Record<string, { connected?: boolean; keyNote?: boolean; busy?: boolean; message?: string }>
  >({});
  /** Set once the AI logins have been looked for, so "none found" is not said too early. */
  let clients = $state<WelcomeAgent[]>([]);
  let agentsLoaded = $state(false);
  let liveReads = $state(true);
  /** The AI Uuli answers with, as stored when the logins were looked for. */
  let saved = $state<AgentChoice | undefined>();
  let savedLogin = $state<string | null>(null);

  /** The sections, in order: the list at the side, and the part in view as you scroll. */
  const PARTS = $derived(settingsSections(w));
  let at = $state<(typeof PARTS)[number]['id']>('day');
  let root = $state<HTMLElement | undefined>();
  // Rules that are simply here when the screen opens do not play in; one you add does.
  $effect(() => settle());

  function jump(id: string, behavior: ScrollBehavior = 'smooth') {
    document.getElementById(id)?.scrollIntoView({ behavior, block: 'start' });
  }

  // Which section is at the top of the sheet, so the list at the side marks it.
  $effect(() => {
    const scroller = root?.closest('main');
    if (!scroller) return;
    const spy = () => {
      const top = scroller.getBoundingClientRect().top + 120;
      let now: typeof at = 'day';
      for (const p of PARTS) {
        const el = document.getElementById(p.id);
        if (el && el.getBoundingClientRect().top <= top) now = p.id;
      }
      // At the very end the last section may never reach the top: mark it anyway.
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4)
        now = PARTS[PARTS.length - 1].id;
      at = now;
    };
    scroller.addEventListener('scroll', spy, { passive: true });
    return () => scroller.removeEventListener('scroll', spy);
  });

  /** "Money: banks, bills" as a name and what it covers. */
  function category(g: Guardrail): { name: string; covers: string } {
    return nameAndCovers(CATEGORY_WORDS[g.category ?? ''] ?? g.phrase);
  }

  /** A category's short name ("Money"), for what a request held back. */
  const heldName = (c: string) => nameAndCovers(CATEGORY_WORDS[c] ?? c).name;

  function nameAndCovers(words: string): { name: string; covers: string } {
    const i = words.indexOf(': ');
    if (i < 0) return { name: words, covers: '' };
    const rest = words.slice(i + 2);
    return { name: words.slice(0, i), covers: rest[0].toUpperCase() + rest.slice(1) };
  }

  async function load() {
    const g = await api.guardrails();
    builtins = g.builtins;
    rules = g.rules;
  }

  onMount(loadClients);

  async function loadClients() {
    // A link from elsewhere ("/settings#connect") lands on its section.
    if (location.hash) setTimeout(() => jump(location.hash.slice(1), 'instant'), 250);
    try {
      await load();
      const s = await api.sources();
      agents = s.agents.filter((a) => a.path);
      saved = s.saved?.agent;
      savedLogin = s.savedLogin;
      clients = (await api.detectedAgents()).filter((a) => a.path && a.profiles.length);
      for (const client of clients) {
        const agent = agents.find((a) => a.cli === client.cli);
        for (const profile of client.profiles)
          profile.account = agent?.profiles.find((p) => p.dir === profile.dir)?.account ?? null;
      }
      agentsLoaded = true;
      for (const a of clients)
        for (const p of a.profiles) {
          status[`${a.cli}|${p.dir}`] = {};
          if (!p.setup) check(a.cli, p.dir);
        }
    } catch {
      toast(READ_FAILED);
    }
  }

  /**
   * A Claude login whose settings file still holds Uuli's key asks for Connect again. An
   * answer without `keyInFile` (a server that does not read the file) is no note: the answer is
   * typed as maybe missing it, and the `boolean` return makes passing that on a type error.
   */
  function keyNote(cli: string, r: Partial<Awaited<ReturnType<typeof api.connected>>>): boolean {
    return cli === 'claude' && r.keyInFile === true;
  }

  function check(cli: string, dir: string) {
    const key = `${cli}|${dir}`;
    const before = status[key];
    void api
      .connected(cli, dir)
      .then((r) => {
        if (status[key] !== before) return;
        status[key] = {
          ...status[key],
          message: r.message ?? before?.message,
          connected: r.connected,
          keyNote: keyNote(cli, r)
        };
      })
      // Not knowing is not a fault to show: the card stays as it is while unknown, with Connect.
      .catch(() => {});
  }

  /** Every save of a rule goes through here, so each one that deleted something says how many. */
  async function save(g: Partial<Guardrail>) {
    const line = await saveRule(g);
    if (line) toast(line);
  }

  /**
   * The switch shows the press at once, and a refused save puts back what is stored. Reading the
   * rules again alone would not move it back: the stored value is the one it showed before.
   */
  async function toggleBuiltin(g: Guardrail, enabled: boolean) {
    g.enabled = enabled;
    if (!(await runSave(() => save({ id: g.id, enabled }), toast))) g.enabled = !enabled;
    await load();
  }

  /** A refused rule says so and keeps what was typed in the boxes, to try again. */
  async function add() {
    if (!phrase.trim()) return;
    adding = true;
    const rule = {
      phrase: phrase.trim(),
      groups,
      people: names(keptFrom),
      except: names(mayKnow)
    };
    if (await runSave(() => save(rule), toast)) {
      phrase = '';
      keptFrom = '';
      mayKnow = '';
      groups = ['anyone I write to'];
    }
    adding = false;
    await load();
  }

  async function remove(id: string) {
    await runSave(() => api.deleteGuardrail(id), toast);
    await load();
  }

  async function connect(cli: WelcomeAgent['cli'], dir: string) {
    const key = `${cli}|${dir}`;
    status[key] = { ...status[key], busy: true, message: '' };
    const done = await runSave(() => api.connect({ cli, profileDir: dir }), toast);
    status[key] = done
      ? { connected: done.value.ok, busy: false, message: done.value.message }
      : { ...status[key], busy: false };
    // Read again, so the note goes only once the settings file no longer holds the key.
    check(cli, dir);
  }
  const devProfile = import.meta.env.DEV && import.meta.env.VITE_UULI_DESKTOP_DEV;
</script>

{#snippet heading(title: string, about: string)}
  <div>
    <h2 class="text-heading font-semibold">{title}</h2>
    <p class="text-content-muted text-small mt-0.5 max-w-[38rem]">{about}</p>
  </div>
{/snippet}

<Page
  title="Settings"
  width="mid"
  lede="What Uuli reads, how it sounds, what stays private and from whom, and which AI may ask it about you."
>
  <div bind:this={root} class="gap-10 lg:grid lg:grid-cols-[11rem_minmax(0,1fr)]">
    <nav class="sticky top-4 hidden flex-col gap-0.5 self-start lg:flex" aria-label="Sections">
      {#each PARTS as p (p.id)}
        <a
          href="#{p.id}"
          class="text-small pressable relative isolate -ms-2.5 flex h-7.5 items-center rounded-8 px-2.5 font-medium {at ===
          p.id
            ? 'text-content-primary'
            : 'text-content-secondary hover:text-content-primary hover:bg-surface-card'}"
          aria-current={at === p.id ? 'location' : undefined}
          onclick={(e) => {
            e.preventDefault();
            jump(p.id);
          }}
        >
          {#if at === p.id}
            <span
              class="bg-surface-inset absolute inset-0 -z-10 rounded-8"
              in:glideTo={{ key: 'part' }}
              out:glideFrom={{ key: 'part' }}
              aria-hidden="true"
            ></span>
          {/if}
          {p.label}
        </a>
      {/each}
    </nav>

    <div class="flex min-w-0 flex-col gap-10">
      <section id="day" class="flex scroll-mt-6 flex-col gap-3" aria-label="Noting your day">
        {@render heading(
          'Noting your day',
          `Every two minutes Uuli notes new messages and chat alerts, pages you visit, files you change in your places, the app in front and your calendar. It all stays on this ${w.computer}.`
        )}
        <CollectionSettings />
        <Notices />
        <Slipping />
      </section>

      <section id="connect" class="flex scroll-mt-6 flex-col gap-3" aria-label="Your AI">
        {@render heading(
          'Your AI',
          devProfile
            ? 'Choose the AI that answers in Uuli Dev.'
            : 'What the AI login you picked for Uuli may use, and which AI may ask Uuli about you.'
        )}
        <div class="card divide-border-subtle divide-y">
          {#if agentsLoaded}<AnswersWith {agents} {saved} {savedLogin} />{/if}
          {#if !devProfile}<AgentTools save />{/if}
          <LiveReads bind:checked={liveReads} save />
          <LiveWrites readsOn={liveReads} save />
          <LiveInstalls />
          <LiveCalendar />
          <PillSees />
          <OwnSetup />
        </div>

        <div class="mt-3">
          <h3 class="text-body font-semibold">Connect your AI</h3>
          <p class="text-content-muted text-small mt-0.5 max-w-[38rem]">
            {#if devProfile}
              Dev uses your existing sign-in. Other AI sessions can only ask the installed Uuli for
              context.
            {:else}
              Connect your agent to Uuli's local MCP server so it can look up your work, commitments
              and preferences. Your agent can check your sharing rules before writing for someone
              else.
            {/if}
          </p>
        </div>
        {#if clients.length}
          <ul class="card divide-border-subtle divide-y">
            {#each clients as a (a.cli)}
              {#each a.profiles as p (p.dir)}
                {@const s = status[`${a.cli}|${p.dir}`] ?? {}}
                <li class="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                  <div class="min-w-0 flex-1 basis-40">
                    <div class="text-body font-medium">{a.label}</div>
                    <div class="text-content-muted text-small mt-0.5 truncate">
                      {p.label}{p.account ? ` · ${p.account}` : ''}
                    </div>
                  </div>
                  {#if p.setup}
                    <span class="text-small">Run <code>{p.setup}</code> in Terminal.</span>
                    <Button size="sm" variant="secondary" onclick={loadClients}>Retry</Button>
                  {:else}
                    {#if s.connected}
                      <span
                        class="text-status-success-label text-small flex shrink-0 items-center gap-1.5 font-medium"
                      >
                        <Icon name="check" size={14} stroke={2.2} /> Connected
                      </span>
                    {/if}
                    <Button
                      size="sm"
                      variant={s.connected ? 'quiet' : 'secondary'}
                      busy={s.busy}
                      onclick={() => connect(a.cli, p.dir)}
                    >
                      {s.connected ? 'Reconnect' : 'Connect'}
                    </Button>
                  {/if}
                  {#if s.message}
                    <p class="text-content-secondary text-small w-full">{s.message}</p>
                  {/if}
                  {#if s.keyNote}
                    <p class="text-content-secondary text-small w-full">
                      Press Connect again so your AI app stops keeping Uuli's key in its settings
                      file.
                    </p>
                  {/if}
                </li>
              {/each}
            {/each}
          </ul>
        {:else if agentsLoaded}
          <Empty icon="chat" title="No AI found on this {w.computer} yet.">
            Install and sign in to one, then come back here to connect it.
          </Empty>
        {/if}
        <details class="text-small">
          <summary class="text-content-secondary cursor-pointer">
            Instructions for your agent
          </summary>
          <p class="text-content-muted mt-2">
            Add this to the project instructions your agent reads, such as AGENTS.md for Codex or
            CLAUDE.md for Claude Code.
          </p>
          <pre
            class="text-content-secondary my-2 whitespace-pre-wrap select-all">{AGENT_CONTEXT}</pre>
          <Button
            variant="quiet"
            onclick={async () => {
              try {
                await navigator.clipboard.writeText(AGENT_CONTEXT);
                toast('Agent instructions copied.');
              } catch {
                toast('Select the instructions above to copy them.');
              }
            }}
          >
            Copy instructions
          </Button>
        </details>
        <AiSeesList />
        <AiKnowsNames />
        <AiAccess />
        <ChatDebug />
      </section>

      <section id="learns" class="flex scroll-mt-6 flex-col gap-3" aria-label="What Uuli learns">
        {@render heading(
          'What Uuli learns',
          'Whether Uuli learns from your chats, and what it may read of what you type to your AI. What it learned is on What matters.'
        )}
        <WhatUuliLearns />
        <div class="card">
          <WritingStudy />
        </div>
      </section>

      <section id="voice" class="flex scroll-mt-6 flex-col gap-3" aria-label="Uuli's voice">
        {@render heading(
          "Uuli's voice",
          `Uuli speaks with your ${w.computer}'s own voice. For a richer one, bring your own ElevenLabs key.`
        )}
        <VoiceSettings />
        <Reactions />
      </section>

      <section id="permissions" class="flex scroll-mt-6 flex-col gap-3" aria-label="Permissions">
        {@render heading(
          `${w.computer} permissions`,
          `What ${w.settingsApp} lets Uuli read and do. Uuli never flips a switch: each button opens ${w.settingsApp}, and everything it reads stays on this ${w.computer}.`
        )}
        <Setup />
      </section>

      <section id="rules" class="flex scroll-mt-6 flex-col gap-3" aria-label="Your rules">
        {@render heading(
          'Your rules',
          'A topic, in your own words, and who must not learn it. Your AI reads every rule and leaves the topic out of what it writes for them. It still reads the topic itself, so it can help you with it.'
        )}
        <div class="card divide-border-subtle divide-y">
          <form
            class="flex flex-col gap-2 px-4 py-3"
            onsubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <div class="flex flex-wrap items-center gap-2">
              <input
                bind:value={phrase}
                placeholder="For example: anything about my kids"
                aria-label="The topic, in your own words"
                class="field copyable text-body h-8.5 min-w-0 flex-1 basis-56 px-3"
              />
              <Button type="submit" busy={adding} disabled={!phrase.trim()}>Add</Button>
            </div>
            <fieldset class="flex flex-wrap gap-x-3 gap-y-1">
              <legend class="text-content-muted text-small mb-1">Kept from</legend>
              {#each GROUPS as g (g.key)}
                <label class="text-content-secondary text-small flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    class="size-3.5 accent-(--color-accent)"
                    checked={groups.includes(g.key)}
                    onchange={(e) =>
                      (groups = e.currentTarget.checked
                        ? [...groups, g.key]
                        : groups.filter((x) => x !== g.key))}
                  />
                  {g.label}
                </label>
              {/each}
            </fieldset>
            <div class="flex flex-wrap items-center gap-2">
              <input
                bind:value={keptFrom}
                placeholder="And by name, such as Sam, Ana"
                aria-label="People it is kept from by name, separated by commas"
                class="field copyable text-small h-8 min-w-0 flex-1 basis-48 px-3"
              />
              <input
                bind:value={mayKnow}
                placeholder="Who may still know"
                aria-label="People who may still know, separated by commas"
                class="field copyable text-small h-8 min-w-0 flex-1 basis-48 px-3"
              />
            </div>
          </form>
          {#each rules as r, ri (r.id)}
            <div class="flex flex-col gap-2 px-4 py-2.5" animate:flip={FLIP} in:land out:leave>
              <div class="flex items-center gap-3">
                <span class="copyable text-body min-w-0 flex-1">{r.phrase}</span>
                <Button size="sm" variant="quiet" onclick={() => remove(r.id)}>Remove</Button>
              </div>
              <RuleReaders bind:rule={rules[ri]} />
            </div>
          {:else}
            <p class="text-content-muted text-small px-4 py-3">No rules of your own yet.</p>
          {/each}
        </div>
        <KeptPrivate onmade={() => void load()} />
      </section>

      <section id="look" class="flex scroll-mt-6 flex-col gap-3" aria-label="Private topics">
        {@render heading(
          'Private topics',
          'Turn a topic on and your AI leaves it out of anything it writes for someone else. Your AI still reads it, so it can help you with it.'
        )}
        {#if builtins.some((g) => g.enabled)}
          <p class="text-content-muted text-small">
            If you chose “Keep from your AI” during setup, review those choices here. Your AI can
            receive those topics in private answers. The switches below cover drafts for other
            people.
          </p>
        {/if}
        <p class="text-content-muted text-small">
          Passwords, keys and one-time codes are never kept or sent. That has no switch.
        </p>
        <div class="card overflow-hidden">
          <div class="-mt-px grid grid-cols-1 md:grid-cols-2">
            {#each builtins as g, i (g.id)}
              {@const c = category(g)}
              <div
                class="border-border-subtle flex items-center gap-4 border-t px-4 py-2.5 {i % 2 ===
                0
                  ? 'md:border-e'
                  : ''}"
              >
                <div class="min-w-0 flex-1">
                  <div class="text-body font-medium">{c.name}</div>
                  {#if c.covers}
                    <div class="text-content-muted text-small mt-0.5">{c.covers}</div>
                  {/if}
                </div>
                <Toggle
                  checked={g.enabled}
                  label={CATEGORY_WORDS[g.category ?? ''] ?? g.phrase}
                  onchange={(v) => toggleBuiltin(g, v)}
                />
              </div>
            {/each}
          </div>
        </div>
      </section>

      <section id="read" class="flex scroll-mt-6 flex-col gap-3" aria-label="What Uuli has read">
        {@render heading(
          'What Uuli has read',
          'Forget removes what Uuli read from a source and everything it worked out from it. Your chats and your list keep what was said in them.'
        )}
        <ReadChoices />
        <ReadSources />
        <h3 class="text-body mt-2 font-semibold">Your folders</h3>
        <FolderModes />
      </section>

      <section id="data" class="flex scroll-mt-6 flex-col gap-3" aria-label="Your data">
        {@render heading(
          'Your data',
          'Bring in what you kept in Open Brain, or save everything you told Uuli to a file only your password opens.'
        )}
        <YourData />
      </section>

      <section
        id="left"
        class="flex scroll-mt-6 flex-col gap-3"
        aria-label="What left this {w.computer}"
      >
        <h2 class="text-heading font-semibold">What left this {w.computer}</h2>
        <WhatLeft {heldName} />
      </section>

      <section id="changed" class="flex scroll-mt-6 flex-col gap-3" aria-label="What Uuli changed">
        <h2 class="text-heading font-semibold">What Uuli changed</h2>
        <WhatChanged />
      </section>
    </div>
  </div>
</Page>
