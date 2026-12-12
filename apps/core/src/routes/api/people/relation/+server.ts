import { error, json } from '@sveltejs/kit';
import { heldRelations } from '#lib/server/reveal/relations.ts';

/**
 * Who one person is to the user, as Uuli holds it, for Memory's card on them: the user's own word,
 * or what the reveal read from their words, with those words. Bound by the person's id.
 * docs/decisions/2026-12-08_who-someone-is-read-from-their-words.md
 */
export async function GET({ url }) {
  const id = url.searchParams.get('id') ?? '';
  if (!/^e:.+/.test(id)) error(400, 'id: a person');
  const held = (await heldRelations([id])).get(id);
  if (!held) return json({ relation: null });
  return json({
    relation: held.relation,
    mine: held.mine,
    subject: id,
    ...(held.said ? { said: held.said } : {})
  });
}
