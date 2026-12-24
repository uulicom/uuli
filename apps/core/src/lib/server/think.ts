// Layer 4: one call to the user's own AI turns a compact summary of the scan into the reveal. The
// summary holds only visible items, numbers over raw lists, and no file contents. Without an AI,
// Uuli writes a plainer reveal from the same summary.
import { completedItems, validation, rejectionCounts } from './reveal/recovery.ts';
import { revealDelta, revealEffort, STORY_MS } from './reveal/request.ts';
import { revealHelp } from '#lib/capabilities.ts';
import {
  BUCKETS,
  SOURCE_KINDS,
  type AgentChoice,
  type BucketSlug,
  type HelpKind,
  type Observation,
  type RawItem,
  type RepoFacts,
  type Reveal,
  type ScriptBeat,
  type Topic,
  type Withheld
} from '@uuli/contract';
import { agentSessions } from '@uuli/funnel';
import { dur, SCREEN_TIME_SAYS, type RevealAppTime } from './apptime/context.ts';
import { callAi } from './ai/call.ts';
import { todayLine } from './today.ts';
import { openGate, type Gate } from './gate/index.ts';
import type { Part } from './gate/types.ts';
import type { RevealDiagnostics } from './reveal/diagnostics.ts';
import { firstPersonClose, NARRATION, reviewSummary } from './reveal/narration.ts';
import { revealContactNames, renderRevealNames } from './reveal/relations.ts';
import { toldSection } from './told.ts';
import { summaryKeywords, topicsSummary } from './topics-stage.ts';
import type { EntityPlan } from './understand.ts';
import type { Words } from '../platform.ts';
import { plural } from '#lib/settings/words.ts';
import { here } from './words.ts';
import { linuxObservations } from './reveal/linux.ts';
import { cueWords, type RoleDoubt } from './life/relations.ts';

export interface Findings {
  /** Visible items only. */
  items: RawItem[];
  entities: EntityPlan[];
  withheld: Withheld[];
  /** A credential-looking file the user may want put away, by type only. */
  credential: { kind: string; ageDays: number } | null;
  firstName: string | null;
  /** Topics found on this Mac from pages, searches, documents, commits and prompts. */
  topics: Topic[];
  /** Their people, as they described them on the People page (names only if they allowed). */
  sphere?: string[];
  /** The reveal gate's name for a person from Messages: a role, a name, or "contact N". */
  speak?: (name: string) => string;
  /** Each topic's bucket (by meaning, before the AI names it), for attention by area. */
  topicBuckets?: Map<string, string>;
  /** Time in front per app over the last 30 days, as a chat counts it; absent when unread. */
  appTime?: RevealAppTime;
  /** Whose role is unsettled, by name lower-cased (`life/relations.ts`): no role is named. */
  relations?: Map<string, RoleDoubt>;
  /** The run's clock: what "stopped" and "faded" are measured from. */
  now?: Date;
}

const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');

/**
 * A repo the git scanner read, with its commit count. Its other items (languages, a repo's
 * languages and libraries, single commits) carry file, library or commit counts as weight.
 */
const isRepo = (i: RawItem) => i.source === 'git' && i.kind === 'repo';

function top(items: RawItem[], pred: (i: RawItem) => boolean, n: number): RawItem[] {
  return items
    .filter(pred)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, n);
}

/** One item as a summary line: its share, then its first `max` facts, then its months. */
function factLine(i: RawItem, share?: Share, max = 5): string {
  const f = i.facts ?? {};
  const parts = Object.entries(f)
    .filter(([, v]) => v !== null && v !== '' && v !== false)
    .filter(([k]) => !/^m\d{4}-\d{2}$/.test(k) && !/^h\d{2}$/.test(k))
    .slice(0, max)
    .map(([k, v]) => `${k}=${v}`);
  const months = monthTrend(f);
  if (months) parts.push(`by month ${months}`);
  const of = share ? share(i) : '';
  return `- ${i.label} (${[of, ...parts].filter(Boolean).join(', ') || `weight=${fmt(i.weight)}`})`;
}

/** A line's share of its measure: "12% of browsing". */
type Share = (i: RawItem) => string;

/** A share function over a set: each item's weight against the set's total, in words. */
function shareOf(items: RawItem[], unit: string): Share {
  const total = items.reduce((s, i) => s + Math.max(0, i.weight), 0);
  return (i) => {
    if (!total || i.weight <= 0) return '';
    const p = (i.weight / total) * 100;
    return `${p >= 10 ? Math.round(p) : p.toFixed(1)}% of ${unit}`;
  };
}

/** The last six months of an item's mYYYY-MM facts, oldest first, for trends. */
function monthTrend(f: Record<string, unknown>): string {
  const months = Object.entries(f)
    .filter(([k]) => /^m\d{4}-\d{2}$/.test(k))
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-6)
    .map(([k, v]) => `${k.slice(1)}:${v}`);
  return months.join(' ');
}

/**
 * The days the user's own commits span ("from <day> to <day>"). A repo with none of their commits
 * has no `firstCommit` and is left out. Null when no item has both dates.
 */
function commitSpan(items: RawItem[]): string | null {
  let first: string | null = null;
  let last: string | null = null;
  for (const i of items) {
    // Typed as `RepoFacts`, so a key renamed or dropped in `REPO_FACTS` fails the type check.
    const facts: RepoFacts = i.facts ?? {};
    const from = facts.firstCommit;
    const to = facts.lastCommit;
    if (typeof from !== 'string' || typeof to !== 'string') continue;
    if (first === null || from < first) first = from;
    if (last === null || to > last) last = to;
  }
  return first && last ? `from ${first} to ${last}` : null;
}

function histogram(facts: Record<string, unknown> | undefined): string {
  if (!facts) return 'none';
  return Object.entries(facts)
    .map(([k, v]) => `${k}:${v}`)
    .join(' ');
}

