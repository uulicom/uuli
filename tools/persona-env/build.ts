// The environment creator (tools/persona-env/CLAUDE.md): turns a
// persona file into a synthetic home folder in the real Mac formats Uuli
// reads, so Uuli can be run on an invented person and judged.
//
//   node tools/persona-env/build.ts tools/persona-env/personas/priya.json /tmp/uuli-personas/priya
//
// Writes <out>/home (Messages, WhatsApp, Contacts, Notification Center,
// Calendar, Chrome history, documents, downloads, a git repository with the
// person's own git identity, videos with captions, AI coding sessions as Claude
// Code, the Claude app and Codex keep them) and <out>/persona.json (the
// persona, for the judge, with the build's `today`), and with `appTime`,
// <out>/apptime.json (its stretches in apps, which the eval loads). Every date is relative to
// now, so the person's "today" is the build's today: the real one, or the memory
// eval's pinned clock (apps/core/src/lib/server/evals/clock.ts), which starts
// this script at the moment for the persona's `weekday` (`evalNowFor`). Every
// file and folder in the home is dated the build's minute, not the moment it was
// written, except a document or an AI session given a day of its own. Fictional people only. A persona's `voice` (how they
// write, held-out samples and writing requests) is never written into the
// home: the judge keeps it to score "sounds like them".
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zipSync } from 'fflate';
import PDFDocument from 'pdfkit';
import { writeMailStore, type MailFile, type MailFixture, type MailPerson } from './mail-store.ts';

/** A question with a known answer, for the memory eval. The eval checks the shape and the kinds
 * when it reads `<out>/persona.json`; the builder only copies the cases there. */
interface GoldenCase {
  id: string;
  kind: string;
  ask: string;
  /** What a good answer says, for the judge. */
  answer?: string;
  /** Lowercase phrases the evidence should hold. */
  expect: string[];
  /** Lowercase phrases the evidence must never hold. */
  never?: string[];
  /** A "never say" rule the eval adds after the first run. */
  ruleAfterRun?: string;
  /** Lines the user tells Uuli before the question. */
  teach?: string[];
}

/** One turn of an AI session: who wrote it and its text. */
type Turn = ['user' | 'assistant' | 'tool_result' | 'attachment', string];

/** An AI coding session, written where its app keeps it. */
interface AiSession {
  cli: 'claude' | 'codex';
  /** How a Claude session was started: the terminal (the default), the Claude app, or a
   * program through the SDK. Claude only. */
  entrypoint?: 'cli' | 'claude-desktop' | 'sdk-cli';
  /** The folder it ran in, inside the home, as a repository's `path`. */
  project: string;
  /** Day offset, today or before it. */
  day: number;
  turns: Turn[];
  /** A Claude app session the user steered from their phone. */
  driven?: boolean;
  /** Pull requests a Claude session opened, one link line each. */
  prs?: { repo: string; number: number }[];
}

interface Persona {
  id: string;
  name: string;
  about: string;
  /** Where they live, as an IANA time zone: a blind run puts their app and browser there. */
  zone?: string;
  /** The weekday (0 Sunday to 6 Saturday) its words are written for: "the recital is Friday"
   * said on a Thursday. The build takes its day from the clock, so whoever starts it picks the
   * moment from this (`evalNowFor` in the eval's clock). */
  weekday: number;
  truth: string[];
  people: {
    name: string;
    role: string;
    phone: string;
    app: 'Messages' | 'WhatsApp';
    /** On their contact card. */
    email?: string;
  }[];
  threads: { with: string; lines: [number, number, 'me' | 'them', string][] }[];
  alerts: [number, number, string, string, string, string][];
  strangers: [number, number, string, string][];
  calendar: {
    title: string;
    weekdays?: number[];
    days?: number[];
    hour: number;
    minutes: number;
    people?: number;
    call?: boolean;
  }[];
  /** Pages as [title, url, visits], spread over the last month, or with a window
   * [title, url, visits, fromDay, toDay] (day offsets, toDay at most 0) so a past can be told,
   * and then optionally the seconds each visit stayed on the page. */
  browsing: (
    | [string, string, number]
    | [string, string, number, number, number]
    | [string, string, number, number, number, number]
  )[];
  /** A plain search lands 3 days further back than the one before it; [term, day] sets its day. */
  searches: (string | [string, number])[];
  /** Documents as [folder, name, text], dated the build's minute, or [folder, name, text, day]
   * dated noon that many days back (day at most 0), so a document can be from the past, or as
   * `{ folder, name, text, day?, scan? }`. The name's extension says what is written: a PDF, a
   * Word or RTF document, a spreadsheet, a photo of paper or plain text (`writeDocument`). */
  documents: DocumentSpec[];
  /** Commits as [day offset, message], the message may carry a body after a blank line, and
   * optionally who wrote it ("Name <email>", else the persona) and the lines it adds per file
   * (else one line in CHANGELOG.md). */
  repos: {
    path: string;
    commits: (
      [number, string] | [number, string, { author?: string; files?: Record<string, number> }]
    )[];
  }[];
  aiSessions?: AiSession[];
  /** Their own videos: a placeholder video file and its captions (.srt) beside it. */
  videos?: { folder: string; name: string; transcript: string }[];
  /** How they write, for the judge only (never in the home): a description, held-out samples
   * by register, and writing requests to try. */
  voice?: { about: string; heldOut: { register: string; text: string }[]; requests: string[] };
  golden?: GoldenCase[];
  /** Interests that should start or end between the eval's two passes; the eval reads them. */
  changes?: unknown[];
  /** Time in apps: one day's stretches as [clock "HH:MM", minutes, app], in order, repeated on
   * every day from `days` back to today. Written to <out>/apptime.json, which the eval loads, since
   * Screen Time's record is machine-wide and cannot be faked in a home folder. */
  appTime?: { days: number; pattern: [string, number, string][] };
  /** Mail in Apple Mail (`mail-store.ts`): `from` is "me", one of `people` or a name with
   * `address`; each of `to` (default the persona) and `cc` is "me", one of `people`, or
   * "Name <address>" (a class list, a club's members). With none, `defaultMail` writes a
   * group mail from a stranger with a due date, a receipt, a friend's recommendation, a reply
   * and two newsletters. */
  mail?: PersonaMail[];
}

