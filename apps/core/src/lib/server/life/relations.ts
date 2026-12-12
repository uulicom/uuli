// Whether who someone is to the user is unsettled: their People page and what they told Uuli
// disagree (`people.ts` `roles`), so no role is named. Nothing here reads a message: who someone is
// lives in the person's one relation slot (`truth/relation.ts`), written by the note tool's fields,
// the People page and the reveal's read of their words, and how they live with the user is the
// reveal's AI's to read from their lines
// (docs/decisions/2026-12-09_who-someone-is-lives-in-one-place.md).
import { breathe, memory } from '@uuli/memory';
import type { Role } from '../people.ts';

export interface RoleDoubt {
  /**
   * The People page and what the user told Uuli disagree about them, so no role is named
   * (`unsettledRoles` sets it from the relation slot).
   */
  unsure?: true;
}

/**
 * The people of the user's one-to-one message chats whose role is unsettled, by their name
 * lower-cased. A conversation with more than one other person is a group and gives none. Only the
 * names are read, never a message's text.
 */
export async function unsettledRoles(): Promise<Map<string, RoleDoubt>> {
  const r = await (
    await memory()
  ).db.query<{ conversation: string; who: string }>(
    `select distinct conversation, who from passages
     where kind = 'message' and conversation is not null and who is not null
       and not coalesce(from_me, false)`
  );
  const byConv = new Map<string, Set<string>>();
  for (const row of r.rows)
    byConv.set(row.conversation, (byConv.get(row.conversation) ?? new Set()).add(row.who));
  // Lazy: the People page's reader reaches much of the server.
  const { roles } = await import('../people.ts');
  const roleOf = await roles().catch(() => (): Role => ({}));
  const out = new Map<string, RoleDoubt>();
  for (const who of byConv.values()) {
    if (who.size !== 1) continue;
    await breathe();
    const [name] = who;
    if (roleOf(name).unsure) out.set(name.toLowerCase(), { unsure: true });
  }
  return out;
}

/** The cue as words for the reveal's summary: that the role is unsettled, so none is named. */
export function cueWords(cue: RoleDoubt | undefined): string {
  return cue?.unsure
    ? 'what they are to the user is unsettled: their People page and what they told Uuli disagree, so never name a role'
    : '';
}
