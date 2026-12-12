import { error, json } from '@sveltejs/kit';
import { memory, type NodeRow } from '@uuli/memory';
import { forgetOwnerNames } from '#lib/server/owner.ts';

/**
 * Development only: forget one subject from one's own memory. Deletes nodes whose label
 * matches, and cuts matching examples and sentences out of other nodes, the latest reveal,
 * the saved summary and the Mirror. The pattern comes from the request, never from code.
 */
export async function POST({ request }) {
  if (!import.meta.env.DEV) error(404);
  const { pattern } = (await request.json()) as { pattern?: string };
  if (!pattern || pattern.length < 3) error(400);
  const re = new RegExp(pattern, 'i');
  const mem = await memory();
  const nodes = (await mem.db.query<NodeRow>(`select id, label, text, tokens from nodes`)).rows;
  const drop = nodes.filter((n) => re.test(n.label)).map((n) => n.id);
  await mem.deleteNodes(drop);
  let cut = 0;
  for (const n of nodes) {
    if (drop.includes(n.id) || (!re.test(n.text) && !n.tokens.some((t) => re.test(t)))) continue;
    // Topic text is "keywords. N kinds. For example: a; b; c": drop the parts that match.
    const text = n.text
      .split(/(?<=[.;])\s+/)
      .filter((part) => !re.test(part))
      .join(' ');
    await mem.db.query(`update nodes set text = $2, tokens = $3 where id = $1`, [
      n.id,
      text,
      n.tokens.filter((t) => !re.test(t))
    ]);
    cut++;
  }
  const scrub = (s: string) =>
    s
      .split('\n')
      .filter((l) => !re.test(l))
      .join('\n');
  const summary = await mem.getSetting<string>('summary');
  if (summary) await mem.setSetting('summary', scrub(summary));
  const reveal = await mem.latestReveal();
  let revealCut = 0;
  if (reveal) {
    const before = reveal.observations.length;
    reveal.observations = reveal.observations.filter(
      (o) => !re.test(o.claim) && !o.evidence.some((e) => re.test(e.detail))
    );
    revealCut = before - reveal.observations.length;
    const keep = new Set(reveal.observations.map((o) => o.id));
    reveal.script = reveal.script.filter(
      (b) => !re.test(b.text) && (!b.observationId || keep.has(b.observationId))
    );
    reveal.chapters = reveal.chapters?.map((c) => ({
      ...c,
      observationIds: c.observationIds.filter((id) => keep.has(id))
    }));
    reveal.questions = reveal.questions.filter((q) => !re.test(q));
    await mem.db.query(
      `update reveals set payload = $1::jsonb where id = (select id from reveals order by created_at desc limit 1)`,
      [JSON.stringify(reveal)]
    );
    forgetOwnerNames();
  }
  const mirror = await mem.getSetting<{
    insights: { claim: string; because: string; evidence: { detail: string }[] }[];
  }>('mirror');
  let mirrorCut = 0;
  if (mirror) {
    const before = mirror.insights.length;
    mirror.insights = mirror.insights.filter(
      (i) => !re.test(i.claim) && !re.test(i.because) && !i.evidence.some((e) => re.test(e.detail))
    );
    mirrorCut = before - mirror.insights.length;
    await mem.setSetting('mirror', mirror);
  }
  return json({
    deleted: drop.length,
    trimmed: cut,
    revealObservationsRemoved: revealCut,
    mirrorRemoved: mirrorCut
  });
}
