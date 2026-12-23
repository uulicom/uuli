<script lang="ts">
  import { platform } from '#lib/platform.svelte.ts';
  import { clock, dateWords, dueWords, weekdayOf, WEEKDAYS, type Day } from '@uuli/contract';
  import { untrack } from 'svelte';
  import { flip } from 'svelte/animate';
  import { slide } from 'svelte/transition';
  import type { MomentsToForget } from '#lib/api.ts';
  import { itemSaves, saveItem } from '#lib/keepers/nudge.ts';
  import { startChat } from '#lib/chats/store.svelte.ts';
  import DayRibbon from '#lib/day/DayRibbon.svelte';
  import {
    dayRevision,
    dayTabs,
    emptyTodayLine,
    linuxAppTime,
    linuxDayLine,
    linuxProjectCount,
    pageDetail
  } from '#lib/day/lines.ts';
  import KeeperRow from '#lib/keepers/KeeperRow.svelte';
  import KeepOrForget from '#lib/memory/KeepOrForget.svelte';
  import { PRIVATE_ITEM, type KeeperView } from '#lib/keepers/types.ts';
  import { plural } from '#lib/settings/words.ts';
  import { watch } from '#lib/shell/watch.svelte.ts';
  import Button from '#lib/ui/Button.svelte';
  import Chip from '#lib/ui/Chip.svelte';
  import Empty from '#lib/ui/Empty.svelte';
  import Icon, { type IconName } from '#lib/ui/Icon.svelte';
  import { FLIP, leave, ms as msec, settle, smoothHeight } from '#lib/ui/motion.ts';
  import Page from '#lib/ui/Page.svelte';
  import Section from '#lib/ui/Section.svelte';
  import { toast } from '#lib/ui/toast.svelte.ts';
  import TitlesOffer from './TitlesOffer.svelte';

  /**
   * Your day. It answers "where did today go?": the totals in a sentence, the day as one ribbon,
   * then the hours as Uuli noted them, and what it kept. Anything can be discarded: one line, one
   * group, or a whole hour.
   */
  interface Moment {
    id: string;
    at: string;
    source: string;
    app: string | null;
    kind: string;
    title: string;
    detail: string | null;
    who: string | null;
    conversation: string | null;
    from_me: boolean;
    minutes: number | null;
    /** A covering rule names it: its words show as "Private item" until its line is clicked. */
    covered?: true;
  }

  /**
   * The day shown (null until the first answer: the day the user is in now), the user day it is
   * now (`current`, which after midnight still holds the small hours), and the calendar's date that
   * every day word counts from (`today`), as on Home and Your list. All are the server's, so the
   * page never works out a day.
   */
  let date = $state<Day | null>(null);
  let today = $state<Day | null>(null);
  let current = $state<Day | null>(null);
  let moments = $state<Moment[]>([]);
  /** Covered lines the user clicked open, by id: shown until the page is left. */
  let unveiled = $state<Record<string, boolean>>({});
  /**
   * The moments as the page draws them: a covered one says "Private item" in every word a group,
   * a preview or the ribbon would take from it, until its line is clicked
   * (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
   */
  const drawn = $derived(
    moments.map((m): Moment =>
      m.covered && !unveiled[m.id]
        ? { ...m, title: PRIVATE_ITEM, detail: m.detail ? PRIVATE_ITEM : null, who: null }
        : m
    )
  );
  let keepers = $state<KeeperView[]>([]);
  let days = $state<{ day: Day; n: number }[]>([]);
  let openGroup = $state<string | null>(null);
  let loaded = $state(false);

  let request = 0;
  async function readDay(asked: Day | null) {
    const ticket = ++request;
    const r = await fetch(asked ? `/api/day?date=${asked}` : '/api/day').catch(() => null);
    if (!r) return;
    if (!r.ok) return;
    const j = (await r.json()) as {
      day: Day;
      today: Day;
      current: Day;
      moments: Moment[];
      keepers: KeeperView[];
      days: { day: Day; n: number }[];
    };
    // A tab change, Discard or Undo can overtake an earlier background read.
    if (ticket !== request) return;
    date = j.day;
    today = j.today;
    current = j.current;
    moments = j.moments;
    keepers = j.keepers;
    days = j.days;
    loaded = true;
  }
  const load = () => readDay(date);

  /** The day tabs, oldest first, said against the server's today. */
  const tabs = $derived(
    today
      ? dayTabs(
          days.map((d) => d.day),
          today,
          date
        )
      : []
  );
  const todayNoon = $derived(today ? new Date(`${today}T12:00:00`) : null);

  // The shell already checks the watcher on focus and every 20 seconds.
  // Follow its changes on the current day only. The server handles the 4 AM boundary.
  const revision = $derived(platform.os === 'linux' ? dayRevision(watch.view) : '');
  $effect(() => {
    void revision;
    untrack(() => {
      if (date === null || date === current) void readDay(null);
    });
  });
  // Rows that are simply here when the screen opens do not play in or glide.
  $effect(() => settle());

  interface Group {
    key: string;
    kind: 'messages' | 'focus' | 'pages' | 'files' | 'event' | 'agent';
    title: string;
    sub: string;
    ids: string[];
    lines: Moment[];
    minutes?: number;
  }

  const HOUR = 3_600_000;

  /**
   * The day, hour by hour: conversations, time in apps, sites, files and events, grouped. An hour
   * is keyed by the instant it starts, since the day runs past midnight to 4 AM and a clock change
   * can bring an hour round twice.
   */
  const hours = $derived.by(() => {
    const byHour = new Map<number, Moment[]>();
    for (const m of drawn) {
      const start = new Date(m.at);
      start.setMinutes(0, 0, 0);
      const h = start.getTime();
      byHour.set(h, [...(byHour.get(h) ?? []), m]);
    }
    return [...byHour]
      .sort((a, b) => a[0] - b[0])
      .map(([h, ms]) => {
        const groups: Group[] = [];
        for (const e of ms.filter((m) => m.kind === 'event'))
          groups.push({
            key: e.id,
            kind: 'event',
            title: e.title,
            sub: e.detail ?? 'Calendar',
            ids: [e.id],
            lines: [e]
          });
        const apps = new Map<string, Moment[]>();
        for (const f of ms.filter((m) => m.kind === 'focus'))
          apps.set(f.app ?? '', [...(apps.get(f.app ?? '') ?? []), f]);
        for (const [app, list] of apps) {
          const min = list.reduce((s, x) => s + (x.minutes ?? 0), 0);
          groups.push({
            key: `focus:${h}:${app}`,
            kind: 'focus',
            title: app,
            // Window titles need a separate opt-in. Linux also shows when
            // each visit started without asking for any extra access.
            sub: list.find((x) => x.detail)?.detail?.split(' · ')[0] ?? 'App in front',
            ids: list.map((x) => x.id),
            lines: platform.os === 'linux' ? list : list.filter((x) => x.detail),
            minutes: min
          });
        }
        const convs = new Map<string, Moment[]>();
        for (const m of ms.filter((x) => x.kind === 'message' || x.kind === 'alert')) {
          const k = `${m.app}|${m.conversation}`;
          convs.set(k, [...(convs.get(k) ?? []), m]);
        }
        for (const [k, list] of convs) {
          const first = list[0];
          const where = list.find((x) => !x.from_me)?.title ?? first.title;
          groups.push({
            key: `msg:${h}:${k}`,
            kind: 'messages',
            title: where,
            sub: `${first.app} · ${list.length} message${list.length > 1 ? 's' : ''}${list.some((x) => x.from_me) ? ', you replied' : ''}`,
            ids: list.map((x) => x.id),
            lines: list
          });
        }
        const sites = new Map<string, Moment[]>();
        for (const v of ms.filter((x) => x.kind === 'visit'))
          sites.set(v.detail ?? v.title, [...(sites.get(v.detail ?? v.title) ?? []), v]);
        if (sites.size)
          groups.push({
            key: `pages:${h}`,
            kind: 'pages',
            title:
              [...sites.keys()].slice(0, 4).join(', ') +
              (sites.size > 4 ? ` and ${sites.size - 4} more` : ''),
            sub: `${[...sites.values()].flat().length} page${[...sites.values()].flat().length === 1 ? '' : 's'}`,
            ids: [...sites.values()].flat().map((x) => x.id),
            lines: [...sites.values()].flat()
          });
        const agents = ms.filter((x) => x.kind === 'agent');
        if (agents.length)
          groups.push({
            key: `agent:${h}`,
            kind: 'agent',
            title: [...new Set(agents.map((a) => a.detail ?? a.title))].join(', '),
            sub: platform.os === 'linux' ? linuxProjectCount(agents.length) : 'AI coding session',
            ids: agents.map((x) => x.id),
            lines: platform.os === 'linux' ? agents : []
          });
        const files = ms.filter((x) => x.kind === 'file');
        if (files.length)
          groups.push({
            key: `files:${h}`,
            kind: 'files',
            title: [...new Set(files.map((f) => f.title))].slice(0, 4).join(', '),
            sub: `${files.length} file${files.length > 1 ? 's' : ''} changed`,
            ids: files.map((x) => x.id),
            lines: files
          });
        return { h, groups };
      });
  });

  /** "Wednesday, 25 Nov". */
  const label = $derived(date ? `${WEEKDAYS[weekdayOf(date)]}, ${dateWords(date)}` : '');
  const isToday = $derived(date === null || date === current);
  const total = $derived({
    messages: moments.filter((m) => m.kind === 'message' || m.kind === 'alert').length,
    minutes: Math.round(
      moments.filter((m) => m.kind === 'focus').reduce((s, m) => s + (m.minutes ?? 0), 0)
    ),
    pages: moments.filter((m) => m.kind === 'visit').length
  });

  /** Minutes in words: "42 min", "1h 5m". */
  const dur = (min: number) => {
    if (platform.os === 'linux') return linuxAppTime(min);
    const m = Math.round(min);
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`;
  };
  const lede = $derived(
    !loaded
      ? ' '
      : moments.length
        ? platform.os === 'linux'
          ? linuxDayLine(moments)
          : `${plural(total.messages, 'message')}, ${plural(total.pages, 'page')} and ${
              total.minutes >= 60
                ? `${Math.floor(total.minutes / 60)}h ${total.minutes % 60}m`
                : `${total.minutes}m`
            } in apps. Only what happened while Uuli was noting your day.`
        : `Nothing noted ${isToday ? 'yet today' : 'on this day'}.`
  );

  /** Forgets a line, a group or an hour in one request, so one Undo brings all of it back. */
  const forget = (what: MomentsToForget) =>
    saveItem(itemSaves.discard(what), { reload: load, toast });

  const discard = (ids: string[]) => forget({ ids });

  /** Forgets the hour that starts at the instant `h`. */
  const discardHour = (h: number) =>
    forget({ from: new Date(h).toISOString(), to: new Date(h + HOUR).toISOString() });

  const ICON: Record<Group['kind'], IconName> = {
    messages: 'message',
    focus: 'app',
    pages: 'globe',
    files: 'file',
    event: 'calendar',
    agent: 'sparkle'
  };

  /** A conversation's first line, as a preview. */
  const preview = (g: Group) => {
    const l = g.lines[0];
    if (g.kind !== 'messages' || !l?.detail) return '';
    return `${l.from_me ? 'You' : (l.who ?? l.title)}: ${l.detail}`;
  };

  const HIDE = 'pressable hide-until-hover focus-visible:opacity-100';
  const DANGER =
    'text-content-muted hover:text-status-danger-label hover:bg-status-danger-surface focus-visible:text-status-danger-label';
</script>

{#snippet words(g: Group)}
  {@const first = openGroup === g.key ? '' : preview(g)}
  <span class="min-w-0 flex-1">
    <span class="text-body block truncate font-medium">{g.title}</span>
    <span class="text-content-muted text-small block truncate">{g.sub}</span>
    {#if first}
      <span class="text-content-secondary text-small mt-0.5 block truncate">{first}</span>
    {/if}
  </span>
{/snippet}

<Page title={isToday ? 'Your day so far' : label} {lede} width="wide">
  {#snippet actions()}
    {#if platform.os === 'linux' && watch.view?.chatSetup}
      <a href="/settings#track" class="text-accent-label text-small font-semibold hover:underline">
        Day settings
      </a>
    {:else if platform.os !== 'linux' || (loaded && watch.view && (watch.view.daySource !== 'none' || moments.length || keepers.length))}
      <Button
        onclick={() =>
          startChat(
            isToday ? 'Tell me about my day' : `Tell me about ${label}`,
            date ? `day:${date}` : undefined
          )}
      >
        <Icon name="sparkle" size={16} />
        Tell me about {isToday ? 'my day' : 'this day'}
      </Button>
    {/if}
  {/snippet}

  {#if tabs.length > 1}
    <div class="-mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Pick a day">
      {#each tabs as d (d)}
        <Chip
          pressed={d === date}
          onclick={() => {
            date = d;
            openGroup = null;
            void load();
          }}
        >
          {dueWords({ day: d }, todayNoon ?? new Date())}
        </Chip>
      {/each}
    </div>
  {/if}

  {#if platform.os !== 'linux' || (isToday && watch.view?.collecting && watch.view.daySource === 'apps')}
    <TitlesOffer />
  {/if}

  {#if moments.length && (platform.os !== 'linux' || moments.some((m) => m.kind === 'focus'))}
    {#key date}
      <section class="card settle-in px-4 pt-4 pb-3.5" aria-label="The day at a glance">
        <DayRibbon moments={drawn} />
      </section>
    {/key}
  {/if}

  <div class="grid grid-cols-1 gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,1fr)_21rem]">
    <Section title="Hour by hour">
      {#if hours.length}
        <ol class="flex flex-col gap-3" use:smoothHeight>
          {#each hours as { h, groups } (h)}
            <!-- Below 640 px the hour sits above its card, so the card keeps the page's width. -->
            <li
              class="group/hour grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-[3.75rem_minmax(0,1fr)]"
              animate:flip={FLIP}
              out:leave
            >
              <div
                class="flex flex-col items-start gap-1 pt-3.5 max-sm:flex-row max-sm:items-center max-sm:gap-3 max-sm:pt-0"
              >
                <h3 class="text-content-muted text-small font-medium tabular-nums">
                  {clock(new Date(h))}
                </h3>
                <button
                  type="button"
                  class="{HIDE} {DANGER} text-caption -ms-1.5 rounded-6 px-1.5 py-1 text-start font-medium group-focus-within/hour:opacity-100 group-hover/hour:opacity-100"
                  onclick={() => discardHour(h)}
                  title="Forget everything Uuli noted in this hour"
                >
                  Forget this hour
                </button>
              </div>
              <ul class="card flex min-w-0 flex-col p-1.5">
                {#each groups as g (g.key)}
                  {@const open = openGroup === g.key}
                  <li class="row group/row" animate:flip={FLIP} out:leave>
                    <div
                      class="relative flex items-center gap-3 py-2 ps-2.5 pe-2.5 max-sm:flex-wrap"
                    >
                      <span
                        class="bg-surface-inset text-content-secondary flex size-8 shrink-0 items-center justify-center self-start rounded-8"
                        aria-hidden="true"
                      >
                        <Icon name={ICON[g.kind]} size={16} />
                      </span>
                      {#if g.lines.length}
                        <!-- The whole line opens it: the button's hit area covers the row's head. -->
                        <button
                          type="button"
                          class="flex min-w-0 flex-1 rounded-6 text-start after:absolute after:inset-0 after:rounded-10"
                          aria-expanded={open}
                          onclick={() => (openGroup = open ? null : g.key)}
                        >
                          {@render words(g)}
                        </button>
                      {:else}
                        {@render words(g)}
                      {/if}
                      {#if platform.os === 'linux' && g.kind === 'focus' && g.minutes}
                        <span class="text-content-secondary text-small shrink-0 tabular-nums">
                          {dur(g.minutes)}
                        </span>
                      {/if}
                      <!-- Keep the whole collapsed row available for opening it. -->
                      {#if platform.os !== 'linux' || !g.lines.length || open}
                        <span
                          class="contents max-sm:order-last max-sm:flex max-sm:basis-full max-sm:justify-end"
                        >
                          <button
                            type="button"
                            class="pressable {platform.os === 'linux'
                              ? ''
                              : HIDE} {DANGER} text-small relative h-7 shrink-0 rounded-8 px-2 font-medium group-focus-within/row:opacity-100 group-hover/row:opacity-100"
                            onclick={() => discard(g.ids)}
                            title="Forget this"
                          >
                            Discard
                          </button>
                        </span>
                      {/if}
                      {#if g.lines.length}
                        <Icon
                          name="chevron-right"
                          size={15}
                          class="text-content-muted ease-out-soft transition-[rotate] duration-(--motion-fast) {open
                            ? 'rotate-90'
                            : 'rtl:rotate-180'}"
                        />
                      {:else if g.kind === 'focus' && g.minutes}
                        <span
                          class="bg-surface-inset hidden h-1 w-24 shrink-0 overflow-hidden rounded-full sm:block"
                          aria-hidden="true"
                        >
                          <span
                            class="bg-accent grow-in block h-full rounded-full"
                            style:inline-size="{Math.max(
                              4,
                              Math.min(100, (g.minutes / 60) * 100)
                            )}%"
                          ></span>
                        </span>
                        <span
                          class="text-content-secondary text-small min-w-12 shrink-0 text-end tabular-nums"
                        >
                          {dur(g.minutes)}
                        </span>
                      {/if}
                    </div>
                    {#if open}
                      <ul
                        class="flex flex-col gap-0.5 ps-[3.375rem] pe-1.5 pb-2"
                        transition:slide={{ duration: msec(200) }}
                      >
                        {#each g.lines.slice(0, 30) as l (l.id)}
                          <li class="flex items-start gap-3" animate:flip={FLIP} out:leave>
                            <span
                              class="text-content-muted text-caption w-14 shrink-0 pt-1.5 tabular-nums"
                            >
                              {clock(new Date(l.at))}
                            </span>
                            <p class="copyable text-small min-w-0 flex-1 py-1 break-words">
                              {#if l.covered && !unveiled[l.id]}
                                <button
                                  type="button"
                                  class="pressable text-content-secondary text-start"
                                  aria-label="Show this private item"
                                  onclick={() => (unveiled[l.id] = true)}
                                >
                                  {PRIVATE_ITEM}
                                </button>
                              {:else if g.kind === 'messages'}
                                <b class="font-semibold">
                                  {l.from_me ? 'You' : (l.who ?? l.title)}
                                </b>
                                <span class="text-content-secondary">{l.detail}</span>
                              {:else if g.kind === 'focus'}
                                <span class="text-content-secondary">
                                  {l.detail ?? (l.minutes ? dur(l.minutes) : '')}
                                </span>
                              {:else if g.kind === 'agent'}
                                {l.detail ?? l.title}
                              {:else}
                                {l.title}
                                {#if g.kind === 'pages'}
                                  {@const site = pageDetail(l.title, l.detail)}
                                  {#if site}
                                    <span class="text-content-muted">· {site}</span>
                                  {/if}
                                {/if}
                              {/if}
                            </p>
                            {#if g.kind === 'pages'}
                              <!-- One page, or its whole site: kept private or forgotten for good. -->
                              <KeepOrForget target={{ moment: l.id }} compact onchanged={load} />
                            {/if}
                            <button
                              type="button"
                              class="{DANGER} pressable flex size-7 shrink-0 items-center justify-center rounded-6"
                              onclick={() => discard([l.id])}
                              aria-label="Discard this line"
                              title="Discard this line"
                            >
                              <Icon name="x" size={14} />
                            </button>
                          </li>
                        {/each}
                      </ul>
                    {/if}
                  </li>
                {/each}
              </ul>
            </li>
          {/each}
        </ol>
      {:else if loaded}
        <Empty icon="day" title="Nothing noted {isToday ? 'yet today' : 'on this day'}.">
          {#if isToday && watch.view?.daySource === 'none' && !watch.view.paused}
            <a href="/settings#choices" class="text-accent-label underline">Choose sources</a>
            to note app time, site visits, Claude Code projects or changes in selected folders.
          {:else if isToday && watch.view?.collecting && watch.view.daySource === 'apps'}
            Uuli checks for the active app about every 20 seconds. Time appears after you switch
            apps. Some Linux desktops and apps don’t share which window is active.
          {:else}
            {isToday
              ? emptyTodayLine(watch.view)
              : 'Uuli was not noting your day then, or you discarded what it noted.'}
          {/if}
        </Empty>
      {/if}
    </Section>

    <aside class="min-w-0">
      <Section
        title="Kept from {isToday ? 'today' : 'this day'}"
        count={keepers.length || undefined}
      >
        {#each keepers as k (k.id)}
          <KeeperRow {k} onchange={load} compact />
        {:else}
          {#if loaded}
            <Empty icon="bookmark" title="Nothing kept from this day.">
              Asks, promises, problem reports and plans Uuli finds show up here. Dismiss anything it
              got wrong.
            </Empty>
          {/if}
        {/each}
      </Section>
    </aside>
  </div>
</Page>
