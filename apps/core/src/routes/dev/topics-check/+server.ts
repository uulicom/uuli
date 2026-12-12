import { error, json } from '@sveltejs/kit';
import { BUILTIN_GUARDRAILS, decide, itemId, runScan } from '@uuli/funnel';
import { bucketPrototypes } from '#lib/server/understand.ts';
import { loadFindTopics } from '#lib/server/topics-engine.ts';
import { isBodyItem, runTopicStage } from '#lib/server/topics-stage.ts';

/**
 * Development only: the real browser scan and the real topic stage, with the
 * built-in guardrails on, storing nothing and calling no AI. Answers counts
 * and sizes only, never a title, keyword or example.
 */
export async function GET() {
  if (!import.meta.env.DEV) error(404);
  const t0 = Date.now();
  const items = await runScan(
    {
      sources: { browser: true },
      folders: [],
      deep: { documents: false, searches: true, aiPrompts: false, fullDisk: false }
    },
    () => {}
  );
  const bodies = items.filter(isBodyItem);
  const findTopics = await loadFindTopics();
  if (!findTopics) return json({ error: 'no topic engine' });
  const withheld = new Map<string, number>();
  const t1 = Date.now();
  const stage = await runTopicStage(
    bodies,
    bodies.map((b) => itemId(b)),
    (item) => decide(item, BUILTIN_GUARDRAILS),
    findTopics,
    await bucketPrototypes(),
    withheld,
    new Date()
  );
  const buckets: Record<string, number> = {};
  for (const n of stage.nodes) buckets[String(n.bucket)] = (buckets[String(n.bucket)] ?? 0) + 1;
  return json({
    scanned: items.length,
    bodies: bodies.length,
    topics: stage.topics.length,
    sizes: stage.topics.map((t) => t.size),
    byBucket: buckets,
    withheldByCategory: Object.fromEntries(withheld),
    scanMs: t1 - t0,
    topicMs: Date.now() - t1
  });
}