/**
 * The git scanner's rhythm items of one kind, one per repo (`git-hours:<repo>`), summed: the hour
 * or weekday counts over every repo the door kept. `git-hours` is the user's own commits,
 * `git-agent-hours` those made with an AI agent. Null when there is none.
 */
function commitRhythm(items: RawItem[], kind: 'git-hours' | 'git-agent-hours' | 'git-weekdays') {
  const each = items.filter(
    (i) => i.source === 'git' && i.kind === 'rhythm' && i.key.split(':')[0] === kind && i.facts
  );
  if (!each.length) return null;
  const sum: Record<string, number> = {};
  for (const i of each)
    for (const [k, v] of Object.entries(i.facts!)) sum[k] = (sum[k] ?? 0) + Number(v);
  return sum;
}

/** The part of the day an item's h00..h23 facts lean to: "evenings". */
function dayPart(facts: Record<string, unknown>): string {
  const parts: [string, number[]][] = [
    ['mornings', [5, 6, 7, 8, 9, 10, 11]],
    ['afternoons', [12, 13, 14, 15, 16]],
    ['evenings', [17, 18, 19, 20, 21]],
    ['late at night', [22, 23, 0, 1, 2, 3, 4]]
  ];
  const score = parts.map(([, hs]) =>
    hs.reduce((s, h) => s + (Number(facts[`h${String(h).padStart(2, '0')}`]) || 0), 0)
  );
  return parts[score.indexOf(Math.max(...score))][0];
}