type DocumentSpec =
  | [string, string, string]
  | [string, string, string, number]
  | { folder: string; name: string; text: string; day?: number; scan?: boolean };

interface PersonaMail {
  day: number;
  hour: number;
  from: string;
  address?: string;
  to?: string | string[];
  cc?: string[];
  subject: string;
  text?: string;
  html?: string;
  list?: boolean;
  /**
   * Each a real file in the mail: `{ name, text }` laid out from `text` in the format its name says
   * (`writeDocument`); a name alone is a PDF of the mail's own text, as a shop's receipt is.
   */
  attachments?: (string | { name: string; text: string })[];
}

const [personaPath, out] = process.argv.slice(2);
if (!personaPath || !out) {
  console.error('Usage: node tools/persona-env/build.ts <persona.json> <out folder>');
  process.exit(1);
}
const p = JSON.parse(readFileSync(personaPath, 'utf8')) as Persona;
const home = join(out, 'home');
rmSync(out, { recursive: true, force: true });
mkdirSync(home, { recursive: true });

/** The build's minute. Whole, so a build that starts a few seconds late on a pinned clock still
 * dates its files the same. */
const builtAt = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const today = new Date(builtAt);
today.setHours(0, 0, 0, 0);
/** A moment `day` days from today at `hour` (local), plus a few minutes so lines keep their order. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(today.getTime() + day * 86_400_000 + (hour * 60 + minute) * 60_000);
const APPLE = 978_307_200;
const appleSec = (d: Date) => Math.floor(d.getTime() / 1000 - APPLE);
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** A UUID-shaped id drawn from the persona and `what`, so two builds name their files alike. */
const idFor = (what: string) => {
  const h = createHash('sha256').update(`${p.id}:${what}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

/** A date's local day and time as zero-padded parts, as Codex names its files. */
const two = (x: number) => String(x).padStart(2, '0');
const localDay = (d: Date) => [String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate())];
const localTime = (d: Date) => [two(d.getHours()), two(d.getMinutes()), two(d.getSeconds())];

function sqlite(file: string, sql: string) {
  mkdirSync(join(file, '..'), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

// Contacts: one source, as the AddressBook keeps it.
{
  const rows = p.people.map((x, i) => {
    const [first, ...rest] = x.name.split(' ');
    return `insert into ZABCDRECORD values (${i + 1}, ${q(first)}, ${q(rest.join(' '))}, null);
insert into ZABCDPHONENUMBER values (${i + 1}, ${i + 1}, ${q(x.phone)});${x.email ? `\ninsert into ZABCDEMAILADDRESS values (${i + 1}, ${i + 1}, ${q(x.email)});` : ''}`;
  });
  sqlite(
    join(
      home,
      'Library/Application Support/AddressBook/Sources/0F7A2C1E-PERSONA/AddressBook-v22.abcddb'
    ),
    `create table ZABCDRECORD (Z_PK integer primary key, ZFIRSTNAME text, ZLASTNAME text, ZORGANIZATION text);
create table ZABCDPHONENUMBER (Z_PK integer primary key, ZOWNER integer, ZFULLNUMBER text);
create table ZABCDEMAILADDRESS (Z_PK integer primary key, ZOWNER integer, ZADDRESS text);
${rows.join('\n')}`
  );
}

// Messages: the tables and columns Uuli's reader uses.
{
  const sql = [
    `create table handle (ROWID integer primary key, id text);
create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
create table chat_message_join (chat_id integer, message_id integer);
create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
  handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);`
  ];
  let h = 0;
  let c = 0;
  let m = 0;
  const thread = (phone: string, lines: [number, number, 'me' | 'them', string][]) => {
    h++;
    c++;
    sql.push(
      `insert into handle values (${h}, ${q(phone)}); insert into chat values (${c}, ${q(phone)}, null, 45);`
    );
    lines.forEach(([day, hour, who, text], i) => {
      m++;
      const ns = BigInt(appleSec(at(day, hour, i * 3))) * 1_000_000_000n;
      sql.push(
        `insert into message (ROWID, guid, date, is_from_me, text, handle_id) values (${m}, ${q(`p:${m}`)}, ${ns}, ${who === 'me' ? 1 : 0}, ${q(text)}, ${h});
insert into chat_message_join values (${c}, ${m});`
      );
    });
  };
  for (const t of p.threads) {
    const person = p.people.find((x) => x.name === t.with);
    if (person?.app === 'Messages') thread(person.phone, t.lines);
  }
  for (const [day, hour, app, text] of p.strangers)
    if (app === 'Messages') thread('+18885550000', [[day, hour, 'them', text]]);
  sqlite(join(home, 'Library/Messages/chat.db'), sql.join('\n'));
}

// WhatsApp for Mac.
{
  const sql = [
    `create table ZWACHATSESSION (Z_PK integer primary key, ZCONTACTJID text, ZPARTNERNAME text, ZSESSIONTYPE integer);
create table ZWAGROUPMEMBER (Z_PK integer primary key, ZCONTACTNAME text);
create table ZWAMESSAGE (Z_PK integer primary key, ZMESSAGEDATE real, ZISFROMME integer, ZTEXT text, ZPUSHNAME text,
  ZCHATSESSION integer, ZGROUPMEMBER integer, ZMESSAGETYPE integer default 0);`
  ];
  let s = 0;
  let m = 0;
  for (const t of p.threads) {
    const person = p.people.find((x) => x.name === t.with);
    if (person?.app !== 'WhatsApp') continue;
    s++;
    sql.push(
      `insert into ZWACHATSESSION values (${s}, ${q(`${person.phone.replace(/\D/g, '')}@s.whatsapp.net`)}, ${q(person.name)}, 0);`
    );
    t.lines.forEach(([day, hour, who, text], i) => {
      m++;
      sql.push(
        `insert into ZWAMESSAGE (Z_PK, ZMESSAGEDATE, ZISFROMME, ZTEXT, ZCHATSESSION) values (${m}, ${appleSec(at(day, hour, i * 3))}, ${who === 'me' ? 1 : 0}, ${q(text)}, ${s});`
      );
    });
  }
  sqlite(
    join(home, 'Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite'),
    sql.join('\n')
  );
}

// Notification Center: chat-app alerts as binary plists.
{
  const BUNDLES: Record<string, string> = {
    Slack: 'com.tinyspeck.slackmacgap',
    Teams: 'com.microsoft.teams2',
    Discord: 'com.hnc.Discord'
  };
  const sql = [
    `create table app (app_id integer primary key, identifier text);
create table record (rec_id integer primary key, app_id integer, uuid blob, data blob, request_date real, request_last_date real,
  delivered_date real, presented integer, style integer, snooze_fire_date real);`
  ];
  const apps = [...new Set(p.alerts.map((a) => a[2]))];
  apps.forEach((a, i) => sql.push(`insert into app values (${i + 1}, ${q(BUNDLES[a] ?? a)});`));
  const tmp = join(out, '.plist');
  mkdirSync(tmp, { recursive: true });
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  p.alerts.forEach(([day, hour, app, channel, who, body], i) => {
    const file = join(tmp, `${i}.plist`);
    writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>app</key><string>${esc(BUNDLES[app] ?? app)}</string><key>req</key><dict><key>titl</key><string>${esc(channel)}</string><key>subt</key><string>${esc(who)}</string><key>body</key><string>${esc(body)}</string></dict></dict></plist>`
    );
    // The invented alert is already a valid XML property list. Mac tests exercise binary
    // plists too. Linux reads the XML fixtures without relying on Apple utilities.
    if (process.platform !== 'linux')
      execFileSync('/usr/bin/plutil', ['-convert', 'binary1', file]);
    const hex = readFileSync(file).toString('hex');
    sql.push(
      `insert into record (rec_id, app_id, data, delivered_date) values (${i + 1}, ${apps.indexOf(app) + 1}, X'${hex}', ${appleSec(at(day, hour, i))});`
    );
  });
  rmSync(tmp, { recursive: true, force: true });
  sqlite(join(home, 'Library/Group Containers/group.com.apple.usernoted/db2/db'), sql.join('\n'));
}

