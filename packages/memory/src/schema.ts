// The schema, applied on every open. Each statement is idempotent, so a new
// column or table lands by adding a statement here, never by editing one.
// A change to the data goes in `once.ts`, never here: everything here re-runs on
// every open, so a backfill here would undo the user's changes at each restart.
//
// The vector columns are as wide as the embedding model in use when the database is made
// (`@uuli/models/scale`): 384 for both small models. An existing one is never widened here.
import { embedderSpec } from '@uuli/models/scale';

const DIMS = embedderSpec().dims;

export const SCHEMA = `
create extension if not exists vector;

create table if not exists nodes (
  id text primary key,
  type text not null,
  source text,
  kind text,
  key text,
  label text not null,
  text text not null default '',
  bucket text,
  weight double precision not null default 0,
  at timestamptz,
  facts jsonb not null default '{}',
  tokens text[] not null default '{}',
  fingerprint text,
  hidden boolean not null default false,
  category text,
  embedding vector(${DIMS}),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
-- The check is replaced, not edited, so old databases follow.
alter table nodes drop constraint if exists nodes_type_check;
alter table nodes add constraint nodes_type_check
  check (type in ('item', 'entity', 'bucket', 'observation', 'topic'));
create index if not exists nodes_type on nodes (type);
create index if not exists nodes_bucket on nodes (bucket);
create index if not exists nodes_embedding on nodes using hnsw (embedding vector_cosine_ops);

create table if not exists edges (
  src text not null references nodes (id) on delete cascade,
  dst text not null references nodes (id) on delete cascade,
  kind text not null,
  weight double precision not null default 1,
  primary key (src, dst, kind)
);
create index if not exists edges_dst on edges (dst);

create table if not exists guardrails (
  id text primary key,
  kind text not null check (kind in ('never_store', 'never_say')),
  phrase text not null,
  category text,
  builtin boolean not null default false,
  enabled boolean not null default true,
  embedding vector(${DIMS}),
  created_at timestamptz not null default now()
);

create table if not exists runs (
  id text primary key,
  started_at timestamptz not null,
  finished_at timestamptz,
  status text not null,
  stats jsonb not null default '{}',
  choice jsonb
);

create table if not exists reveals (
  id text primary key,
  run_id text,
  created_at timestamptz not null default now(),
  payload jsonb not null
);

-- Null for old or completed reveals, empty at the first play screen, then the current beat id.
alter table reveals add column if not exists onboarding_beat text;

-- The day, as it happened on the Mac: every message, alert, app in front,
-- page, file and calendar event the watcher saw, while it was on. Local only; the user can
-- discard any of it. detail holds message text and never leaves the Mac except, with
-- "Let my AI sort what Uuli flags" on, the flagged lines.
create table if not exists moments (
  id text primary key,
  at timestamptz not null,
  source text not null,
  app text,
  kind text not null,
  title text not null,
  detail text,
  who text,
  conversation text,
  from_me boolean not null default false,
  minutes real,
  created_at timestamptz not null default now()
);
create index if not exists moments_at on moments (at);

-- Which app was in front before the watcher started, from Screen Time's Biome
-- store, kept because macOS keeps only about four weeks. After the watcher starts, its own focus
-- moments are the record, so time paused in a breather is never filled in from here.
create table if not exists app_history (
  id text primary key,
  start_at timestamptz not null,
  end_at timestamptz not null,
  bundle text not null,
  app text not null
);
create index if not exists app_history_start on app_history (start_at);

-- What Uuli keeps for the user: asks, promises, support requests, plans and dates, and
-- things they asked it to remember. One row per thing (subject), not per mention: a later
-- mention updates it and appends to history.
create table if not exists keepers (
  id text primary key,
  kind text not null,
  title text not null,
  detail text,
  who text,
  app text,
  conversation text,
  due timestamptz,
  due_text text,
  all_day boolean not null default false,
  subject text,
  status text not null default 'open',
  confidence text not null default 'heard',
  evidence jsonb not null default '[]',
  history jsonb not null default '[]',
  found timestamptz not null default now(),
  checked timestamptz,
  ask_again boolean not null default false,
  sorter text not null default 'rules'
);
create index if not exists keepers_status on keepers (status, due);
-- Your list: an ask the user took on is committed without changing what it
-- was (someone asked); reply holds the user's own words and when they said them.
alter table keepers add column if not exists committed boolean not null default false;
alter table keepers add column if not exists reply text;
alter table keepers add column if not exists reply_at timestamptz;
-- Which message was the user's yes, and the replies the user said were not about this item, so
-- a re-read never pairs them again.
alter table keepers add column if not exists reply_id text;
alter table keepers add column if not exists not_replies jsonb not null default '[]';
-- Live, not an inbox of old chores: when Uuli first kept an item, and whether it
-- came from the one-time catch-up of what happened before Uuli started.
alter table keepers add column if not exists added timestamptz not null default now();
alter table keepers add column if not exists catchup boolean not null default false;
-- Whose words the title is: 'you' typed it, 'them' (it came from someone else's
-- message, or text the person picked), 'ai' (their AI wrote it). A title goes to their AI over
-- MCP or with tools on only when the person typed it. A row nobody marked is not typed; the step
-- 'title-by-backfill' (src/once.ts) marks the rows already typed before this column.
alter table keepers add column if not exists title_by text not null default 'them';
-- What the user's connected AI last changed about the item over MCP: what it did,
-- when, its note, and the fields as they were, so Your list can show it with Undo.
alter table keepers add column if not exists ai_change jsonb;
-- Your list keeps what is for the user: who a group line was aimed at and the
-- group's name (both null on rows kept before), and why the user waved an item off.
alter table keepers add column if not exists aim text;
alter table keepers add column if not exists channel text;
alter table keepers add column if not exists reason text;

-- What the user cares about (docs/decisions/2026-11-25_what-you-care-about.md):
-- one row per care, inferred on the Mac from what they do or told by them. score is Uuli's own
-- confidence, 0 to 100; status is the user's side: inferred, confirmed, adjusted (in their
-- words) or declined. A question is asked at 50 to 84; one skipped waits until ask_after.
create table if not exists cares (
  id text primary key,
  area text not null,
  statement text not null,
  question text,
  who text,
  evidence jsonb not null default '[]',
  score integer not null default 0,
  status text not null default 'inferred',
  answer text,
  your_words text,
  skips integer not null default 0,
  ask_after timestamptz,
  by text not null default 'rules',
  found timestamptz not null default now(),
  updated timestamptz not null default now(),
  answered timestamptz
);
create index if not exists cares_status on cares (status, score);
-- A care's rhythm (docs/decisions/2026-11-26_uuli-keeps-what-you-tell-it.md): how
-- many days between nudges (0: never nudge; null: no rhythm), when the user last did it (Done, or
-- a chat note), when the messages last showed it (staying in touch only), and a Not now's rest.
alter table cares add column if not exists every_days integer;
alter table cares add column if not exists last_done timestamptz;
alter table cares add column if not exists last_seen timestamptz;
alter table cares add column if not exists rest_until timestamptz;
-- "Not quite": the user's words for a care are their claim in the truth layer, bound here by id
-- (docs/decisions/2026-12-07_one-truth-layer.md), so the card and What you told Uuli read one record.
alter table cares add column if not exists words_claim text;

-- What each list item is about (docs/decisions/2026-11-25_what-each-thing-is-about.md): Uuli's read (the job,
-- what done looks like, what it needs, how firm its deadline is, the cares it touches) and the
-- signature of what it was read from, so a changed item is read again.
alter table keepers add column if not exists about jsonb;
alter table keepers add column if not exists about_key text;

-- Ready to send (docs/decisions/2026-11-25_ready-to-send.md): a reply the user's AI drafted for one list item, what will
-- be sent (their edit, or the draft as it came), where and to whom, and how it ended. Nothing is
-- sent before the user approves that one send; status sending is the 10 seconds Undo still works.
create table if not exists ready (
  id text primary key,
  item_id text not null,
  channel text not null,
  app text,
  to_name text,
  to_handle text,
  text text not null,
  draft text not null,
  note text,
  checks jsonb not null default '[]',
  status text not null default 'ready',
  send_at timestamptz,
  sent_at timestamptz,
  result text,
  created timestamptz not null default now()
);
create index if not exists ready_status on ready (status, created);
-- What it is: a reply to send, or a plan, a checklist or a payment note for the user to use.
alter table ready add column if not exists shape text not null default 'reply';
-- The claims it was written from, by id: it is out of date once one of them no longer stands.
alter table ready add column if not exists rests_on jsonb not null default '[]';
-- A reply's sentences that still say what a rule keeps from its reader after one rewrite, each
-- {rule, phrase, sentence, who?, key?}: its card holds Copy off and it never goes to Messages.
alter table ready add column if not exists held jsonb not null default '[]';
-- What a rule of the user's kept out of a reply, each {rule, phrase, who, to}, as the check said it
-- when the reply was written: its card offers "This message only" for each. Never read from words.
alter table ready add column if not exists left_out jsonb not null default '[]';

-- Learn from you (docs/decisions/2026-11-25_uuli-learns-from-you.md): one row per thing Uuli learned from a correction, found
-- again by its key so a repeat strengthens it. A lesson taken back rests for 30 days.
-- Getting to know you (docs/decisions/2026-11-25_getting-to-know-you.md): the
-- user's answer to each question, 1 (not me) to 5 (that's me), or null for skipped. Kept on the
-- Mac; only the plain preferences worked out from them may leave, as guarded lines.
create table if not exists answers (
  item text primary key,
  value integer,
  at timestamptz not null default now()
);

create table if not exists lessons (
  id text primary key,
  kind text not null,
  key text not null,
  text text not null,
  why text not null,
  effect jsonb not null default '{}',
  count integer not null default 1,
  status text not null default 'active',
  at timestamptz not null default now(),
  undone_at timestamptz
);

-- Ask me tomorrow: the slipping nudge stays quiet on this item until then.
alter table keepers add column if not exists quiet_until timestamptz;

-- Chats with Uuli: many at once, each its own thread.
create table if not exists chats (
  id text primary key,
  title text not null,
  context text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Keep the cleanup address until the background job has released the local ref.
create table if not exists turn_checkpoints (
  chat_id text not null, turn_id text not null, folder text not null, identity text not null,
  common_dir text, tip text, before_tree text not null, after_tree text not null,
  files_changed integer not null, added integer not null, removed integer not null,
  created_at timestamptz not null default now(),
  primary key(chat_id,turn_id)
);
create index if not exists turn_checkpoints_recent on turn_checkpoints(chat_id,created_at desc);

-- Decisions only. No card data, command arguments, paths, addresses or approval tokens.
create table if not exists approval_history (
  id text primary key,
  decided_at timestamptz not null default now(),
  chat_id text references chats (id) on delete cascade,
  provider text,
  profile_id text,
  category text not null,
  decision text not null,
  scope text not null
);
create index if not exists approval_history_time on approval_history (decided_at);
create table if not exists chat_messages (
  id text primary key,
  chat_id text not null references chats (id) on delete cascade,
  role text not null,
  text text not null,
  sources jsonb,
  created_at timestamptz not null default now()
);
-- Installed copies start with an empty Inbox. A successful answer and its
-- unread marker commit together. No copy of the answer is kept elsewhere.
alter table chat_messages add column if not exists inbox_unread boolean not null default false;
create index if not exists unread_answers on chat_messages(chat_id, created_at desc) where inbox_unread;
-- Null the chat link on deletion so the phone can still clear an opaque alert.
-- Never store a token, decision code, card or preview here.
create table if not exists phone_alerts (
  device text not null, pairing text not null, item text not null,
  chat_id text references chats(id) on delete set null,
  kind text not null, queued_at timestamptz not null default now(),
  handle text unique, sent_at timestamptz, retired boolean not null default false,
  primary key(pairing,item)
);
create index if not exists phone_alert_expiry on phone_alerts(queued_at);
create table if not exists saved_artifacts (
 id text primary key,
 chat_id text not null references chats(id) on delete cascade,
 line text not null references chat_messages(id) on delete cascade,
 title text not null, source text not null, live boolean not null,
 saved timestamptz not null default now(),
 revision integer not null default 0,
 data jsonb not null default '{}'::jsonb
);
create index if not exists chat_messages_chat on chat_messages (chat_id, created_at);
-- A question is display text only. Its answer code and the live request never leave memory.
create table if not exists chat_questions (
  id text primary key,
  source text not null references chat_messages(id) on delete cascade,
  provider text not null,
  questions jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists chat_questions_source on chat_questions (source);
-- The checked representation stays outside message history and search.
create table if not exists chat_attachments (
  message_id text not null references chat_messages(id) on delete cascade,
  position_in_message integer not null,
  marker text not null,
  body text not null,
  png bytea,
  primary key (message_id, position_in_message)
);

-- Your voice (docs/decisions/2026-11-20_your-voice-studied-on-the-mac.md): pieces of
-- the user's own writing (messages they sent, their commit messages, documents they wrote, their
-- own video captions, opt-in their AI prompts), guarded before they land here, only while "Let my
-- AI study how I write" is on. register: texting, team-chat, long-form or spoken. Kept on the Mac;
-- a guarded handful leaves only to the user's own AI, for the voice guide and a writing request.
create table if not exists writing (
  id text primary key,
  source text not null,
  register text not null,
  text text not null,
  origin text,
  words integer not null default 0,
  at timestamptz,
  embedding vector(${DIMS}),
  added timestamptz not null default now()
);
create index if not exists writing_register on writing (register, at);
create index if not exists writing_embedding on writing using hnsw (embedding vector_cosine_ops);
-- Every piece carries its source, so Uuli can cite it and open it again: the app,
-- the conversation key and its name (the group, or the other person as Contacts has it), whether
-- it was a group, the user's own line, and the reader's id (imessage:<ROWID>, a repo@sha, a file#n).
alter table writing add column if not exists app text;
alter table writing add column if not exists conversation text;
alter table writing add column if not exists conversation_name text;
alter table writing add column if not exists is_group boolean;
alter table writing add column if not exists from_me boolean not null default true;
alter table writing add column if not exists native_id text;

create table if not exists settings (
  key text primary key,
  value jsonb not null
);

-- The log: every event a source read and the door let in, in the order it arrived.
-- Only memory's own methods write it. Scanned bodies (pages, searches, documents) never enter it;
-- a message's text stays only until the processors that read it have passed it.
create table if not exists events (
  seq bigint generated always as identity,
  id text primary key,
  at timestamptz not null,
  seen timestamptz not null,
  source text not null,
  kind text not null,
  handles text[] not null default '{}',
  body jsonb not null default '{}'
);
create unique index if not exists events_seq on events (seq);
create index if not exists events_source on events (source, seq);
create index if not exists events_kind on events (kind, at);

-- What a chat answer rested on, so "That's wrong" can correct it.
alter table chat_messages add column if not exists cites jsonb;
-- Every claim, list item and occurrence an answer cited (claim:<id>, item:<id>, event:<id>):
-- the chat's working set, read again first for the next question.
alter table chat_messages add column if not exists refs jsonb;
-- The emoji Uuli put on the user's message, picked on the Mac; null for none.
alter table chat_messages add column if not exists reaction text;
-- What Uuli noted from one of the user's lines: the told lines it kept and the cares it
-- marked done, each with what to put back on Undo.
alter table chat_messages add column if not exists noted jsonb;
-- The steps an answer took, folded under it: what Uuli and the AI did, in words with
-- counts and dates, never what a tool gave back.
alter table chat_messages add column if not exists trail jsonb;

-- Chat folders and the archive: chats selected in the sidebar are deleted, archived or filed.
-- A chat is in at most one folder; an archived chat keeps its folder for when it
-- comes back. Deleting a folder is done in the core, which says what happens to its chats.
create table if not exists chat_folders (
  id text primary key,
  name text not null,
  position int not null default 0,
  created_at timestamptz not null default now()
);
-- Child folders survive deletion of a parent, including bulk deletes.
alter table chat_folders add column if not exists parent_id text references chat_folders(id) on delete set null;
create index if not exists chat_folder_parent on chat_folders(parent_id);
alter table chats add column if not exists archived_at timestamptz;
alter table chats add column if not exists folder_id text;
-- A chat's title in the sidebar and lists: null follows the user's rules (a chat that made one, or
-- whose first words a rule names, shows "Private chat, <day>"), true the user marked it private,
-- false they chose to show its title (apps/core chat-privacy.ts).
alter table chats add column if not exists title_private boolean;
alter table chats add column if not exists title_renamed boolean not null default false;
-- An explicit interaction survives clearing a draft. Viewing alone only postpones expiry.
alter table chats add column if not exists interacted boolean not null default false;
alter table chats add column if not exists last_viewed_at timestamptz;
create index if not exists chats_folder on chats (folder_id);

-- What left this Mac for an AI: one row per request, written before it is sent.
-- Counts only, never the words, so Forget and a late never-say rule have nothing to reach here.
create table if not exists egress (
  id text primary key,
  at timestamptz not null,
  purpose text not null,
  to_ai text not null,
  profile text,
  model text,
  tools boolean not null default false,
  bytes integer not null,
  tokens integer,
  withheld jsonb not null default '[]',
  pieces integer,
  ok boolean,
  ms integer
);
create index if not exists egress_at on egress (at);

-- Notes an ability wants on Home. Replaced as a whole on each run of that ability.
create table if not exists notes (
  id text primary key,
  ability text not null,
  text text not null,
  about text,
  at timestamptz,
  made timestamptz not null default now()
);
create index if not exists notes_ability on notes (ability);

-- The tools a request's AI ran, by server and name. Null when Uuli could not tell;
-- a row written before this column reads as null with tools on and empty with them off.
alter table egress add column if not exists tools_used jsonb;

-- An all-day due is a date, not a time: a list item is due at an instant (due) or on
-- a day (due_day), never both. A date has no zone, so the day the user meant cannot drift into the
-- evening before. The check is added only once, since a constraint cannot say "if not exists".
alter table keepers add column if not exists due_day date;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'keepers_due_or_day') then
    alter table keepers add constraint keepers_due_or_day check (due is null or due_day is null);
  end if;
end $$;

-- The words the user ticked to add to a built-in guardrail. The default covers the
-- rows kept before.
alter table guardrails add column if not exists also text[] not null default '{}';
-- Who a rule keeps something from, the people it names, and the words written in its place
-- (docs/decisions/2026-12-07_held-never-missing.md). Null: the rule's defaults.
alter table guardrails add column if not exists audience text[];
alter table guardrails add column if not exists people text[];
alter table guardrails add column if not exists stand_in text;
-- Who may still know though the audience takes them in ("Karen", "work"): a rule's exceptions
-- (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Null: none.
alter table guardrails add column if not exists exceptions text[];
-- The words a rule was widened into, each {word, for?, context?, from}
-- (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Null: never widened.
alter table guardrails add column if not exists related jsonb;
-- A rule's three answers (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md):
-- the groups it is kept from (people by name stay in \`people\`), whether the user's AI may read it
-- ('may read' or 'may not read'), and whether their own screens show or cover it ('shown' or
-- 'covered'). Null until the once step \`rule-three-answers\` reads them from \`audience\`.
alter table guardrails add column if not exists groups text[];
alter table guardrails add column if not exists ai text;
alter table guardrails add column if not exists screens text;
-- Details of a rule's thing that may still be said to the readers it is kept from ("Sat 20 Feb")
-- (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Null: none.
alter table guardrails add column if not exists may_say text[];
-- The words a rule holds by, filled by the AI's rule tool (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Null: its phrase words.
alter table guardrails add column if not exists words text[];
-- A built-in topic's words the person took off its list under its switch. Null: none.
alter table guardrails add column if not exists dropped text[];

-- A chat answer that failed is kept as one failed row, so the chat shows it and later turns leave
-- it out; held is what the guard kept back from the answer, by category and count.
alter table chat_messages add column if not exists failed boolean not null default false;
alter table chat_messages add column if not exists held jsonb;
-- The Never say rules an answer made when the user asked in the chat to keep something private,
-- each {id, phrase}, for the Undo under it (apps/core chat-rules.ts).
alter table chat_messages add column if not exists rules jsonb;
-- Someone else's words reached the AI while it wrote this answer (apps/core live/taint.ts): every
-- later change in the chat waits on a card. Set only from where lines came from.
alter table chat_messages add column if not exists others_read boolean not null default false;

-- The scan snapshot reads each item's latest event: this index serves it in order,
-- so it does not sort the whole log.
create index if not exists events_item on events ((body->>'itemId'), seq desc) where body ? 'itemId';

-- What the day noted, searchable by meaning. Null until a moment is embedded.
alter table moments add column if not exists embedding vector(${DIMS});
create index if not exists moments_embedding on moments using hnsw (embedding vector_cosine_ops);

-- The order ledger rows were written in. PGlite's clock counts in milliseconds, so
-- requests sent together often share a time, and their random ids put them in a random order.
-- Rows kept before this are numbered as the column is added, in the order the table holds them.
alter table egress add column if not exists seq bigserial;

-- The full text Uuli read with the user's yes (docs/decisions/2026-12-01_uuli-keeps-the-full-text.md),
-- kept as passages so Uuli and the user's own AI can answer specifics. source is the source kind
-- Forget takes, or open-brain; kind is what it is (doc, page, search, commit, prompt, message,
-- alert, event, thought). item is the scanned item or message it came from, so a changed item's
-- passages are replaced together. Every passage passed the guard first. embedding is null until
-- embedded; the words index finds it meanwhile.
create table if not exists passages (
  id text primary key,
  source text not null,
  kind text not null,
  item text not null,
  title text,
  text text not null,
  at timestamptz,
  from_me boolean,
  who text,
  conversation text,
  app text,
  embedding vector(${DIMS}),
  added timestamptz not null default now(),
  tsv tsvector generated always as (to_tsvector('english', coalesce(title, '') || ' ' || text)) stored
);
create index if not exists passages_item on passages (item);
create index if not exists passages_source on passages (source, kind, at);
create index if not exists passages_embedding on passages using hnsw (embedding vector_cosine_ops);
create index if not exists passages_tsv on passages using gin (tsv);
-- A page's full address, kept with its passages (docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md).
alter table passages add column if not exists url text;
create index if not exists passages_url on passages (url) where url is not null;

-- The truth layer (docs/decisions/2026-12-07_one-truth-layer.md). One row per atomic statement,
-- with a random id. A slot claim's value is typed by its slot (@uuli/contract SLOTS); a claim with
-- no slot is prose, held by links only. Only the core's truth/apply.ts changes status and links.
create table if not exists claims (
  id text primary key,
  subject text not null,
  about text[] not null default '{}',
  slot text,
  value jsonb,
  text text not null,
  words text,
  words_by text check (words_by in ('you', 'them', 'uuli')),
  source text not null,
  origin text,
  force text not null check (force in ('settles', 'states', 'tentative', 'asks')),
  bound text not null check (bound in ('exact', 'sure', 'unsure')),
  status text not null default 'standing'
    check (status in ('standing', 'superseded', 'contested', 'ended', 'retired', 'undone')),
  said_at timestamptz not null,
  valid_from timestamptz,
  valid_to timestamptz,
  over jsonb,
  question text,
  confidence text,
  evidence text[] not null default '{}',
  receipts jsonb not null default '[]',
  embedding vector(${DIMS}),
  seq bigserial
);
create index if not exists claims_subject on claims (subject, slot);
create index if not exists claims_live on claims (status) where status in ('standing', 'contested');
create index if not exists claims_about on claims using gin (about);

-- One fingerprint per Supabase project and thought. A missing claim remembers a deletion.
create table if not exists open_brain_rows (
  key text primary key,
  claim_id text references claims(id) on delete set null,
  base text,
  pending text,
  independent boolean not null default false
);
create index if not exists open_brain_claim on open_brain_rows (claim_id);

-- How two claims relate: supersedes, contests, answers, rests-on. A link goes with either claim.
create table if not exists claim_links (
  from_id text not null references claims (id) on delete cascade,
  to_id text not null references claims (id) on delete cascade,
  kind text not null check (kind in ('supersedes', 'contests', 'answers', 'rests-on')),
  primary key (from_id, to_id, kind)
);
create index if not exists claim_links_to on claim_links (to_id);

-- Text built from claims, one part per sentence or card, each with the claim ids it rests on
-- ({ text, rests_on }). A part shows only while every claim it rests on stands.
create table if not exists renderings (
  key text primary key,
  parts jsonb not null default '[]',
  built_seq bigint not null default 0,
  built_at timestamptz not null default now()
);

-- One row per thing the user (or a writer) did to what Uuli holds, written in the same transaction
-- as the change. undo holds ids and statuses only, never words.
create table if not exists truth_changes (
  seq bigserial primary key,
  at timestamptz not null,
  action text not null,
  claims text[] not null default '{}',
  undo jsonb not null,
  undoes bigint,
  undone_at timestamptz
);

-- Every calendar occurrence from two days back to 120 days ahead, repeats one row each, replaced
-- whole on each calendar read by the calendar-ahead processor. Every field passed the door.
-- id: '<calendar event id>@<start ISO>'; series: the repeating event's id, null for a one-off.
create table if not exists calendar_ahead (
  id text primary key,
  series text,
  title text not null,
  at timestamptz not null,
  end_at timestamptz,
  all_day boolean not null default false,
  day date,
  calendar text,
  location text,
  invited boolean not null default false,
  cancelled boolean not null default false,
  people integer not null default 0,
  read_at timestamptz not null
);
create index if not exists calendar_ahead_at on calendar_ahead (at);
create index if not exists calendar_ahead_series on calendar_ahead (series);
-- The Memory node the scan keeps for the same occurrence, so a press on a calendar line binds to
-- its row by id.
alter table calendar_ahead add column if not exists node text;
create index if not exists calendar_ahead_node on calendar_ahead (node);

-- A writer's own name for what it formed (a reveal or Mirror finding, a topic, a headline
-- sentence's place, a line in the user's own words), so the writer finds its claim again run after
-- run. Never made by a reader from words.
alter table claims add column if not exists handle text;
create index if not exists claims_handle on claims (handle) where handle is not null;

-- The person a list item is with, by thing id, so the truth layer knows who asked. Null until a
-- writer knows it.
alter table keepers add column if not exists person text;

-- The writer's own keys for finding a claim again, never its sentence words: a topic's top
-- keywords, a finding's bucket.
alter table claims add column if not exists keys text[];

-- The old store of beliefs, replaced by claims (docs/decisions/2026-12-07_one-truth-layer.md).
drop table if exists beliefs;

-- The list item another one rests on, by id: "Lovely, I'll get a cake in" rests on the tea it
-- answered, and took its date from it. When the item it rests on moves, every open item resting on
-- it that still had the old date moves with it, once, in the same write, whoever moved it (a press,
-- a chat, the watcher, an Undo). One moved on its own since keeps its own date. When it goes off the
-- list, each one resting on it asks whether it still holds. Null for an item that rests on nothing.
alter table keepers add column if not exists rests_on text;
create index if not exists keepers_rests_on on keepers (rests_on) where rests_on is not null;
create or replace function keepers_follow() returns trigger language plpgsql as $f$
begin
  if (old.due is distinct from new.due or old.due_day is distinct from new.due_day) then
    update keepers set due = new.due, due_day = new.due_day, ai_change = null,
      history = history || jsonb_build_array(jsonb_build_object(
        'at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'change', 'Moved with "' || left(new.title, 120) || '"'))
    where rests_on = new.id and id <> new.id and status in ('open', 'maybe-changed')
      and due is not distinct from old.due and due_day is not distinct from old.due_day;
  end if;
  if old.status in ('open', 'maybe-changed') and new.status = 'dismissed' then
    update keepers set status = 'maybe-changed', ask_again = true, ai_change = null,
      history = history || jsonb_build_array(jsonb_build_object(
        'at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'change', 'What it rests on is off your list: "' || left(new.title, 120) || '"'))
    where rests_on = new.id and id <> new.id and status = 'open';
  end if;
  return null;
end $f$;
-- On every update, not "of due, due_day, status": a column list would tie the columns to the
-- trigger, and an older database that lacks one could not gain it.
drop trigger if exists keepers_follow on keepers;
create trigger keepers_follow after update on keepers
  for each row execute function keepers_follow();

-- Your list's states (docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md):
-- waiting_on is who the item waits on now ('' when the user named no one); null while it is the
-- user's to do. event_ref is the calendar's own id for the event the item is on (the part of a
-- calendar_ahead id before the '@'), so the item and its event stay linked when either moves.
alter table keepers add column if not exists waiting_on text;
alter table keepers add column if not exists event_ref text;

-- Where an item came from (docs/decisions/2026-12-11_an-item-shows-the-words-it-rests-on.md):
-- quote is the words of its message the job rests on, as the sorter copied them and the Mac found
-- them in the line; null when none was found. unsure marks an item Uuli is not sure is the user's
-- (docs/decisions/2026-12-11_an-item-uuli-is-not-sure-of-waits-apart.md) until they say.
alter table keepers add column if not exists quote text;
alter table keepers add column if not exists unsure boolean not null default false;

create table if not exists task_details (
 item_id text primary key references keepers(id) on delete cascade,
 priority smallint not null default 0 check(priority between -1 and 1),
 started boolean not null default false
);
create table if not exists task_entries (
 item_id text references keepers(id) on delete cascade,
 id text not null,
 note text,
 created timestamptz not null default now(),
 primary key(item_id,id)
);
create index if not exists ready_task on ready (item_id,created) where id like 'task:%';
create index if not exists task_thread on passages (conversation, at)
 where source='messages' and app='Messages' and kind='message';

alter table egress add column if not exists input_tokens integer;
alter table egress add column if not exists output_tokens integer;

-- Unfinished typing never participates in chat history, recall or writing samples.
create table if not exists unfinished (
  slot text primary key,
  chat_id text references chats (id) on delete cascade,
  body text not null,
  original text
);
create table if not exists agents (
  id text primary key, name text not null, slug text not null,
  scope text not null, folder_id text, builtin boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  role text not null, icon text not null, summary text not null default '',
  instructions text not null default '', target jsonb not null
);
alter table agents add column if not exists connections jsonb;
create table if not exists mcp_connections (
 id uuid primary key, slug text unique not null, kind text not null,label text not null,description text not null,
 transport text not null, config jsonb not null, tools jsonb not null default '[]',status text not null,
 last_synced_at timestamptz,last_error text,created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table agents add column if not exists personality text not null default '';
alter table agents add column if not exists deleted_at timestamptz;
alter table agents add column if not exists retirement jsonb;
create table if not exists workflows (
  id text primary key, name text not null, slug text not null,
  scope text not null, folder_id text, builtin boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  description text not null default '', stages jsonb not null, soft_token_alert bigint
);
create unique index if not exists agents_slug on agents (coalesce(folder_id,''), lower(slug));
create unique index if not exists workflows_slug on workflows (coalesce(folder_id,''), lower(slug));
-- A proposal has no authority to run. Removing its source message also removes the request.
create table if not exists workflow_proposals (
  id text primary key, source text not null references chat_messages(id) on delete cascade,
  status text not null, proposal jsonb, created_at timestamptz not null default now()
);
create index if not exists proposal_source on workflow_proposals(source);
create table if not exists workflow_runs (
  id text primary key, batch_id text, folder_id text,
  parent_chat_id text not null references chats(id) on delete cascade,
  workflow_id text references workflows(id) on delete set null,
  title text not null, source_ref jsonb, status text not null,
  current_stage_index integer not null default 0, version integer not null default 1,
  stages jsonb not null, artifacts jsonb not null default '{}', soft_token_alert bigint,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table workflow_runs add column if not exists alerts_muted boolean not null default false;
alter table workflow_runs add column if not exists initiative_id text;
alter table workflow_runs add column if not exists initiative_title text;
alter table workflow_runs add column if not exists build_wave integer;
create index if not exists workflow_waves on workflow_runs(initiative_id, build_wave)
  where initiative_id is not null;
create index if not exists workflow_parent on workflow_runs(parent_chat_id);
create table if not exists wake_events (
  id text primary key,
  run_id text not null references workflow_runs(id) on delete cascade,
  chat_id text not null references chats(id) on delete cascade,
  slot text not null, body text not null,
  status text not null default 'pending', nonce text,
  attempts integer not null default 0,
  due timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists wake_pending on wake_events(run_id,due)
  where status in ('pending','delivering');
create table if not exists workflow_tasks (
  id text primary key, run_id text not null references workflow_runs(id) on delete cascade,
  stage_id text not null, agent_id text, child_chat_id text references chats(id) on delete set null,
  title text not null, brief text not null, goal text not null default '',
  target jsonb not null, workspace jsonb not null, status text not null,
  loop_count integer not null default 0, stage_attempt integer not null default 1,
  receipt jsonb, escalation jsonb, started_at timestamptz, finished_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists workflow_stage on workflow_tasks(run_id,stage_id,stage_attempt);
create index if not exists workflow_child on workflow_tasks(child_chat_id);
create table if not exists workflow_events (
  id text primary key, run_id text not null references workflow_runs(id) on delete cascade,
  task_id text, kind text not null, payload jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists workflow_timeline on workflow_events(run_id,created_at);
alter table egress add column if not exists chat_id text;
alter table egress add column if not exists workflow_id text;
alter table egress add column if not exists run_id text;
alter table egress add column if not exists stage_id text;
alter table egress add column if not exists task_id text;
alter table egress add column if not exists agent_id text;
alter table egress add column if not exists stage_attempt integer;
alter table egress add column if not exists cache_read_tokens integer;
alter table egress add column if not exists cache_write_tokens integer;
create index if not exists egress_stage on egress(run_id,stage_id);
create index if not exists egress_workflow on egress(workflow_id,at);
create index if not exists egress_agent on egress(agent_id,at);

create index if not exists unfinished_chat on unfinished (chat_id);

alter table egress add column if not exists cost_usd double precision;

-- Which ACP agent a request went to: a preset id, or 'custom'. Null means not known.
alter table egress add column if not exists acp_agent text;

-- True when the version that wrote a Codex row counts one turn alone. Null on every older row: a
-- resumed thread could then save earlier turns again, and nothing else on the row says so. Never
-- fill it in later, and never work it out from a date.
alter table egress add column if not exists turn_only boolean;

`;

/** A vector as the text a `vector(n)` column takes in a query parameter (`$n::vector`). */
export const vec = (v: number[]): string => `[${v.map((x) => x.toFixed(6)).join(',')}]`;
