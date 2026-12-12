import { randomUUID } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { READER_GROUPS, type Guardrail, type ReaderGroup } from '@uuli/contract';
import { BUILTIN_GUARDRAILS, switchedOn } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { embedOne } from '@uuli/models';
import { maySayOnce, readersOnce, removeRule } from '#lib/server/gate/rules.ts';
import { effectOf } from '#lib/server/gate/rule-answers.ts';

/**
 * The built-in topics, each with the user's on/off switch, and the user's own rules, each with
 * what it does in the lines every screen says (`effectOf`). A rule is a topic and who it is kept
 * from; the user's AI applies it (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md).
 * The secrets check is always on and has no switch, so it is not among them.
 */
export async function GET() {
  const mem = await memory();
  const stored = await mem.guardrails();
  // A switch the user never touched reads as its default: off, but for secrets.
  const on = switchedOn(stored);
  const builtins = BUILTIN_GUARDRAILS.filter((b) => b.category !== SECRETS).map((b) => ({
    ...b,
    enabled: on(b)
  }));
  const rules = stored.filter((g) => !g.builtin).map((g) => ({ ...g, effect: effectOf(g) }));
  return json({ builtins, rules });
}

/** The secrets check: always on, never switched. */
const SECRETS = 'credentials';

/** The groups a request sent, known ones only; null when it sent none. */
function groupsSent(a: unknown): ReaderGroup[] | null {
  if (!Array.isArray(a)) return null;
  return READER_GROUPS.filter((g) => a.includes(g));
}

/** The words a request sent in a list, each a string; null when it sent no list. */
const listSent = (p: unknown): string[] | null =>
  Array.isArray(p) ? p.filter((x): x is string => typeof x === 'string') : null;

/** One answer, by either of the two names a request may send it under. */
const either = (body: Record<string, unknown>, a: string, b: string): unknown =>
  body[a] !== undefined ? body[a] : body[b];

/**
 * Add a rule, change one, or switch one on or off. A save sends the topic (`what`, or `phrase`),
 * who it is kept from (`keptFrom` or `people`, and `groups`), who may still know (`mayKnow` or
 * `except`), and may send the words for its place (`standIn`) and what may still be said
 * (`maySay`). An answer left out of a change stays as it is; a new rule naming no one and no group
 * is kept from anyone the user writes to. A built-in topic takes only its switch; the secrets
 * check has none. Saving a rule changes nothing stored (`removed` is always 0).
 */
export async function POST({ request }) {
  // Untrusted: each field is checked where it is read.
  const body = (await request.json()) as Record<string, unknown>;
  const mem = await memory();
  const builtin = BUILTIN_GUARDRAILS.find((b) => b.id === body.id);
  if (builtin?.category === SECRETS)
    return json(
      { error: 'Secrets are never kept or sent: that check has no switch.' },
      { status: 400 }
    );
  if (builtin) {
    await mem.saveGuardrail({ ...builtin, enabled: body.enabled !== false });
    return json({ ok: true, removed: 0 });
  }
  // An id that names a built-in is never saved as a rule of the user's own.
  if (typeof body.id === 'string' && body.id.startsWith('builtin:'))
    return json({ error: 'unknown' }, { status: 400 });
  // A switch sends only the id and what changed: the rule keeps its topic and its answers.
  const stored =
    typeof body.id === 'string'
      ? (await mem.guardrails()).find((g) => g.id === body.id && !g.builtin)
      : undefined;
  const said = either(body, 'what', 'phrase');
  const typed = (typeof said === 'string' ? said : (stored?.phrase ?? '')).trim();
  if (!typed) return json({ error: 'empty' }, { status: 400 });
  const phrase = typed.replace(/\s+/g, ' ').slice(0, 120);
  const groups = groupsSent(body.groups);
  const keptFrom = listSent(either(body, 'keptFrom', 'people'));
  const mayKnow = listSent(either(body, 'mayKnow', 'except'));
  const maySay = listSent(body.maySay);
  const standIn = typeof body.standIn === 'string' ? body.standIn.trim().slice(0, 80) : null;
  const fresh = !stored;
  const g: Guardrail = {
    id: stored?.id ?? `user:${randomUUID()}`,
    // Every rule of the user's own is a topic rule.
    kind: 'never_say',
    phrase,
    ...(stored?.category ? { category: stored.category } : {}),
    builtin: false,
    enabled: typeof body.enabled === 'boolean' ? body.enabled : (stored?.enabled ?? true),
    // Left out, an answer stays as stored (`saveGuardrail` keeps it).
    ...(groups ? { groups } : {}),
    ...(keptFrom ? { people: readersOnce(keptFrom) } : {}),
    ...(mayKnow ? { except: readersOnce(mayKnow) } : {}),
    ...(standIn !== null ? { standIn } : {}),
    ...(maySay ? { maySay: maySayOnce(maySay) } : {})
  };
  // A new rule naming no one and no group is kept from anyone the user writes to.
  if (fresh && !g.groups?.length && !g.people?.length) g.groups = ['anyone I write to'];
  const sameWords = stored?.phrase === phrase;
  await mem.saveGuardrail(g, sameWords ? null : await embedOne(phrase));
  const saved = (await mem.guardrails()).find((r) => r.id === g.id) ?? g;
  return json({ ok: true, removed: 0, guardrail: { ...saved, effect: effectOf(saved) } });
}

export async function DELETE({ url }) {
  return json({ ok: true, removed: await removeRule(url.searchParams.get('id') ?? '') });
}