/** The compact summary the AI reads. About 2,000 to 3,000 tokens. */
export function summarize(f: Findings): string {
  const by = (s: string) => f.items.filter((i) => i.source === s);
  const lines: string[] = [];
  if (f.firstName) lines.push(`First name: ${f.firstName}`);
  const areas = attentionByArea(f);
  if (areas) lines.push(areas);
  const sys = by('system');
  if (sys.length)
    lines.push(`## This ${here.computer}`, ...sys.slice(0, 12).map((i) => factLine(i)));
  const installed = by('apps').filter((i) => i.kind === 'app' && i.facts?.uses === null);
  if (installed.length)
    lines.push(
      '## Installed apps (no launch counts or usage history)',
      ...installed.slice(0, 30).map((i) => factLine(i))
    );
  else lines.push('## Apps by use (Spotlight use count, last used)');
  lines.push(
    ...(() => {
      const apps = f.items.filter(
        (i) => i.source === 'apps' && i.kind === 'app' && i.facts?.uses !== null && !i.facts?.unused
      );
      const s = shareOf(apps, 'app launches');
      return top(apps, () => true, 30).map((i) => factLine(i, s));
    })()
  );
  const unused = f.items.filter((i) => i.source === 'apps' && i.facts?.unused).map((i) => i.label);
  if (unused.length)
    lines.push(`Installed but unused for 6+ months: ${unused.slice(0, 25).join(', ')}`);
  const tools = by('tools');
  if (tools.length)
    lines.push('## Tools, fonts, games', ...tools.slice(0, 25).map((i) => factLine(i)));
  const allRepos = f.items.filter(isRepo);
  const repos = top(allRepos, () => true, 15);
  const repoShare = shareOf(allRepos, 'their commits');
  if (repos.length)
    lines.push(
      "## Code: repos by the user's commits in 90 days",
      // Six facts, so a repo line keeps its folders after its first and last commit; seven with
      // its count of commits made with an agent.
      ...repos.map((i) => factLine(i, repoShare, i.facts?.agentCommits90d ? 7 : 6))
    );
  const span = commitSpan(allRepos);
  // An agent's commit at 1 AM is not the user awake at 1 AM: its hours are a line of their own.
  const withAgent = commitRhythm(f.items, 'git-agent-hours') !== null;
  for (const [kind, label] of [
    ['git-hours', withAgent ? "Commit hours, the user's own" : 'Commit hours'],
    ['git-agent-hours', "Commit hours with an AI agent (the agent's hours, not the user's)"],
    ['git-weekdays', 'Commit weekdays']
  ] as const) {
    const rhythm = commitRhythm(f.items, kind);
    if (rhythm) lines.push(`${label}${span ? `, ${span}` : ''}: ${histogram(rhythm)}`);
  }
  const agents = top(f.items, (i) => i.source === 'agents' && i.kind !== 'rhythm', 12);
  if (agents.length)
    lines.push(
      '## AI agent activity (counts from file dates only)',
      ...agents.map((i) => factLine(i))
    );
  for (const r of by('agents').filter((i) => i.kind === 'rhythm'))
    lines.push(`Agent ${r.label}: ${histogram(r.facts)}`);
  const platforms = f.items.filter((i) => i.source === 'browser' && i.kind === 'platform');
  if (platforms.length)
    lines.push(
      '## Where they spend time online (consumer platforms, visits by month and hour)',
      ...platforms.map((i) => factLine(i, shareOf(platforms, 'platform visits')))
    );
  const allDomains = f.items.filter((i) => i.source === 'browser' && i.kind === 'domain');
  const domains = top(allDomains, () => true, 35);
  const domainShare = shareOf(allDomains, 'browsing');
  if (domains.length)
    lines.push(
      '## Browser: top domains by visits in 30 days',
      ...domains.map((i) => factLine(i, domainShare))
    );
  const browsers = by('browser').filter((i) => i.kind === 'browser');
  if (browsers.length) lines.push(...browsers.map((i) => factLine(i)));
  const sites = top(f.items, (i) => i.source === 'files' && i.kind === 'download-site', 15);
  if (sites.length)
    lines.push('## Where downloads came from (last 60 days)', ...sites.map((i) => factLine(i)));
  const other = top(
    f.items,
    (i) => i.source === 'files' && i.kind !== 'file' && i.kind !== 'download-site',
    15
  );
  if (other.length) lines.push('## Files in aggregate', ...other.map((i) => factLine(i)));
  // Single file names are left out on purpose: a vivid name (a dragon print) outshines a
  // whole life. Documents reach the AI as topics, and files as counts above.
  const shots = by('screenshots');
  if (shots.length) lines.push(...shots.map((i) => factLine(i)));
  // Music, per provider: artists ranked on their own so genres and library totals never
  // crowd them out (that is why "top 10 artists" once came back with four).
  const musicLines: string[] = [];
  for (const provider of ['apple-music', 'spotify']) {
    const artists = f.items.filter(
      (i) => i.source === 'music' && i.kind === 'artist' && i.facts?.provider === provider
    );
    if (!artists.length) continue;
    const s = shareOf(
      artists,
      provider === 'spotify' ? 'their Spotify plays' : 'their Apple Music plays'
    );
    musicLines.push(
      `Top artists on ${provider === 'spotify' ? 'Spotify (recent weeks and saved tracks)' : 'Apple Music (all-time plays)'}:`,
      ...top(artists, () => true, 25).map((i) => factLine(i, s))
    );
  }
  const albums = top(f.items, (i) => i.source === 'music' && i.kind === 'album', 10);
  if (albums.length) musicLines.push('Albums by plays:', ...albums.map((i) => factLine(i)));
  const genres = top(f.items, (i) => i.source === 'music' && i.kind === 'genre', 10);
  if (genres.length) musicLines.push('Genres by plays:', ...genres.map((i) => factLine(i)));
  const musicRest = f.items.filter(
    (i) => i.source === 'music' && !['artist', 'album', 'genre', 'track'].includes(i.kind)
  );
  musicLines.push(...musicRest.slice(0, 12).map((i) => factLine(i)));
  if (musicLines.length) lines.push('## Music and podcasts', ...musicLines);

  // Messages: per app, then who they talk with most, as roles unless names are allowed.
  const chatApps = f.items.filter((i) => i.kind === 'messaging-app');
  if (chatApps.length) {
    lines.push(
      `## Messages and chats (last 90 days; read on the ${here.computer}, never quoted)`,
      ...chatApps.map((i) => `- ${i.text}`)
    );
    const convs = top(f.items, (i) => i.kind === 'conversation', 12);
    if (convs.length) {
      lines.push(
        'Who they talk with most (someone they did not describe is "contact" and a number; a chat with no contact name is "a contact"; what they are to the user only where their messages say it):'
      );
      for (const c of convs) {
        const fx = c.facts ?? {};
        // A chat with no contact name has no name to give a number to, so it stays "a contact".
        const who = fx.group
          ? 'a group chat'
          : ((fx.named ? f.speak?.(c.label) : undefined) ?? 'a contact');
        // What their messages say they are to the user: the only relationship the AI may name.
        const cue = fx.group || !fx.named ? '' : cueWords(f.relations?.get(c.label.toLowerCase()));
        lines.push(
          `- ${who} in ${fx.app}: ${fmt(Number(fx.messages))} messages, ${fmt(Number(fx.sent))} from the user, mostly ${dayPart(fx)}${cue ? `; ${cue}` : ''}`
        );
      }
    }
  }

  // The calendar: kinds of time, the week, what repeats, and what is coming.
  const cal = f.items.filter((i) => i.source === 'calendar' && i.kind !== 'event');
  if (cal.length) {
    lines.push('## Their calendar');
    lines.push(...top(cal, (i) => i.kind === 'week-shape', 1).map((i) => `- ${i.text}`));
    lines.push(...top(cal, (i) => i.kind === 'time-kind', 12).map((i) => `- ${i.text}`));
    const rec = top(cal, (i) => i.kind === 'recurring', 10);
    if (rec.length) lines.push('What repeats:', ...rec.map((i) => `- ${i.text}`));
    const next = cal.filter((i) => i.kind === 'upcoming').slice(0, 10);
    if (next.length) lines.push('Coming up:', ...next.map((i) => `- ${i.text}`));
  }

  // Creative tools: how they actually use them, measured by opens, recent projects and files.
  const creativeApps = f.items.filter((i) => i.kind === 'creative-app');
  if (creativeApps.length) {
    const s = shareOf(creativeApps, 'their creative-app opens');
    lines.push(
      '## Creative tools (opens, recent projects, files made in the last 90 days and 12 months)',
      ...top(creativeApps, () => true, 15).map((i) => factLine(i, s))
    );
  }
  const creativeWork = top(f.items, (i) => i.kind === 'creative-work', 15);
  if (creativeWork.length)
    lines.push(
      '## Creative work by format (files per month over 12 months; weeks active of the last 13)',
      ...creativeWork.map((i) => factLine(i))
    );
  const creativeRecent = top(f.items, (i) => i.kind === 'creative-recent', 30);
  if (creativeRecent.length)
    lines.push(
      '## Recent creative projects (names only)',
      ...creativeRecent.map((i) => `- ${i.label} (${i.facts?.app ?? ''})`)
    );
  const categories = f.items.filter((i) => i.kind === 'app-category');
  if (categories.length)
    lines.push(
      '## App life by category (apps installed, used, uses)',
      ...categories.map((i) => factLine(i))
    );
  if (f.appTime) {
    const { totals, screenTime } = f.appTime;
    const said = SCREEN_TIME_SAYS[screenTime];
    if (totals.length || said)
      lines.push(
        '## App time, last 30 days (time in front per app, the hour most in front, days used)',
        ...totals
          .slice(0, 20)
          .map(
            (t) =>
              `- ${t.app}: ${dur(t.ms)}, most at ${String(t.peakHour).padStart(2, '0')}:00, on ${t.days} days`
          ),
        ...(said ? [said] : [])
      );
  }
  const devices = f.items.filter((i) => i.kind === 'device');
  if (devices.length)
    lines.push(
      `## Devices they use with this ${here.computer}`,
      ...devices.slice(0, 20).map((i) => factLine(i))
    );
  const recents = top(
    f.items,
    (i) => i.kind === 'recent-project' || i.kind === 'recent-doc' || i.kind === 'workspace',
    25
  );
  if (recents.length)
    lines.push(
      '## What they open in their apps (recent projects, documents, workspaces; names only)',
      ...recents.map((i) => factLine(i))
    );
  if (f.entities.length) {
    lines.push('## Words that tie sources together (an entity seen in several sources)');
    lines.push(
      ...f.entities
        .slice(0, 30)
        .map((e) => `- ${e.token}: in ${e.sources.join(' + ')} (${e.itemIds.length} items)`)
    );
  }
  if (f.sphere?.length)
    lines.push(
      '## Their people (from Photos, each relationship in their own words; never infer more)',
      ...f.sphere
    );
  const topicLines = topicsSummary(f.topics, f.now);
  if (topicLines) lines.push(topicLines);
  if (f.credential) {
    lines.push(
      `## One helpful thing: a ${f.credential.kind} sits in a scanned folder (${f.credential.ageDays} days old). Mention its type only.`
    );
  }
  return lines.join('\n');
}