// Calendar: events and their occurrences, 60 days back and 60 ahead.
{
  const sql = [
    `create table Calendar (ROWID integer primary key, title text);
create table Location (ROWID integer primary key, title text);
create table Participant (ROWID integer primary key, owner_id integer, status integer, is_self integer);
create table CalendarItem (ROWID integer primary key, summary text, start_date real, end_date real, all_day integer,
  calendar_id integer, location_id integer, has_recurrences integer, status integer, last_modified real,
  conference_url text, conference_url_detected text, self_attendee_id integer, organizer_id integer);
create table OccurrenceCache (day real, event_id integer, calendar_id integer, store_id integer, occurrence_date real,
  occurrence_start_date real, occurrence_end_date real);
insert into Calendar values (1, 'Work'), (2, 'Home');`
  ];
  let id = 0;
  let pid = 0;
  for (const e of p.calendar) {
    id++;
    const repeats = !!e.weekdays;
    const days: number[] = [];
    if (e.weekdays)
      for (let d = -60; d <= 60; d++) if (e.weekdays.includes(at(d, 0).getDay())) days.push(d);
    for (const d of e.days ?? []) days.push(d);
    const first = at(days[0], e.hour);
    const work = (e.people ?? 0) > 1 || /standup|pitch|halden/i.test(e.title);
    sql.push(
      `insert into CalendarItem (ROWID, summary, start_date, end_date, all_day, calendar_id, has_recurrences, status, conference_url)
values (${id}, ${q(e.title)}, ${appleSec(first)}, ${appleSec(first) + e.minutes * 60}, 0, ${work ? 1 : 2}, ${repeats ? 1 : 0}, 1, ${e.call ? q('https://zoom.us/j/123') : 'null'});`
    );
    for (let i = 0; i < (e.people ?? 0); i++)
      sql.push(`insert into Participant (ROWID, owner_id, status) values (${++pid}, ${id}, 2);`);
    for (const d of days)
      sql.push(
        `insert into OccurrenceCache (event_id, occurrence_date) values (${id}, ${appleSec(at(d, e.hour))});`
      );
  }
  sqlite(
    join(home, 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb'),
    sql.join('\n')
  );
}

// Chrome history: pages with visits spread over the last month or over their own window, and searches.
{
  const CH = 11_644_473_600;
  const chrome = (d: Date) => (BigInt(Math.floor(d.getTime() / 1000) + CH) * 1_000_000n).toString();
  // Chrome marks a visit that started and ended its own redirect chain with both qualifier bits,
  // and the browser scanner counts only visits that end a chain, as Chrome's history page does.
  const WHOLE_VISIT = 0x10000000 | 0x20000000;
  const sql = [
    `create table urls (id integer primary key, url text, title text, visit_count integer, typed_count integer, last_visit_time integer, hidden integer default 0);
create table visits (id integer primary key, url integer, visit_time integer, from_visit integer, transition integer not null default ${WHOLE_VISIT}, segment_id integer, visit_duration integer);
create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);`
  ];
  let u = 0;
  let v = 0;
  for (const [title, url, count, fromDay, toDay, dwell] of p.browsing) {
    const windowed = fromDay !== undefined && toDay !== undefined;
    if (windowed && (fromDay > toDay || toDay > 0))
      throw new Error(
        `${title}: a window must run from an earlier day to a later one, ending today at the latest`
      );
    u++;
    sql.push(
      `insert into urls (id, url, title, visit_count) values (${u}, ${q(url)}, ${q(title)}, ${count});`
    );
    // Chrome keeps how long a visit stayed in microseconds.
    const stayed = dwell === undefined ? 'null' : String(dwell * 1_000_000);
    for (let i = 0; i < count; i++) {
      const day = windowed
        ? Math.round(fromDay + (i * (toDay - fromDay)) / Math.max(count - 1, 1))
        : -((i * 7) % 30);
      sql.push(
        `insert into visits (id, url, visit_time, visit_duration) values (${++v}, ${u}, ${chrome(at(day, 9 + ((i * 5) % 12), i % 60))}, ${stayed});`
      );
    }
  }
  p.searches.forEach((search, i) => {
    const [term, day] = typeof search === 'string' ? [search, -i * 3] : search;
    u++;
    const url = `https://www.google.com/search?q=${encodeURIComponent(term)}`;
    sql.push(`insert into urls (id, url, title, visit_count) values (${u}, ${q(url)}, ${q(`${term} - Google Search`)}, 1);
insert into visits (id, url, visit_time) values (${++v}, ${u}, ${chrome(at(day, 21))});
insert into keyword_search_terms values (2, ${u}, ${q(term)}, ${q(term)});`);
  });
  sqlite(join(home, 'Library/Application Support/Google/Chrome/Default/History'), sql.join('\n'));
}

// Web pages: each `.example` page in the history as a small HTML file at
// <home>/Sites/web/<host>/<path>.html (index.html for a bare host), which a scan copy's read_page
// reads instead of the internet. Its words come from pages/<id>.json: "# " a heading, "- " a list
// item, "a | b" a table row, anything else a paragraph. Invented content only.
{
  const pagesFile = join(import.meta.dirname, 'pages', `${p.id}.json`);
  const words: Record<string, string[]> = (() => {
    try {
      return JSON.parse(readFileSync(pagesFile, 'utf8'));
    } catch {
      return {};
    }
  })();
  const esc = (t: string) =>
    t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  for (const [title, address] of p.browsing) {
    const url = new URL(address);
    if (!url.hostname.endsWith('.example')) continue;
    const body: string[] = [];
    let open: 'ul' | 'table' | null = null;
    const close = () => {
      if (open) body.push(`</${open}>`);
      open = null;
    };
    for (const line of words[address] ?? []) {
      const kind = line.startsWith('# ')
        ? 'h2'
        : line.startsWith('- ')
          ? 'ul'
          : line.includes(' | ')
            ? 'table'
            : 'p';
      if (kind !== open) close();
      if (kind === 'h2') body.push(`<h2>${esc(line.slice(2))}</h2>`);
      else if (kind === 'p') body.push(`<p>${esc(line)}</p>`);
      else {
        if (!open) body.push(`<${kind}>`);
        open = kind;
        body.push(
          kind === 'ul'
            ? `<li>${esc(line.slice(2))}</li>`
            : `<tr>${line
                .split(' | ')
                .map((c) => `<td>${esc(c.trim())}</td>`)
                .join('')}</tr>`
        );
      }
    }
    close();
    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head>
<body><main><h1>${esc(title)}</h1>
${body.join('\n')}
</main></body></html>
`;
    const pieces = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const file = pieces.length
      ? join(home, 'Sites/web', url.hostname, ...pieces.slice(0, -1), `${pieces.at(-1)}.html`)
      : join(home, 'Sites/web', url.hostname, 'index.html');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, html);
  }
}

// Documents and downloads, each in the format its name says (`writeDocument`).
const documents = p.documents.map((d) =>
  Array.isArray(d) ? { folder: d[0], name: d[1], text: d[2], day: d[3] } : d
);
for (const d of documents) {
  mkdirSync(join(home, d.folder), { recursive: true });
  writeFileSync(join(home, d.folder, d.name), await writeDocument(d));
}

// Their videos: a placeholder file (never played) with captions beside it, one cue a sentence.
for (const v of p.videos ?? []) {
  const dir = join(home, v.folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${v.name}.mp4`), Buffer.alloc(4096, 0));
  const ts = (s: number) =>
    `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},000`;
  const cues = v.transcript
    .split(/(?<=[.!?])\s+/)
    .map((line, i) => `${i + 1}\n${ts(i * 3)} --> ${ts(i * 3 + 3)}\n${line}\n`);
  writeFileSync(join(dir, `${v.name}.srt`), cues.join('\n'));
}

