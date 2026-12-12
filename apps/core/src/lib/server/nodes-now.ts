// Memory's nodes as the truth layer holds them now (docs/decisions/2026-12-07_one-truth-layer.md):
// an observation or a topic shows the claim it was kept as. One the user replaced shows what they
// told Uuli in its place, marked `corrected`, with Uuli's old sentence gone; one they fixed only
// part of shows the part they kept. Found by the handle its writer formed it under (an
// observation's claim, kept on its node; a topic's own id), never by words.
import type { Claim, ClaimId } from '@uuli/contract';
import { sayDue } from './truth/say.ts';
import { handlesOfNodes, heldAt, heldUnder, items, type HeldNow } from './truth/now.ts';

/** A node as `nodesNow` gives it back. */
export type NodeNow<N> = N & {
  /** What the user told Uuli in place of what it showed. */
  corrected?: true;
  /** The claim it shows, by id, so a press binds to it. */
  claim?: ClaimId;
  /** On a corrected node, the user's claims whose words it shows: What you told Uuli lists them once. */
  toldBy?: ClaimId[];
  /** Original observation when a newer list deadline supplies the displayed label. */
  earlierSummary?: string;
};

/**
 * Nodes whose claim the user replaced show their words in its place, said back to them as Uuli
 * keeps them, and marked `corrected`. One correction can reach several claims: its words show
 * once, on an observation before a topic. A node the user fixed only part of shows the sentences
 * they kept, bound to that claim. A node replaced with no words, or whose words already show, is
 * left out. Every other node comes back as it is, with its claim's id.
 */
export async function nodesNow<
  N extends { id: string; type: string; label: string; text?: string | null; open?: boolean }
>(nodes: N[], at = new Date()): Promise<NodeNow<N>[]> {
  const shown = nodes.filter((n) => n.type === 'observation' || n.type === 'topic');
  if (!shown.length) return nodes;
  // An observation's handle follows its claim through a rebuild; a topic's is its own id.
  const handles = await handlesOfNodes(shown.map((n) => n.id));
  const held = await heldUnder([...handles.values()]);
  const now = new Map<string, HeldNow>();
  const openClaims = new Map<string, Claim>();
  for (const n of shown) {
    const handle = handles.get(n.id);
    const h = handle && held.get(handle);
    if (!h) continue;
    now.set(n.id, { ...h, kept: heldAt(h.kept, at) });
    if (n.open && n.type === 'observation' && h.stands) openClaims.set(n.id, h.claim);
  }
  // Only the Memory graph marks open observations. Resolve their linked tasks together.
  const ids = new Set(
    [...openClaims.values()].flatMap((c) => c.about).filter((ref) => ref.startsWith('item:'))
  );
  const linked = ids.size
    ? await items({ ids: [...ids].map((ref) => ref.slice(5)) }, { now: at })
    : [];
  const deadlines = new Map(linked.map((item) => [item.ref as string, item]));

  // Each correction's words show once: on an observation before a topic.
  const said = new Set<string>();
  const wordsOf = new Map<string, string>();
  const toldOf = new Map<string, ClaimId[]>();
  for (const n of [...shown].sort(
    (a, b) => Number(a.type === 'topic') - Number(b.type === 'topic')
  )) {
    const h = now.get(n.id);
    if (!h || h.stands || h.claim.status !== 'superseded' || h.kept.length) continue;
    const told = h.replacedBy.filter((r) => r.mine && r.worded);
    const fresh = told.filter((r) => !said.has(r.claim));
    for (const r of fresh) said.add(r.claim);
    if (fresh.length) {
      wordsOf.set(n.id, fresh.map((r) => r.text).join(' '));
      toldOf.set(
        n.id,
        fresh.map((r) => r.claim)
      );
    }
  }
  return nodes.flatMap((n): NodeNow<N>[] => {
    const h = now.get(n.id);
    if (!h) return [n];
    const open = openClaims.get(n.id);
    if (open) {
      const updated = open.about.flatMap((ref) => {
        const item = deadlines.get(ref);
        const due = item?.slots['item.due'];
        if (!item || item.status !== 'open' || !due?.by?.at || due.by.at <= open.saidAt) return [];
        const date = due.contested
          ? 'deadline unconfirmed'
          : item.due
            ? `due ${sayDue(item.due, at)}`
            : 'no due date';
        return [`${item.summary || item.title} — ${date}`];
      });
      if (updated.length)
        return [{ ...n, label: updated.join(' · '), earlierSummary: n.label, claim: open.id }];
    }
    if (h.stands || h.claim.status !== 'superseded') return [{ ...n, claim: h.claim.id }];
    // Part of it was ticked wrong: the sentences the user kept stand under the same handle and
    // show as Uuli's, bound to the kept claim (eval 14, Jodie: one ticked sentence lost them all).
    // Their own words, if any, show under What you told Uuli.
    const kept = h.kept.at(-1);
    if (kept)
      return [{ ...n, label: kept.text, ...('text' in n ? { text: null } : {}), claim: kept.id }];
    const words = wordsOf.get(n.id);
    return words
      ? [
          {
            ...n,
            label: words,
            ...('text' in n ? { text: null } : {}),
            corrected: true as const,
            claim: h.claim.id,
            toldBy: toldOf.get(n.id) ?? []
          }
        ]
      : [];
  });
}
