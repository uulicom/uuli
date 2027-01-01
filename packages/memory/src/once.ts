// Data changes that run exactly once per database (the schema re-runs on every open). Each step
// runs right after the schema, in one transaction, its name recorded in the `once` setting.
import type { Db } from './db.ts';
import { MIGRATE_AUDIENCE_SQL } from './rule-answers.ts';

/**
 * Where the core-swap reset keeps the old watcher's and writing collector's cursors, apart:
 * `{ watch?: { messages?, 'browser.visits'? }, writing?: { messages? } }`, each in its new
 * source's cursor format. Read by `apps/core/src/lib/server/sources/floors.ts`.
 */
export const RESET_FLOORS = 'reset-floors';

export const ONCE: { name: string; sql: string }[] = [
  {
    // The core swap: what scans made goes, what the user made or chose stays (keepers, moments,
    // chats, writing, guardrails, chosen settings). `core-swap` marks a database that had a run or
    // a reveal, decided before those rows go, so the landing can say why the reveal is gone. The
    // old cursors are copied into RESET_FLOORS before they go: a new source with no cursor looks
    // back a year, and only they mark what the old readers passed over, a breather's gap too.
    name: 'core-swap-reset',
    sql: `
insert into settings (key, value)
  select 'core-swap', jsonb_build_object('at', now())
  where exists (select 1 from runs) or exists (select 1 from reveals)
  on conflict (key) do update set value = excluded.value;
insert into settings (key, value)
  select '${RESET_FLOORS}', floors from (
    select jsonb_strip_nulls(jsonb_build_object(
      'watch', nullif(jsonb_strip_nulls(jsonb_build_object(
        'messages', to_jsonb(nullif(jsonb_strip_nulls(jsonb_build_object(
          'imessage', w->'imessage', 'whatsapp', w->'whatsapp', 'alert', w->'alert')), '{}')::text),
        'browser.visits', w->'browser')), '{}'),
      'writing', nullif(jsonb_strip_nulls(jsonb_build_object(
        'messages', to_jsonb(nullif(jsonb_strip_nulls(jsonb_build_object(
          'imessage', s->'imessage', 'whatsapp', s->'whatsapp')), '{}')::text))), '{}')
    )) as floors
    from (select (select value->'cursors' from settings where key = 'watch') as w,
                 (select value->'cursors' from settings where key = 'writing-state') as s) old
  ) found
  where floors <> '{}'::jsonb
  on conflict (key) do update set value = excluded.value;
delete from edges;
delete from nodes;
delete from runs;
delete from reveals;
delete from events;
delete from settings where key in ('summary', 'mirror');
update settings set value = value - 'cursors' - 'backfilled' where key = 'watch';
update settings set value = value - 'cursors' where key = 'writing-state';
`
  },
  {
    // Whose words an old list item's title is: only a promise the rules titled from a message the
    // user sent (`reply`) is marked theirs. Every other old row stays held back, since its title
    // may restate someone else's line.
    name: 'title-by-backfill',
    sql: `update keepers set title_by = 'you' where kind = 'promise' and reply is not null and sorter = 'rules';`
  },
  {
    // An all-day due becomes `due_day`, so its day cannot drift into the evening before. The AI
    // sorter saved all-day dates as midnight UTC, so an AI row at exactly 00:00Z keeps that date;
    // other rows saved local time, read in the session zone `prepare` set. A Change's "before" is
    // converted the same way, so Undo puts back a day. The next step drops `all_day`, so this runs
    // only while the column exists, as dynamic SQL.
    name: 'all-day-keeps-its-day',
    sql: `
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_name = 'keepers' and column_name = 'all_day') then
    execute $q$
      update keepers set
        due_day = case when sorter = 'ai' and (due at time zone 'UTC')::time = '00:00'
                       then (due at time zone 'UTC')::date else due::date end,
        due = null
      where all_day and due is not null
    $q$;
    execute $q$
      update keepers set ai_change = jsonb_set(ai_change, '{before}',
          (ai_change->'before') || jsonb_build_object(
            'due', null,
            'due_day', case when sorter = 'ai'
                              and ((ai_change->'before'->>'due')::timestamptz at time zone 'UTC')::time = '00:00'
                            then ((ai_change->'before'->>'due')::timestamptz at time zone 'UTC')::date
                            else ((ai_change->'before'->>'due')::timestamptz)::date end,
            'all_day', false))
      where (ai_change->'before'->>'all_day')::boolean
        and ai_change->'before'->>'due' is not null
    $q$;
  end if;
end $$;
`
  },
  {
    // Drops the all-day flag, and its key in each Change's "before", now that both are days.
    name: 'all-day-dropped',
    sql: `
update keepers set ai_change = jsonb_set(ai_change, '{before}', (ai_change->'before') - 'all_day')
  where ai_change->'before' ? 'all_day';
alter table keepers drop column if exists all_day;
`
  },
  {
    // Limits `title_by` to the three answers. Any old row outside them first becomes 'them' (the
    // default, which holds a title back), so the check cannot fail the open; it is added only where
    // missing, so a database whose `once` setting was lost still opens.
    name: 'title-by-checked',
    sql: `
do $$
declare odd integer;
begin
  update keepers set title_by = 'them' where title_by not in ('you', 'them', 'ai');
  get diagnostics odd = row_count;
  if odd > 0 then
    raise notice 'set % list items whose title_by was none of you, them or ai to them', odd;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'keepers_title_by') then
    alter table keepers add constraint keepers_title_by check (title_by in ('you', 'them', 'ai'));
  end if;
end $$;
`
  },
  {
    // An old AI-sorted promise's title is the AI's, so it is marked `ai`, as a new one is; held
    // back as 'them' it never showed as slipping. Only `you` reaches the user's AI as their words.
    name: 'title-by-sorted-promise',
    sql: `update keepers set title_by = 'ai' where kind = 'promise' and title_by = 'them' and sorter = 'ai';`
  },
  {
    // A rule's one mixed audience list becomes its three answers, with the same effect: who it is
    // kept from, whether the AI may read it, whether the user's screens cover it
    // (`answersFromAudience` in rule-answers.ts says the same in TypeScript). The old column stays.
    name: 'rule-three-answers',
    sql: MIGRATE_AUDIENCE_SQL
  },
  {
    // The details each rule lets be said ("Sat 20 Feb") move from the setting that kept them beside
    // the rules, by rule id, onto each rule's own row (`may_say`). A rule no longer there takes
    // nothing; the setting goes.
    name: 'rule-may-say-on-the-rule',
    sql: `
update guardrails g set may_say = array(select jsonb_array_elements_text(s.value -> g.id))
  from settings s
  where s.key = 'rule-may-say' and jsonb_typeof(s.value -> g.id) = 'array'
    and jsonb_array_length(s.value -> g.id) > 0;
delete from settings where key = 'rule-may-say';
`
  },
  {
    // Uuli's three old default stand-ins, saved on a rule when the user named none, are cleared:
    // a stand-in is now only words the user or their AI chose
    // (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Compared with
    // Uuli's own old strings exactly; the rule's phrase is not read.
    name: 'rule-stand-in-defaults',
    sql: `
update guardrails set stand_in = null where not builtin
  and stand_in in ('a personal matter', 'a family commitment', 'a personal appointment');
`
  },
  {
    // A rule of the user's own is a topic their AI leaves out of what it writes for someone
    // (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). A never-store rule of theirs becomes one, kept from anyone they write to; what it
    // dropped before stays dropped.
    name: 'rules-are-topics',
    sql: `
update guardrails set kind = 'never_say',
  groups = case when coalesce(array_length(groups, 1), 0) = 0
    and coalesce(array_length(people, 1), 0) = 0 then array['anyone I write to'] else groups end
  where not builtin and kind = 'never_store';
`
  },
  {
    // A reply still waiting keeps what a rule left out of it in `ready.left_out`, which the
    // screen reads for "This message only". Rows written before the column had it only in Uuli's
    // own check line, `Left out "<phrase>": ...`: each own never-say rule whose stored phrase that
    // line quotes exactly is recorded once, for the reply's reader, as the old screen did.
    name: 'ready-left-out',
    sql: `
update ready r set left_out = coalesce((
    select jsonb_agg(jsonb_build_object('rule', g.id, 'phrase', g.phrase, 'who', r.to_name, 'to', r.to_name))
    from guardrails g
    where not g.builtin and g.kind = 'never_say'
      and exists (
        select 1 from jsonb_array_elements_text(r.checks) c
        where c like 'Left out %' and position('"' || g.phrase || '"' in c) > 0)
  ), '[]'::jsonb)
  where r.status = 'ready' and r.to_name is not null and r.left_out = '[]'::jsonb;
`
  },
  {
    // Older imports had a row ID on the passage but no project. Bind it on the next import.
    name: 'open-brain-row-identities',
    sql: `
with recursive originals as (
  select distinct on (words) words, id
  from claims where origin = 'open-brain'
  order by words, (status = 'standing') desc, seq desc
), chain as (
  select p.id, coalesce(canonical.id, c.id) as claim_id
  from passages p left join originals c on c.words = p.text
  left join claims canonical on canonical.id = substring(p.id from 4) and canonical.origin = 'open-brain'
  where p.source = 'open-brain' and starts_with(p.id, 'ob:')
  -- UNION visits each passage and claim pair once, even in a cycle.
  union
  select chain.id, l.from_id from chain
  join claim_links l on l.to_id = chain.claim_id and l.kind = 'supersedes'
), mapped as (
  select distinct on (chain.id) chain.id, p.text, chain.claim_id as current_id
  from chain join passages p on p.id = chain.id
  left join claims c on c.id = chain.claim_id
  order by chain.id, (c.status = 'standing') desc nulls last, c.seq desc
)
insert into open_brain_rows (key, claim_id, base)
select 'legacy:' || substring(id from 4), current_id, encode(sha256(convert_to(text, 'UTF8')), 'hex')
from mapped on conflict do nothing;
delete from passages p using open_brain_rows r where p.source = 'open-brain' and starts_with(p.id, 'ob:')
  and r.key = 'legacy:' || substring(p.id from 4)
  and not exists (select 1 from claims c where c.id=r.claim_id and c.origin='open-brain' and c.status='standing');
with ranked as (
  select p.id, 'ob:' || r.claim_id as target,
    row_number() over (partition by r.claim_id order by (p.id = 'ob:' || r.claim_id) desc, p.id) as n
  from passages p join open_brain_rows r on r.key = 'legacy:' || substring(p.id from 4)
  where p.source = 'open-brain' and starts_with(p.id, 'ob:')
)
delete from passages p using ranked r where p.id = r.id and
  (r.n > 1 or (r.id <> r.target and exists (select 1 from passages where id = r.target)));
update passages p set id = 'ob:' || r.claim_id, item = 'ob:' || r.claim_id
from open_brain_rows r where p.source = 'open-brain' and starts_with(p.id, 'ob:') and r.key = 'legacy:' || substring(p.id from 4);
`
  },
  {
    name: 'remove-profile-photo',
    sql: "delete from settings where key = 'portrait';"
  },
  {
    // Older ACP requests kept only the connection's id. Name the agent while its connection is
    // still here, so disconnecting it later does not lose it. The rest stay unknown.
    name: 'egress-acp-agent',
    sql: `
update egress e set acp_agent = coalesce(s.value->>'preset', 'custom')
from settings s
where e.to_ai = 'acp' and e.acp_agent is null and s.key = 'acp-profile:' || e.profile;
`
  }
];

/** Runs each step this database has not run yet. The schema must already be applied. */
export async function applyOnce(db: Db): Promise<void> {
  for (const step of ONCE) {
    await db.transaction(async (tx) => {
      // Checked inside the transaction: both engines run one transaction at a time, so two opens
      // racing in one process cannot both run a step.
      const done = await tx.query<{ ran: boolean }>(
        `select coalesce((select value ? $1 from settings where key = 'once'), false) as ran`,
        [step.name]
      );
      if (done.rows[0].ran) return;
      // `raise notice` output is dropped unless caught; it goes to stderr so stdout stays clean.
      await tx.exec(step.sql, {
        onNotice: (notice) => console.warn(`uuli: ${step.name}: ${notice.message}`)
      });
      await tx.query(
        `insert into settings (key, value) values ('once', jsonb_build_array($1::text))
         on conflict (key) do update set value = settings.value || jsonb_build_array($1::text)`,
        [step.name]
      );
    });
  }
}