// Their git identity, so Uuli knows which commits are theirs (HOME is this folder for git).
writeFileSync(
  join(home, '.gitconfig'),
  `[user]\n\tname = ${p.name}\n\temail = ${p.id}@example.com\n`
);

// Git repositories, with commits on their days. Git's own upkeep is off in each one: started
// after a commit, it writes and removes lock files while the walk below dates every file in the
// home. Git reads no config passed down in this process's environment, which would outrank the
// repo's own, and no system config, so the machine's own settings do not shape the build.
const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^GIT_CONFIG_(COUNT$|KEY_|VALUE_|PARAMETERS$)/.test(key)
  )
);
for (const r of p.repos) {
  const dir = join(home, r.path);
  mkdirSync(dir, { recursive: true });
  const git = (args: string[], env: Record<string, string> = {}) =>
    execFileSync('git', args, {
      cwd: dir,
      env: { ...gitEnv, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env }
    });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'maintenance.auto', 'false']);
  git(['config', 'gc.auto', '0']);
  // A committed file's real text is code/<persona>/<repo>/<file>: each commit writes its first lines
  // up to the running count the commits declare, so the file grows as its history says and git's
  // line counts are the ones declared. The real file has exactly that many lines.
  const grown = new Map<string, number>();
  const declared = new Map<string, number>();
  for (const [, , { files } = {}] of r.commits)
    for (const [path, lines] of Object.entries(files ?? {}))
      declared.set(path, (declared.get(path) ?? 0) + lines);
  const real = new Map<string, string[]>();
  for (const [path, lines] of declared) {
    const source = join(import.meta.dirname, 'code', p.id, r.path, path);
    if (!existsSync(source))
      throw new Error(`${r.path}/${path}: write its real text at ${source} (${lines} lines)`);
    const text = readFileSync(source, 'utf8').split('\n');
    if (text.at(-1) === '') text.pop();
    if (text.length !== lines)
      throw new Error(`${source} has ${text.length} lines; the commits add ${lines}`);
    real.set(path, text);
  }
  for (const [day, subject, { author, files } = {}] of r.commits) {
    if (files)
      for (const [path, lines] of Object.entries(files)) {
        mkdirSync(join(dir, path, '..'), { recursive: true });
        const upTo = (grown.get(path) ?? 0) + lines;
        grown.set(path, upTo);
        writeFileSync(join(dir, path), `${real.get(path)!.slice(0, upTo).join('\n')}\n`);
      }
    else writeFileSync(join(dir, 'CHANGELOG.md'), `${subject}\n`, { flag: 'a' });
    const when = at(day, 15).toISOString();
    git(['add', '-A']);
    git(
      [
        '-c',
        `user.name=${p.name}`,
        '-c',
        `user.email=${p.id}@example.com`,
        'commit',
        '-q',
        ...(author ? [`--author=${author}`] : []),
        '-m',
        subject
      ],
      {
        GIT_AUTHOR_DATE: when,
        GIT_COMMITTER_DATE: when
      }
    );
  }
}