/**
 * Where their attention goes: each bucket's share of the topics, plus each app's share of time in
 * front, so a vivid detail never outranks a life.
 */
function attentionByArea(f: Findings): string {
  const byBucket = new Map<string, number>();
  for (const t of f.topics) {
    const b = f.topicBuckets?.get(t.id) ?? 'other';
    byBucket.set(b, (byBucket.get(b) ?? 0) + t.weight);
  }
  const total = [...byBucket.values()].reduce((s, n) => s + n, 0);
  const lines: string[] = [];
  if (total > 0) {
    lines.push(
      '## Where their attention goes (share of everything read, searched, written and committed in 6 months)'
    );
    for (const [b, n] of [...byBucket.entries()].sort((a, c) => c[1] - a[1])) {
      lines.push(`- ${b}: ${Math.round((n / total) * 100)}%`);
    }
  }
  const apps = f.appTime?.totals ?? [];
  const inFront = apps.reduce((s, t) => s + t.ms, 0);
  if (inFront > 0) {
    lines.push('## App time share, last 30 days (the truest measure of attention)');
    for (const t of apps.slice(0, 12))
      lines.push(`- ${t.app}: ${Math.round((t.ms / inFront) * 100)}% (${dur(t.ms)})`);
  }
  return lines.join('\n');
}

