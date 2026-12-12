// Who a rule keeps its topic from, as memory keeps it: groups, and people by name beside them.
// Rules saved before 8 Dec 2026 had one mixed list, `audience`; `answersFromAudience` reads one
// into groups. Nothing is kept from the user's own AI any more (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
import { READER_GROUPS, type Guardrail, type ReaderGroup, type RuleAudience } from '@uuli/contract';

export interface StoredAnswers {
  groups: ReaderGroup[];
}

/** What an old rule with no audience of its own meant: anything for others. */
const OLD_DEFAULT: readonly RuleAudience[] = ['others'];

/** Groups once each, in `READER_GROUPS` order. */
export const groupsInOrder = (groups: Iterable<string>): ReaderGroup[] => {
  const have = new Set(groups);
  return READER_GROUPS.filter((g) => have.has(g));
};

/**
 * The groups an old `audience` list meant: `others` and `everyone` keep it from anything written
 * for someone else, and a group is itself. A list that named only the AI or the screens keeps it
 * from anyone the user writes to, the nearest to what it meant now that the AI is told every rule.
 */
export function answersFromAudience(
  _kind: Guardrail['kind'],
  audience: readonly string[] | null | undefined
): StoredAnswers {
  const a = audience?.length ? audience : OLD_DEFAULT;
  const groups = groupsInOrder(
    a.map((x) => (x === 'others' || x === 'everyone' ? 'anyone I write to' : x))
  );
  return { groups: groups.length ? groups : ['anyone I write to'] };
}

/** The same migration in SQL, for the once step: each user rule with no answers yet. */
export const MIGRATE_AUDIENCE_SQL = `
update guardrails set
  groups = case when kind = 'never_store' then array['anyone I write to']
    else array(
      select distinct case x when 'others' then 'anyone I write to' when 'everyone' then 'anyone I write to' else x end
      from unnest(coalesce(nullif(audience, '{}'::text[]), array['others', 'tools'])) as x
      where x in ('others', 'everyone', 'work', 'family', 'clients', 'friends')) end,
  ai = case when kind = 'never_store'
      or coalesce(nullif(audience, '{}'::text[]), array['others', 'tools']) && array['tools', 'everyone']
    then 'may not read' else 'may read' end,
  screens = case when kind = 'never_store' or coalesce(audience, '{}'::text[]) && array['everyone']
    then 'covered' else 'shown' end
where ai is null and not builtin;`;