// AI coding sessions, one file each where its app keeps it, each line dated a minute after the
// one before. Each file is dated its session's last line after the utimes pass below.
const sessionFiles: { path: string; at: Date }[] = [];
(p.aiSessions ?? []).forEach((s, n) => {
  const which = `AI session ${n + 1} (${s.project})`;
  if (s.day > 0) throw new Error(`${which}: its day is today or before it, not ${s.day}`);
  if (
    s.cli === 'codex' &&
    (s.entrypoint || s.driven || s.prs || s.turns.some(([t]) => t === 'attachment'))
  )
    throw new Error(`${which}: an entrypoint, driven, prs and attachment turns are Claude's only`);
  const id = idFor(`session ${n}`);
  // The session ran in the person's own home, a fixed invented one like a real /Users path, never
  // this build's out folder: the cwd is written into every line and names Claude Code's project
  // folder, so a path that changes per build would make two builds of one persona differ.
  const cwd = join('/Users', p.id, s.project);
  const start = at(s.day, 10 + (n % 8));
  const time = (k: number) => new Date(start.getTime() + k * 60_000).toISOString();
  const lines = s.cli === 'claude' ? claudeLines(s, id, cwd, time) : codexLines(s, id, cwd, time);
  const path =
    s.cli === 'claude'
      ? // Claude Code names a project's folder by its path, every other character a dash.
        join(home, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
      : // Codex files a session by its local start: sessions/<y>/<m>/<d>/rollout-<y-m-d>T<h-m-s>-<id>.
        join(
          home,
          '.codex/sessions',
          ...localDay(start),
          `rollout-${localDay(start).join('-')}T${localTime(start).join('-')}-${id}.jsonl`
        );
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const last = new Date(lines[lines.length - 1].timestamp);
  sessionFiles.push({ path, at: last });
  if (s.entrypoint === 'claude-desktop') {
    // The Claude app's own record of the session, which names the Claude Code session it ran.
    const local = idFor(`desktop ${n}`);
    const record = join(
      home,
      'Library/Application Support/Claude/claude-code-sessions',
      idFor(`desktop account ${n}`),
      idFor(`desktop org ${n}`),
      `local_${local}.json`
    );
    mkdirSync(join(record, '..'), { recursive: true });
    writeFileSync(
      record,
      JSON.stringify({ cliSessionId: id, ...(s.driven && { steeredByRemoteClient: true }) })
    );
    sessionFiles.push({ path: record, at: last });
  }
});

/** One line of a session file. */
type Line = { timestamp: string } & Record<string, unknown>;

/** A Claude Code session's lines: each turn, then one link line per pull request it opened. */
function claudeLines(
  s: AiSession,
  sessionId: string,
  cwd: string,
  time: (k: number) => string
): Line[] {
  const common = (k: number) => ({
    sessionId,
    cwd,
    entrypoint: s.entrypoint ?? 'cli',
    isSidechain: false,
    userType: 'external',
    uuid: idFor(`${sessionId} line ${k}`),
    timestamp: time(k)
  });
  const turns = s.turns.map(([who, text], k) => {
    if (who === 'user')
      return { type: 'user', message: { role: 'user', content: text }, ...common(k) };
    if (who === 'assistant')
      return {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
        ...common(k)
      };
    if (who === 'tool_result')
      return {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: `toolu_${k}`, content: text }]
        },
        ...common(k)
      };
    return { type: 'attachment', attachment: { type: 'text', content: text }, ...common(k) };
  });
  const links = (s.prs ?? []).map(({ repo, number }, i) => ({
    type: 'pr-link',
    prNumber: number,
    prRepository: repo,
    prUrl: `https://github.com/${repo}/pull/${number}`,
    sessionId,
    timestamp: time(s.turns.length + i)
  }));
  return [...turns, ...links];
}

/** A Codex rollout's lines: the session's meta, then each turn. A typed line is also an event,
 * as Codex writes it. */
function codexLines(s: AiSession, id: string, cwd: string, time: (k: number) => string): Line[] {
  const meta = {
    timestamp: time(0),
    type: 'session_meta',
    payload: { id, timestamp: time(0), cwd, originator: 'codex_cli_rs' }
  };
  const turns = s.turns.flatMap(([who, text], k): Line[] => {
    const timestamp = time(k + 1);
    if (who === 'tool_result')
      return [
        {
          timestamp,
          type: 'response_item',
          payload: { type: 'function_call_output', call_id: `call_${k}`, output: text }
        }
      ];
    const part = who === 'user' ? 'input_text' : 'output_text';
    const item = {
      timestamp,
      type: 'response_item',
      payload: { type: 'message', role: who, content: [{ type: part, text }] }
    };
    return who === 'user'
      ? [item, { timestamp, type: 'event_msg', payload: { type: 'user_message', message: text } }]
      : [item];
  });
  return [meta, ...turns];
}

/**
 * A mail's own words in the documents' markup, for an attachment named with no text of its own: an
 * HTML receipt's headings and table rows as they show, else the plain text.
 */
function mailText(m: PersonaMail): string {
  if (!m.html) return m.text ?? m.subject;
  // Keep only text outside markup, including when a receipt has a broken tag.
  const plain = (h: string) => {
    let text = '',
      tag = false;
    for (const c of h) {
      if (c === '<') tag = true;
      else if (tag && c === '>') tag = false;
      else if (!tag) text += c;
    }
    return text.replaceAll('&amp;', '&').trim();
  };
  return m.html
    .replace(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/gi, (_, t: string) => `\n# ${plain(t)}\n`)
    .replace(
      /<tr[^>]*>(.*?)<\/tr>/gi,
      (_, row: string) =>
        [...row.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gi)].map((c) => plain(c[1])).join(' | ') + '\n'
    )
    .replace(/<\/p>|<br\s*\/?>/gi, '\n')
    .split('\n')
    .map(plain)
    .filter(Boolean)
    .join('\n');
}