export const revealSystem = (
  w: Words
): string => `You are Uuli. You have just read the user's ${w.computer}, on the ${w.computer}: which apps they use and how often, what they browse, search, watch, follow, read, listen to, make and write, grouped into named topics, plus their code and AI activity. You get summaries, and under "Word for word" short passages of real text from what they read, wrote and were sent. Your job: show them who they are, so well that they think "my AI actually knows me".

Rules:
Tell a connected story with a recurring thread and natural transitions. Keep dates in evidence only. Never recite a timeline or use chapter labels as spoken transitions.
1. Be specific and true. Every observation cites evidence with exact numbers from the summary, and names its source.
2. This is partial coverage. Never infer the primary use of the computer. Prefer independent sources that agree about the same recurring subject (confidence "high"); a guess from one source becomes a question in "questions", asked as one guess "Yes" or "Not quite" answers ("Do you bake for the market on Saturdays?"), never a choice between two ("for the market, or just for friends?"). Then rank everything by share of attention, using the shares in the summary ("12% of browsing", "Where their attention goes"). Something under about 2% of its measure is a detail: it may appear once inside a chapter or as the contrast beat, never as a chapter, a chapter's lead or the headline, however vivid or well confirmed it is.
3. Never mention anything about money, health, location, home security, children, relationships, religion, politics, sexuality, job searches, other people's employment, legal matters or bodies, even if you can infer it. The guardrails already removed most of it; if something slipped through, leave it out. Rule 11 is the one exception: the people they described themselves.
4. Plain words, short sentences, second person ("you"). No em-dashes. No hype words. Warm, a little playful, never creepy.
5. Write in chapters, one per side of the person, as many as the data supports (usually 5 to 8), strongest by independent evidence first, each with as many distinct observations as the evidence supports. Count replies about one event as one occasion and use it in at most one observation across chapters. Frequent contact does not make individual stories recurring. A single occasion never leads, supports high confidence or appears in the Mirror, headline, suggestions or close. Give personal routines, interests, people and work fair consideration. A shorter reveal is fine. When there are search topics, one chapter is "What's on your mind" (what they research and think about, most recent first by the dates given; say when with those dates, and never say "yesterday", "today" or "just" unless a date given is that day). Give every observation "attention" (0 to 1, your estimate of its share of their attention from the summary's shares) and "chapterId". Each chapter has a short human "title", a one-line "subtitle", its "observationIds" in order, and its "attention". Write about the whole person, not their job: most people are not builders, and even builders have a life. Give interests, taste, habits and what they watch, read, follow and shop for at least as much room as work; when the summary is mostly work, look harder at the topics, platforms, music, apps and files for the rest of them. Never infer anything about a private person they look at online. Each has "highlights": 1 to 4 short numbers or words worth showing large.
6. The script is spoken aloud and speaks the highlights only, 90 to 150 seconds: open (greet by first name only if the evidence gives it); then for each chapter, a "chapter" beat (its chapterId and one short spoken line that opens it) followed by its strongest one or two observation beats (each with its observationId and chapterId); one playful contrast, one question (the best guess from "questions", word for word), the helpful thing if there is one (as an offer, and in "help" with its kind: large-files for disk space or big files, credential-file for a key or secrets file, other for anything else; ${revealHelp}), and a close. Never mention what was held back or how much. Written for the ear: no file names, round numbers unless an exact one is funnier.
7. "headline": two sentences that capture who they are, drawn from the chapters with the most attention. "headlineRestsOn" gives, for each headline sentence in order, the ids of the observations it rests on; say nothing in the headline those observations do not say. Each chapter's "restsOn" gives the ids of the observations its subtitle rests on.
8. Topics are the deepest signal: what the user reads, researches, writes and asks about. Name every topic in "topics" (a short, specific, human name like "Tauri window dragging" or "3D printed dragons", never just its keywords) with its bucket. At least two observations must come from topics, and if a topic's months show a clear rise or fall, make one observation about how their interests changed over time (their seasons). Searches show rabbit holes: name one if it is safe and true. Each observation gives "about": the ids of the topics it rests on, as the topic lines give them ("topic-3f2a"), or none.
11. When "Their people" is in the summary, you may speak warmly of the people in their life using only what they told you (the relationship, the years, how often they appear); never guess at anyone's age, health, feelings or private life, and use a name only where the summary gives one.
12. "Messages and chats" and "Their calendar" are read on the ${w.computer} and summarised; speak of who they talk with only as the summary names them ("your partner", "contact 3", "a contact", "a group chat"), and say what a conversation is about only as far as its passages show it. Prefer the supplied name or numbered contact label in narration. The ${w.computer} restores the name for the listener. A role in parentheses is context. A greeting or family nickname can belong to another speaker’s perspective. It cannot supply a name or establish either person’s relationship to the user. Calendar titles may be named; their rhythm (how full the week is, what repeats, what is coming) is often the most telling part.
10. Include a chapter with id "mirror", titled "What your world says about you", with up to 5 observations that are not facts they know but what the pattern underneath says: a tension between two things they do, a rhythm they may not notice, what is growing and fading, what they research and never start, a strength they may undervalue. Each with evidence and one line of why in "why". Kind and honest, never a diagnosis, nothing a guardrail covers, no guesses about other people. Speculative ones get confidence "low". It is the last chapter, and the script gives it a chapter beat and its strongest insight.
13. "Word for word" is real text from their ${w.computer}: their documents, pages, searches, prompts and messages. Use it to be specific: a few quoted words can make an observation land, and its evidence names the source and date of the passage. Never invent a quote or put words in anyone's mouth. Quote another person only briefly and kindly. When two passages disagree, say so rather than choosing one. Rule 3 holds for passages too.
14. Get the basics right: their work, who someone is to them, and whether something still goes on. State a basic only when two sources agree or their own messages say it. Their work is what their calendar, their messages and their time show, never what a few AI prompts or pages are about: a prompt is one task. A topic marked "stopped" or "older part quiet" is something they used to do: say "used to" and when it last showed ("the last page was about four months ago"), which is not when they stopped, never the present tense, and never a season as if it comes back each year. The latest word wins over how often: one message that says something ended, moved or split outweighs months of the old pattern. Say what someone is to them ("your mum", "a friend", "your cousin") only in the words the summary gives that person; otherwise say what you do together, and never ask who someone is to them. Who does a job comes from words that say they do it: getting a club's results, talking about them, or a file or AI prompt that tidies them does not make them the one who keeps them, and the person who sends them most likely does. Never narrow who someone is to one child or one thing ("Sam's other parent") when the evidence names more ("the kids at Lee's"). Who matters most comes from what the words show, never from how often someone writes, and never ask for a name to call someone. When a basic other than a relationship is unsure, ask it in "questions" as one guess, never as a flat claim in a chapter or the headline.
${NARRATION}
9. "categories": for every app, site, download site and entity word in the summary, the bucket it belongs to (${BUCKETS.map((b) => `${b.slug}: ${b.about}`).join('; ')}). Use what you know about each app or site. Leave out anything you cannot place.`;
const SYSTEM = revealSystem(here);

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'chapters', 'observations', 'questions', 'script', 'categories'],
  properties: {
    headline: { type: 'string' },
    name: { type: 'string' },
    chapters: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'subtitle', 'observationIds', 'attention'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          bucket: { type: 'string', enum: BUCKETS.map((b) => b.slug) },
          observationIds: { type: 'array', items: { type: 'string' } },
          restsOn: { type: 'array', items: { type: 'string' } },
          attention: { type: 'number' }
        }
      }
    },
    observations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'claim',
          'evidence',
          'why',
          'confidence',
          'bucket',
          'attention',
          'chapterId'
        ],
        properties: {
          id: { type: 'string' },
          claim: { type: 'string' },
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['source', 'detail'],
              properties: {
                source: { type: 'string', enum: [...SOURCE_KINDS] },
                detail: { type: 'string' }
              }
            }
          },
          why: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          bucket: { type: 'string', enum: BUCKETS.map((b) => b.slug) },
          highlights: { type: 'array', items: { type: 'string' } },
          attention: { type: 'number' },
          chapterId: { type: 'string' },
          about: { type: 'array', items: { type: 'string' } }
        }
      }
    },
    headlineRestsOn: {
      type: 'array',
      items: { type: 'array', items: { type: 'string' } }
    },
    questions: { type: 'array', items: { type: 'string' } },
    help: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'kind'],
      properties: {
        text: { type: 'string' },
        kind: { type: 'string', enum: ['large-files', 'credential-file', 'other'] }
      }
    },
    script: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind', 'text'],
        properties: {
          id: { type: 'string' },
          kind: {
            type: 'string',
            enum: ['open', 'chapter', 'observation', 'contrast', 'question', 'help', 'close']
          },
          text: { type: 'string' },
          observationId: { type: 'string' },
          chapterId: { type: 'string' }
        }
      }
    },
    topics: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'bucket'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          bucket: { type: 'string', enum: BUCKETS.map((b) => b.slug) }
        }
      }
    },
    categories: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'bucket'],
        properties: {
          label: { type: 'string' },
          bucket: { type: 'string', enum: BUCKETS.map((b) => b.slug) }
        }
      }
    }
  }
} as const;

export type AgentReveal = Pick<
  Reveal,
  'headline' | 'headlineRestsOn' | 'name' | 'observations' | 'questions' | 'script' | 'chapters'
> & {
  help?: { text: string; kind?: HelpKind };
  /** The AI names the topics found on this Mac and places each in a bucket. */
  topics?: { id: string; name: string; bucket: BucketSlug }[];
  /** The AI sorts the apps, sites and entities it saw into buckets, once. */
  categories?: { label: string; bucket: BucketSlug }[];
};

/** How far the AI has got, read from its streamed answer. */
export interface WritingProgress {
  chapters: number;
  observations: number;
  /** The chapter title it wrote last. */
  latestChapter?: string;
  chars: number;
}

/** A summary line that lists things after its label: "Installed but unused: A, B, C". */
const LISTED = /^(.+?:\s+)(.+)$/;
/** A comma between two listed things, never one inside brackets. */
const BETWEEN = /,\s+(?![^(]*\))/;

/**
 * A summary line as the gate lets it out, or null. A listing line loses only the held things: its
 * label is judged first, then each thing with the label so it still reads as a line.
 */
async function summaryLine(gate: Gate, text: string): Promise<string | null> {
  // A topic's keywords are run-together words by nature, so each is judged as a token.
  const keywords = summaryKeywords(text);
  const list = LISTED.exec(text);
  const items = list?.[2].split(BETWEEN) ?? [];
  if (!list || items.length < 2) {
    return (await gate.keep([{ text, tokens: keywords }])).length ? text : null;
  }
  const label = list[1];
  if (!(await gate.keep([{ text: label.trim() }])).length) return null;
  // A keyword opens its item: the last one's item runs on into the rest of the line.
  const keywordOf = (item: string) => keywords.filter((k) => item.split(/\s/, 1)[0] === k);
  const lines = items.map((item) => ({ item, text: `${label}${item}`, tokens: keywordOf(item) }));
  const kept = await gate.keep(lines);
  return kept.length ? `${label}${kept.map((l) => l.item).join(', ')}` : null;
}

/** A run's summary as `gate` lets it out, line by line; the reveal and the Mirror send it. */
export async function summaryLines(gate: Gate, summary: string): Promise<string[]> {
  const found: string[] = [];
  for (const text of summary.split('\n')) {
    const kept = text.trim() ? await summaryLine(gate, text) : text;
    if (kept !== null) found.push(kept);
  }
  return found;
}

/**
 * The reveal's request, sealed by its gate: today, the summary, then what the user told Uuli, read
 * now (the saved summary never carries it).
 */
async function revealRequest(
  summary: string,
  now: Date,
  heldBefore: Withheld[] = [],
  passages: Part[] = []
) {
  const gate = await openGate('reveal', { heldBefore });
  const found = await summaryLines(gate, summary);
  const told = await toldSection(gate);
  return gate.seal({
    system: [SYSTEM],
    prompt: [
      // Today's date first, so every "when" the AI writes rests on a date it was given.
      `${todayLine(now)}\nHere is what Uuli found on this ${here.computer}.`,
      { lines: found },
      ...passages,
      told,
      'Write the reveal.'
    ]
  });
}

/** Exactly the prompt the reveal sends at `now`, for tests that read it. */
export async function revealPrompt(
  summary: string,
  now = new Date(),
  passages: Part[] = []
): Promise<string> {
  return (await revealRequest(summary, now, [], passages)).prompt.text;
}