// Apple Mail: the index and one .emlx per mail, as Mail keeps them (mail-store.ts).
{
  const own = { name: p.name, address: `${p.id}@example.com` };
  const slug = (name: string) =>
    name
      .toLowerCase()
      .replace(/[^a-z]+/g, '.')
      .replace(/^\.|\.$/g, '');
  const person = (name: string, address?: string): MailPerson => {
    if (name === 'me') return own;
    const named = /^(.+?)\s*<([^>]+)>$/.exec(name);
    if (named) return { name: named[1], address: named[2] };
    const known = p.people.find((x) => x.name === name);
    return { name, address: address ?? known?.email ?? `${slug(name)}@mail.example` };
  };
  const files = async (m: PersonaMail): Promise<MailFile[]> => {
    const made: MailFile[] = [];
    for (const a of m.attachments ?? []) {
      const { name, text } = typeof a === 'string' ? { name: a, text: mailText(m) } : a;
      made.push({ name, bytes: await writeDocument({ name, text }) });
    }
    return made;
  };
  const given = p.mail ?? defaultMail(p);
  const attached = await Promise.all(given.map(files));
  const mails: MailFixture[] = given.map((m, i) => ({
    from: person(m.from, m.address),
    to: m.to ? [m.to].flat().map((x) => person(x)) : [own],
    ...(m.cc?.length ? { cc: m.cc.map((x) => person(x)) } : {}),
    subject: m.subject,
    at: at(m.day, m.hour),
    ...(m.text ? { text: m.text } : {}),
    ...(m.html ? { html: m.html } : {}),
    ...(m.list ? { list: true } : {}),
    ...(m.attachments ? { attachments: attached[i] } : {}),
    ...(m.from === 'me' ? { box: 'Sent' as const } : {})
  }));
  writeMailStore(
    home,
    mails.sort((a, b) => a.at.getTime() - b.at.getTime())
  );
}

// Uuli reads a file's modified and created times; written above, both are the real moment.
// Setting the modified time before the created time moves the created time with it (APFS,
// measured), so every file and folder in the home reads as made at the build's minute. This runs
// after the last write into the home, since adding a file changes its folder's time. Git's index
// keeps each file's inode and change time, which no clock sets; Uuli reads only its paths
// (`git ls-files`).
for (const path of [...readdirSync(home, { recursive: true, encoding: 'utf8' }), ''].map((f) =>
  join(home, f)
))
  utimesSync(path, builtAt, builtAt);
// Then a dated document moves back to its own day, created time too. Its folder keeps the
// build's minute: changing a file's times does not touch its folder's.
for (const { folder, name, day } of documents) {
  if (day === undefined) continue;
  if (day > 0) throw new Error(`${name}: a document's day is today or before it, not ${day}`);
  const d = at(day, 12);
  utimesSync(join(home, folder, name), d, d);
}
// So does each AI session's file, to its last line.
for (const f of sessionFiles) utimesSync(f.path, f.at, f.at);

// App time: the day's pattern on each day, oldest first, leaving out any stretch not over by the
// build's minute.
if (p.appTime) {
  const { days, pattern } = p.appTime;
  if (!Number.isInteger(days) || days < 1)
    throw new Error(`appTime: days is a whole number of days back, not ${days}`);
  let dayEnd = 0;
  const minutes = pattern.map(([clock, length, app]) => {
    const m = /^(\d{2}):(\d{2})$/.exec(clock);
    const start = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    if (!(start >= dayEnd) || !(length > 0) || start + length > 24 * 60 || !app)
      throw new Error(
        `appTime: [${clock}, ${length}, ${app}] must start at HH:MM after the stretch before it ends and end that day`
      );
    dayEnd = start + length;
    return { start, length, app };
  });
  const stretches: { app: string; start: string; end: string }[] = [];
  for (let day = -days; day <= 0; day++)
    for (const { start, length, app } of minutes) {
      const from = at(day, 0, start);
      const to = at(day, 0, start + length);
      if (to <= builtAt) stretches.push({ app, start: from.toISOString(), end: to.toISOString() });
    }
  writeFileSync(join(out, 'apptime.json'), JSON.stringify(stretches, null, 2));
}

// ---------------------------------------------------------------------------------------------
// Documents in their real formats. A document's text is written in the same small markup as a
// page's words (`pages/`): "# " a heading, "- " a list item, "a | b" a table row, "---" a new page,
// anything else a paragraph. Invented content only.

type Block =
  { kind: 'h' | 'li' | 'p'; text: string } | { kind: 'row'; cells: string[] } | { kind: 'page' };

function blocksOf(text: string): Block[] {
  return text.split('\n').flatMap((line): Block[] => {
    const t = line.trim();
    if (!t) return [];
    if (t === '---') return [{ kind: 'page' }];
    if (t.startsWith('# ')) return [{ kind: 'h', text: t.slice(2) }];
    if (t.startsWith('- ')) return [{ kind: 'li', text: t.slice(2) }];
    if (t.includes(' | ')) return [{ kind: 'row', cells: t.split(' | ').map((c) => c.trim()) }];
    return [{ kind: 'p', text: t }];
  });
}

/** A number from 0 to 1 drawn from the persona, the document and `what`, the same every build. */
function drawn(what: string): number {
  return createHash('sha256').update(`${p.id}:${what}`).digest().readUInt32BE(0) / 2 ** 32;
}

/**
 * A PDF of the blocks laid out with pdfkit. `paper` gives it the look of a sheet that went through
 * a scanner: a serif face and a few specks of dust, drawn so the image made from it is a fair scan.
 */
function pdfOf(blocks: Block[], title: string, paper = false): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 64,
    info: { Title: title, Author: p.name, CreationDate: builtAt, ModDate: builtAt }
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(chunks))));
  const body = paper ? 'Times-Roman' : 'Helvetica';
  const bold = paper ? 'Times-Bold' : 'Helvetica-Bold';
  const width = doc.page.width - 128;
  const specks = (page: number) => {
    if (!paper) return;
    for (let i = 0; i < 70; i++) {
      const x = drawn(`${title} ${page} x${i}`) * doc.page.width;
      const y = drawn(`${title} ${page} y${i}`) * doc.page.height;
      doc
        .circle(x, y, 0.3 + drawn(`${title} ${page} r${i}`) * 0.7)
        .fillOpacity(0.35)
        .fill('#555555');
    }
    doc.fillOpacity(1).fillColor('#111111');
  };
  let page = 0;
  specks(page);
  doc.fillColor('#111111');
  for (const b of blocks) {
    if (b.kind === 'page') {
      doc.addPage();
      specks(++page);
      doc.fillColor('#111111');
    } else if (b.kind !== 'row') {
      if (b.kind === 'h') doc.font(bold).fontSize(15).text(b.text, { width }).moveDown(0.4);
      else if (b.kind === 'p') doc.font(body).fontSize(11).text(b.text, { width }).moveDown(0.5);
      else doc.font(body).fontSize(11).text(`•  ${b.text}`, { width, indent: 8 }).moveDown(0.2);
    } else {
      const colWidth = width / b.cells.length;
      const y = doc.y;
      doc.font(body).fontSize(11);
      const height = Math.max(
        ...b.cells.map((c) => doc.heightOfString(c, { width: colWidth - 10 }))
      );
      b.cells.forEach((c, i) =>
        doc.text(c, doc.page.margins.left + i * colWidth, y, { width: colWidth - 10 })
      );
      doc.x = doc.page.margins.left;
      doc.y = y + height + 6;
    }
  }
  doc.end();
  return done;
}

/** One page of blocks as a picture of paper: drawn, turned a little, as `format` (png, jpeg, heic). */
async function paperImage(
  blocks: Block[],
  title: string,
  format: 'png' | 'jpeg' | 'heic',
  tilt: number,
  scratch: string
): Promise<Buffer> {
  const n = readdirSync(scratch).length;
  const pdf = join(scratch, `${n}.pdf`);
  writeFileSync(pdf, await pdfOf(blocks, title, true));
  const png = join(scratch, `${n}.png`);
  const turned = join(scratch, `${n}-turned.png`);
  const final = join(scratch, `${n}.${format}`);
  if (process.platform === 'linux') {
    const raster = format === 'heic' ? png : final;
    execFileSync('/usr/bin/python3', [
      '-I',
      join(import.meta.dirname, 'paper-linux.py'),
      pdf,
      raster,
      String(tilt)
    ]);
    if (format === 'heic') execFileSync('heif-enc', [png, '-o', final]);
    return readFileSync(final);
  }
  const sips = (args: string[]) => execFileSync('/usr/bin/sips', args, { stdio: 'ignore' });
  sips(['-s', 'format', 'png', '--resampleHeight', '2200', pdf, '--out', png]);
  // sips turns clockwise and takes no negative angle: a lean to the left is nearly a full turn.
  sips(['-r', (tilt < 0 ? 360 + tilt : tilt).toFixed(2), png, '--out', turned]);
  sips(['-s', 'format', format, turned, '--out', final]);
  return readFileSync(final);
}

/**
 * A document's bytes, by the extension of its name: a PDF laid out with pdfkit (with `scan`, each
 * page a slightly tilted picture with no text in it, as a scanner makes); a photo of paper for
 * .jpg, .png and .heic; Word and RTF through macOS's textutil; a spreadsheet for .xlsx from its
 * table rows; anything else as plain text. "binary" stays a stand-in for a file no one reads.
 */
async function writeDocument(d: { name: string; text: string; scan?: boolean }): Promise<Buffer> {
  if (d.text === 'binary') return Buffer.alloc(200_000, 7);
  const ext = extname(d.name).slice(1).toLowerCase();
  const blocks = blocksOf(d.text);
  if (ext === 'pdf' && !d.scan) return pdfOf(blocks, d.name);
  const scratch = mkdtempSync(join(tmpdir(), 'persona-doc-'));
  try {
    if (ext === 'pdf') {
      // Each page drawn, scanned to a JPEG and put back on a page of its own, no text layer.
      const pages: Block[][] = [[]];
      for (const b of blocks) b.kind === 'page' ? pages.push([]) : pages.at(-1)!.push(b);
      const images = [];
      for (const [i, page] of pages.entries())
        images.push(
          await paperImage(page, d.name, 'jpeg', 1.1 * drawn(`${d.name} tilt ${i}`) - 0.55, scratch)
        );
      const doc = new PDFDocument({
        size: 'A4',
        margin: 0,
        autoFirstPage: false,
        info: { Title: d.name, CreationDate: builtAt, ModDate: builtAt, Producer: 'Scanner' }
      });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      const done = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(chunks))));
      for (const image of images) {
        doc.addPage();
        doc.image(image, 0, 0, { fit: [doc.page.width, doc.page.height], align: 'center' });
      }
      doc.end();
      return await done;
    }
    if (ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'heic') {
      const tilt = (drawn(`${d.name} tilt`) < 0.5 ? -1 : 1) * (1.2 + 1.6 * drawn(`${d.name} lean`));
      return await paperImage(blocks, d.name, ext === 'jpg' ? 'jpeg' : ext, tilt, scratch);
    }
    if (ext === 'docx' || ext === 'rtf' || ext === 'odt') {
      const html = join(scratch, 'doc.html');
      writeFileSync(html, htmlOf(blocks, d.name));
      const out = join(scratch, `doc.${ext}`);
      if (process.platform === 'linux') {
        const { pathToFileURL } = await import('node:url');
        const own = pathToFileURL(join(scratch, 'office')).href;
        execFileSync(
          'libreoffice',
          [
            '-env:UserInstallation=' + own,
            '--headless',
            '--convert-to',
            ext,
            '--outdir',
            scratch,
            html
          ],
          { timeout: 30000 }
        );
      } else execFileSync('/usr/bin/textutil', ['-convert', ext, '-output', out, html]);
      return readFileSync(out);
    }
    if (ext === 'xlsx') return xlsxOf(blocks);
    return Buffer.from(d.text);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The blocks as a small HTML page, for textutil to turn into Word or RTF. */