// Keep complete lines and their headings. Give later sources room even when a
// single section is huge. Never slice fenced passages or reuse an old gate.
export function compactSummary(text: string, limit = 12000) {
  if (text.length <= limit) return text;
  const sections = text.split(/\n(?=## )/).map((section) => section.split('\n'));
  const sizes = sections.map(() => 0);
  let left = limit;
  for (let row = 0; left > 0; row++) {
    let added = false;
    sections.forEach((lines, i) => {
      if (sizes[i] !== row || row >= lines.length) return;
      const cost = lines[row].length + 1;
      if (cost > left || cost > 2000) return;
      left -= cost;
      sizes[i]++;
      added = true;
    });
    if (!added) break;
  }
  return sections.flatMap((lines, i) => lines.slice(0, sizes[i])).join('\n');
}

// A chapter title alone is not a Reveal. Require all linked observations,
// concrete evidence and matching chapter IDs. Discard any unfinished script.
export function recoverSummary(text: string): AgentReveal | null {
  const chapters = completedItems<NonNullable<AgentReveal['chapters']>[number]>(
    text,
    'chapters',
    SCHEMA.properties.chapters.items
  );
  const observations = completedItems<Observation>(
    text,
    'observations',
    SCHEMA.properties.observations.items
  );
  const byId = new Map(observations.map((o) => [o.id, o]));
  if (
    byId.size !== observations.length ||
    new Set(chapters.map((c) => c.id)).size !== chapters.length
  )
    return null;
  const ready = chapters.filter(
    (c) =>
      c.observationIds.length &&
      c.observationIds.every((id) => {
        const o = byId.get(id);
        return o?.chapterId === c.id && o.claim.trim() && o.evidence.some((e) => e.detail.trim());
      })
  );
  if (!ready.length) return null;
  const kept = ready.flatMap((c) => c.observationIds.map((id) => byId.get(id)!));
  return {
    headline: '',
    chapters: ready.map((c) => ({ ...c, subtitle: '', restsOn: [] })),
    observations: kept,
    questions: [],
    script: ready.flatMap((c, i): AgentReveal['script'] => [
      { kind: 'chapter', id: 'chapter-' + i, text: c.title, chapterId: c.id },
      ...c.observationIds.map((id, j) => ({
        kind: 'observation' as const,
        id: 'observation-' + i + '-' + j,
        text: byId.get(id)!.claim,
        chapterId: c.id,
        observationId: id
      }))
    ])
  };
}

/**
 * The reveal, written by the user's own AI from the run's summary. Returns null when the AI is
 * missing or fails, and the caller writes Uuli's own plainer reveal instead.
 */
export async function agentReveal(
  agent: AgentChoice,
  summary: string,
  opts: {
    ms?: number;
    compact?: boolean;
    onProgress?: (p: WritingProgress) => void;
    onFailure?: (reason: string) => void;
    /**
     * The reveal as soon as its script is written, before the topics and categories that follow
     * it in the schema: the person starts the reveal while the AI finishes.
     */
    diagnostics?: RevealDiagnostics;
    onEarly?: (r: AgentReveal) => void;
    /** What the run held back while it wrote the summary, counted on the reveal's ledger row. */
    withheld: Withheld[];
    /** The run's clock, which the prompt gives as today: a run at a past day is dated then. */
    now?: Date;
    /**
     * Real passages per topic, in their own words and from their people, under "Word for word"
     * (`passages/reveal.ts`): the reveal's gate fences other people's words as it seals them.
     */
    passages?: Part[];
  }
): Promise<{ reveal: AgentReveal; recovered?: boolean; tokens?: number } | null> {
  // Outside the call: a failure reading what they told Uuli fails the run, as it did when the run
  // read it, and never sends the reveal without it.
  const prompt = await revealRequest(
    opts.compact ? compactSummary(summary) : summary,
    opts.now ?? new Date(),
    opts.withheld,
    opts.compact ? [] : opts.passages
  );
  // The AI sees people as "contact N"; the user's own screen shows who each one is.
  const names = await revealContactNames();
  // Claude streams its answer, so the run screen can show how far the AI has got while it writes.
  let partial = '';
  let lastSent = 0;
  let early: AgentReveal | null = null;
  const report = () => {
    if (!opts.onProgress || Date.now() - lastSent < 600) return;
    lastSent = Date.now();
    const chapterBlock = partial.split('"observations"')[0];
    const titles = [...chapterBlock.matchAll(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(
      (m) => m[1]
    );
    opts.onProgress({
      chapters: titles.length,
      observations: (partial.match(/"claim"\s*:/g) ?? []).length,
      latestChapter: titles.at(-1),
      chars: partial.length
    });
  };
  const r = await callAi<AgentReveal>({
    ...prompt,
    agent,
    schema: SCHEMA,
    ms: opts.ms ?? STORY_MS,
    recoverReveal: () => (early ? null : recoverSummary(partial)),
    effort: revealEffort(agent),
    onLine: (event) => {
      const delta = revealDelta(event);
      if (!delta) return;
      partial += delta;
      report();
      if (opts.onEarly && !early) {
        early = earlyReveal(partial);
        if (early) {
          const checked = reviewSummary(early);
          if (checked.observations.length && checked.script.length)
            opts.onEarly(renderRevealNames(checked, names, 'early-summary', opts.diagnostics));
        }
      }
    }
  });
  const value = r.ok ? r.value : r.partial;
  if (!r.ok) opts.onFailure?.(r.why);
  if (!value) return null;
  const checked = reviewSummary(value);
  const proposed = value.observations?.length ?? 0;
  const kept = checked.observations.length;
  validation('summary', proposed, kept, !r.ok, {
    ...rejectionCounts(),
    relationship: proposed - kept
  });
  if (proposed && !kept) return null;
  return {
    recovered: !r.ok,
    reveal: renderRevealNames(checked, names, 'summary', opts.diagnostics),
    tokens: r.ok ? (r.tokens ?? undefined) : undefined
  };
}

/**
 * The reveal from a streamed answer whose script is complete: everything up to the end of the
 * "script" array, closed and parsed. Null until then, or when what came before does not parse or
 * lacks a part the player needs.
 */
export function earlyReveal(partial: string): AgentReveal | null {
  const key = partial.indexOf('"script"');
  if (key < 0) return null;
  const open = partial.indexOf('[', key);
  if (open < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = open; i < partial.length; i++) {
    const c = partial[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        try {
          const r = JSON.parse(`${partial.slice(0, i + 1)}}`) as AgentReveal;
          const whole =
            typeof r.headline === 'string' &&
            Array.isArray(r.chapters) &&
            Array.isArray(r.observations) &&
            r.observations.length > 0 &&
            Array.isArray(r.script) &&
            r.script.length > 0;
          return whole ? r : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** A plainer reveal Uuli writes on its own, when no agent is chosen or it fails. */
export function localReveal(f: Findings, words: Words = here): AgentReveal {
  const linux = words.system === 'Linux';
  const obs: Observation[] = [];
  const add = (o: Omit<Observation, 'id'>) => obs.push({ ...o, id: `o${obs.length + 1}` });
  const windows = words.system === 'Windows';
  const numbered = (n: number, one: string, many = one + 's') =>
    `${fmt(n)} ${n === 1 ? one : many}`;
  const launches = (a: RawItem) => numbered(Number(a.facts?.uses), 'launch', 'launches');
  // A Windows last-use date gives an item weight even when there is no launch count.
  const apps = top(
    f.items,
    (i) =>
      i.source === 'apps' &&
      i.kind === 'app' &&
      !i.facts?.unused &&
      i.facts?.uses !== null &&
      (!windows || Number(i.facts?.uses) > 0),
    3
  );
  if (!linux && apps.length) {
    add({
      claim: windows
        ? `Windows recorded ${launches(apps[0])} of ${apps[0].label}.`
        : `${apps[0].label} is where you live.`,
      evidence: apps.map((a) => ({
        source: 'apps' as const,
        detail: windows ? `${a.label} · ${launches(a)}` : `${a.label}: ${fmt(a.weight)} uses`
      })),
      why: windows
        ? 'Windows keeps partial launch counts. Time in each app is measured separately.'
        : 'Habit. Spotlight counts every launch.',
      confidence: 'high',
      bucket: 'tools',
      highlights: windows ? [launches(apps[0]), apps[0].label] : [fmt(apps[0].weight)]
    });
  }
  if (windows) {
    // Use the scanner's totals once, without naming individual files, pages or queries.
    const folders = f.items.filter(
      (i) => i.source === 'files' && i.kind === 'folder' && Number(i.facts?.files) > 0
    );
    const count = folders.reduce((sum, i) => sum + Number(i.facts?.files), 0);
    if (count) {
      const files = numbered(count, 'file');
      const places = numbered(folders.length, 'folder');
      add({
        claim: `I found ${files} in ${places} you chose.`,
        evidence: [{ source: 'files', detail: `${files} across ${places} in this scan` }],
        why: 'This counts files listed in the selected folders. Reading their text is a separate choice.',
        confidence: 'high',
        bucket: 'machine',
        highlights: [files, places]
      });
    }
    const browsers = top(
      f.items,
      (i) => i.source === 'browser' && i.kind === 'browser' && Number(i.facts?.minutes30d) > 0,
      3
    );
    if (browsers.length) {
      const activity = (i: RawItem) => numbered(Number(i.facts?.minutes30d), 'active minute');
      add({
        claim: `Your ${browsers[0].label} history shows ${activity(browsers[0])} in the last 30 days.`,
        evidence: browsers.map((b) => ({
          source: 'browser' as const,
          detail: `${b.label} · ${activity(b)} in 30 days`
        })),
        why: 'Each minute with a recorded visit counts once per browser profile. A page left open can go uncounted.',
        confidence: 'high',
        bucket: 'web',
        highlights: [browsers[0].label, activity(browsers[0])]
      });
    }
    // An alert preview may repeat an earlier message. Count only the alerts, once
    // per app, and keep senders, conversations and message text out of the story.
    const alerts = f.items.filter(
      (i) =>
        i.source === 'messages' &&
        i.kind === 'messaging-app' &&
        i.facts?.alertsOnly === true &&
        Number(i.facts.messages) > 0
    );
    if (alerts.length) {
      const seen = numbered(
        alerts.reduce((n, i) => n + Number(i.facts?.messages), 0),
        'alert'
      );
      const from = numbered(alerts.length, 'chat app');
      add({
        claim: `I found ${seen} from ${from} in your recent notifications.`,
        evidence: [{ source: 'messages', detail: `${seen} across ${from}` }],
        why: 'These are previews Windows kept. They cover only part of a conversation.',
        confidence: 'high',
        bucket: 'people',
        highlights: [seen, from]
      });
    }
  }
  const repos = top(f.items, isRepo, 3);
  if (repos.length) {
    add({
      claim: windows
        ? `I found ${numbered(repos[0].weight, 'commit')} in ${repos[0].label}.`
        : `You are building ${repos.length > 1 ? `${repos.length} things at once` : repos[0].label}.`,
      evidence: repos.map((r) => ({
        source: 'git' as const,
        // `plural` would drop fmt's thousands comma, so the word is picked beside it by the same
        // rule: "1 commit", "1,234 commits".
        detail: `${r.label}: ${fmt(r.weight)} ${Math.round(r.weight) === 1 ? 'commit' : 'commits'} ${commitSpan([r]) ?? 'in 90 days'}`
      })),
      why: 'Work. Your own commits.',
      confidence: 'high',
      bucket: 'projects',
      highlights: repos.map((r) => r.label)
    });
  }
  const hours = commitRhythm(f.items, 'git-hours');
  if (hours) {
    const [peak] = Object.entries(hours).sort((a, b) => b[1] - a[1]);
    const h = Number(peak[0].slice(1));
    const label = h === 0 ? 'midnight' : h < 12 ? `${h}am` : h === 12 ? 'noon' : `${h - 12}pm`;
    const span = commitSpan(f.items.filter(isRepo));
    add({
      claim: windows
        ? `The most commits were in the hour starting at ${label}.`
        : linux
          ? `Your commits peak around ${label}.`
          : `Your best hour is ${label}.`,
      evidence: [
        {
          source: 'git',
          detail: `${plural(peak[1], 'commit', 'commits')} at ${label}${span ? `, ${span}` : ' in 90 days'}`
        }
      ],
      why: 'Rhythm.',
      confidence: 'medium',
      bucket: 'rhythm',
      highlights: [label]
    });
  }
  const sessions = agentSessions(f.items);
  if (sessions > 0) {
    add({
      claim: windows
        ? `I found ${numbered(sessions, 'AI session')} in the last 30 days.`
        : linux
          ? 'I can see work with AI agents in the past 30 days.'
          : 'You work with AI agents every day.',
      evidence: [
        {
          source: 'agents',
          detail: `${fmt(sessions)} agent ${sessions === 1 ? 'session' : 'sessions'} in 30 days`
        }
      ],
      why: 'Work habit.',
      confidence: 'high',
      bucket: 'ai',
      highlights: [windows ? numbered(sessions, 'AI session') : fmt(sessions)]
    });
  }
  if (linux) linuxObservations(f.items).forEach(add);
  const script: ScriptBeat[] = [
    {
      id: 'b0',
      kind: 'open',
      text:
        windows && !obs.length
          ? 'I couldn’t find enough activity in the sources you chose for a summary yet.'
          : linux && !obs.length
            ? 'Hi. I have too little to say much about you yet.'
            : `Hi${f.firstName ? ` ${f.firstName}` : ''}. Here is what I can already see.`
    },
    ...obs.map((o, i) => ({
      id: `b${i + 1}`,
      kind: 'observation' as const,
      text: o.claim,
      observationId: o.id
    })),
    {
      id: 'bz',
      kind: 'close',
      text: windows
        ? firstPersonClose('I can help you find things and keep track of what needs doing.')
        : firstPersonClose()
    }
  ];
  return {
    headline: obs
      .map((o) => o.claim)
      .slice(0, 2)
      .join(' '),
    // Each headline sentence is an observation's own line, so it rests on that one.
    headlineRestsOn: obs.slice(0, 2).map((o) => [o.id]),
    name: f.firstName ?? undefined,
    observations: obs,
    questions: [],
    help: f.credential
      ? {
          text: `A ${f.credential.kind} is sitting in a folder I scanned. Want to see it so you can put it somewhere safe?`,
          kind: 'credential-file'
        }
      : undefined,
    script
  };
}