function htmlOf(blocks: Block[], title: string): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body: string[] = [];
  let open: 'ul' | 'table' | null = null;
  for (const b of blocks) {
    const want = b.kind === 'li' ? 'ul' : b.kind === 'row' ? 'table' : null;
    if (open && open !== want) body.push(`</${open}>`);
    if (want && open !== want) body.push(want === 'table' ? '<table border="1">' : '<ul>');
    open = want;
    if (b.kind === 'h') body.push(`<h2>${esc(b.text)}</h2>`);
    else if (b.kind === 'p') body.push(`<p>${esc(b.text)}</p>`);
    else if (b.kind === 'li') body.push(`<li>${esc(b.text)}</li>`);
    else if (b.kind === 'row')
      body.push(`<tr>${b.cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`);
  }
  if (open) body.push(`</${open}>`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body>${body.join('\n')}</body></html>`;
}

/** A one-sheet .xlsx: each table row a row, a heading or paragraph a row of one cell. Numbers stay
 * numbers. Written with fflate at the build's minute, so two builds give the same bytes. */
function xlsxOf(blocks: Block[]): Buffer {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const col = (i: number) => String.fromCharCode(65 + i);
  const rows = blocks
    .flatMap((b) => (b.kind === 'page' ? [] : [b.kind === 'row' ? b.cells : [b.text]]))
    .map((cells, r) => {
      return `<row r="${r + 1}">${cells
        .map((c, i) =>
          /^-?\d+(\.\d+)?$/.test(c)
            ? `<c r="${col(i)}${r + 1}"><v>${c}</v></c>`
            : `<c r="${col(i)}${r + 1}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`
        )
        .join('')}</row>`;
    });
  const xml = (s: string) =>
    new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`);
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const files = {
    '[Content_Types].xml': xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`
    ),
    '_rels/.rels': xml(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    ),
    'xl/workbook.xml': xml(
      `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`
    ),
    'xl/_rels/workbook.xml.rels': xml(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`
    ),
    'xl/worksheets/sheet1.xml': xml(
      `<worksheet xmlns="${main}"><sheetData>${rows.join('')}</sheetData></worksheet>`
    )
  };
  return Buffer.from(zipSync(files, { mtime: builtAt }));
}

/** A weekday and date in words, as a person writes a due date: "Thursday 19 November". */
function dayWords(day: number): string {
  const d = at(day, 12);
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

/**
 * The mail a persona gets when its file names none: invented, and shaped by its people so a
 * friend's recommendation comes from someone they know. Each persona file in this folder names its
 * own mail; this is for a new one.
 */
function defaultMail(persona: Persona): PersonaMail[] {
  const friend = persona.people[0]?.name ?? 'Robin Hale';
  return [
    {
      day: -2,
      hour: 17,
      from: 'Mara Quill',
      address: 'm.quill@eveningclasses.example',
      // To the class list, not to the person: a stranger's group mail, which is no ask of theirs.
      to: 'Evening class, week 6 <week6@eveningclasses.example>',
      subject: 'Evening class, week 6: homework',
      text: `Hello everyone,\n\nThanks for a lively session tonight. For homework, please sketch the same view three times at different times of day and write two lines on how the light changed.\n\nIt is due ${dayWords(3)}, at the start of class (7pm, Room 4).\n\nMara Quill\nEvening classes`
    },
    {
      day: -4,
      hour: 11,
      from: 'Fernhill Outdoor',
      address: 'orders@fernhill.example',
      subject: 'Your Fernhill Outdoor receipt, order FH-20817',
      html: `<html><body><h1>Thanks for your order</h1><p>Order FH-20817, paid ${dayWords(-4)}.</p><table><tr><td>Packable rain jacket, slate</td><td>£64.00</td></tr><tr><td>Delivery</td><td>£3.95</td></tr><tr><td><b>Total</b></td><td><b>£67.95</b></td></tr></table><p>Returns are free within 30 days.</p></body></html>`,
      attachments: ['FH-20817-receipt.pdf']
    },
    {
      day: -6,
      hour: 20,
      from: friend,
      subject: 'The podcast I mentioned',
      text: `You asked what I was listening to: it's called "Slow Roads", a series about walking old trade routes. Start with episode 4, the salt road one. Perfect for long drives.`
    },
    {
      day: -6,
      hour: 21,
      from: 'me',
      to: friend,
      subject: 'Re: The podcast I mentioned',
      text: 'Thank you! Downloading it now for the weekend.'
    },
    {
      day: -1,
      hour: 7,
      from: 'The Weekly Larder',
      address: 'hello@weeklylarder.example',
      list: true,
      subject: 'Five soups for a cold week',
      html: '<html><body><h2>Five soups for a cold week</h2><p>Leek and potato, a smoky lentil, roast squash, a quick miso and a proper minestrone.</p><p><a href="https://weeklylarder.example/unsubscribe">Unsubscribe</a></p></body></html>'
    },
    {
      day: -3,
      hour: 8,
      from: 'Northgate Cinema',
      address: 'news@northgatecinema.example',
      list: true,
      subject: 'This week at Northgate Cinema',
      text: 'New this week: a restored silent comedy with live piano on Friday, and family Saturdays at 10am.'
    }
  ];
}

writeFileSync(
  join(out, 'persona.json'),
  JSON.stringify({ ...p, today: today.toISOString() }, null, 2)
);
// The access a run should use: everything that lives in a home folder, nothing machine-wide.
writeFileSync(
  join(out, 'access.json'),
  JSON.stringify(
    {
      sources: {
        browser: true,
        files: true,
        git: true,
        messages: true,
        calendar: true,
        mail: true,
        agents: true
      },
      folders: [
        'Documents',
        'Downloads',
        'Desktop',
        'Code',
        ...(p.videos?.length ? ['Movies'] : [])
      ].map((f) => join(home, f)),
      deep: {
        documents: true,
        searches: true,
        aiPrompts: true,
        // Read by no one yet: written so a reader added later is judged on the same home.
        aiTurns: true,
        fullDisk: true,
        messages: true,
        calendar: true,
        mail: true
      },
      // A new setup has "Let Uuli open files when you ask" on: a chat reads this home live.
      liveReads: true,
      // And "Let Uuli change files when you ask": a work session may start in a repo of this home.
      liveWrites: true
    },
    null,
    2
  )
);
console.log(`Built ${p.name}'s Mac in ${out}`);
