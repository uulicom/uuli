// The latest reveal as it stands now, read through the truth layer (docs/decisions/2026-12-07_one-
// truth-layer.md): each line by the claim it was kept as, the headline and each chapter's subtitle
// from their renderings. A part shows only while every claim it rests on stands; the claim the user
// replaced it with shows in its place, marked "You corrected". Nothing is matched by words, but
// the user's rules: what they hold now is left out on this screen as on every exit (hard rule 3).
import { createHash } from 'node:crypto';
import type { ClaimId, Reveal, Withheld } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { joinWithheld, openMatcher, type Judged, type Verdict } from '../gate/match.ts';
import { sentencesOf } from '#lib/truth/sentences.ts';
import { changeThatAdded } from '../truth/bind.ts';
import { chapterKey, HEADLINE } from '../truth/formed.ts';
import { claimsById, heldUnder, rendering, type Replacement } from '../truth/now.ts';

/** One reveal line as it stands. */
export interface LineNow {
  claim: ClaimId;
  /** The line still stands. */
  stands: boolean;
  /** What the user told Uuli in its place, said back to them, or null when they gave no words. */
  words: string | null;
  /** The sentences of it the user kept, when they ticked only some. */
  kept: string | null;
  /** The change that replaced it, for Undo. */
  change: number | null;
}

/** One headline sentence as it shows: Uuli's, or what the user told Uuli in its place. */
export interface HeadlinePart {
  text: string;
  told: boolean;
  /** The claims it rests on, or the claim the user replaced it with, by id. */
  claims: ClaimId[];
}

export interface RevealNow {
  /** The reveal with its headline and chapter subtitles as they stand. */
  reveal: Reveal;
  /** Each line that no longer stands, by observation id: what See what I know shows over it. */
  lines: Record<string, LineNow>;
  headline: HeadlinePart[];
}

/** The worded replacements, each once: what the user told Uuli in a part's place. */
const told = (rs: readonly Replacement[]) => rs.filter((r) => r.mine && r.worded);

/** The reveal as it stands, read through the truth layer. An older reveal without claims as saved. */
export async function revealNow(reveal: Reveal): Promise<RevealNow> {
  const headline: HeadlinePart[] = [];
  const h = await rendering(HEADLINE);
  if (h) {
    const seen = new Set<string>();
    for (const p of h.parts) {
      if (p.stands) {
        headline.push({ text: p.text, told: false, claims: p.rests_on });
        continue;
      }
      for (const r of told(p.replacedBy))
        if (!seen.has(r.claim)) {
          seen.add(r.claim);
          headline.push({ text: r.text, told: true, claims: [r.claim] });
        }
    }
  } else
    for (const text of sentencesOf(reveal.headline))
      headline.push({ text, told: false, claims: [] });

  // Each line by its claim: the handle it was formed under follows it through a rebuild.
  const ids = (reveal.observations ?? []).flatMap((o) => (o.claimId ? [o.claimId as ClaimId] : []));
  const claims = await claimsById(ids);
  const handleOf = new Map(claims.map((c) => [c.id, c.handle ?? null]));
  const held = await heldUnder(claims.flatMap((c) => (c.handle ? [c.handle] : [])));
  const lines: Record<string, LineNow> = {};
  const forgotten = new Set<string>();
  for (const o of reveal.observations ?? []) {
    const handle = o.claimId ? handleOf.get(o.claimId as ClaimId) : null;
    const now = handle ? held.get(handle) : undefined;
    // Only a line the user replaced is shown as theirs; one that ended or was retired stands as said.
    if (!now || now.stands || now.claim.status !== 'superseded') continue;
    if (now.replacedBy.some((r) => r.forgotten)) {
      forgotten.add(o.id);
      continue;
    }
    const words = told(now.replacedBy);
    lines[o.id] = {
      claim: now.claim.id,
      stands: false,
      words: words.length ? words.map((r) => r.text).join(' ') : null,
      kept: now.kept.length ? now.kept.map((c) => c.text).join(' ') : null,
      change: now.replacedBy[0] ? await changeThatAdded(now.replacedBy[0].claim) : null
    };
  }
  // Each chapter's subtitle, or the opener its chapter beat speaks, as it stands.
  const subtitles = new Map<string, string | null>();
  for (const c of reveal.chapters ?? []) {
    const r = await rendering(chapterKey(c.id));
    if (!r) continue;
    const part = r.parts.find((p) => p.id === c.id) ?? r.parts[0];
    subtitles.set(c.id, part?.stands ? part.text : null);
  }
  const chapters = reveal.chapters?.map((chapter) => {
    const c = forgotten.size
      ? { ...chapter, observationIds: chapter.observationIds.filter((id) => !forgotten.has(id)) }
      : chapter;
    if (!subtitles.has(c.id) || c.subtitle === undefined) return c;
    const s = subtitles.get(c.id);
    return s ? { ...c, subtitle: s } : { ...c, subtitle: undefined };
  });
  const script = (reveal.script ?? [])
    .filter((b) => !b.observationId || !forgotten.has(b.observationId))
    .map((b) => {
      if (b.kind !== 'chapter' || !b.chapterId || !subtitles.has(b.chapterId)) return b;
      const c = reveal.chapters?.find((x) => x.id === b.chapterId);
      if (c?.subtitle !== undefined) return b;
      return { ...b, text: subtitles.get(b.chapterId) ?? c?.title ?? b.text };
    });

  return withRulesNow(
    {
      reveal: {
        ...reveal,
        headline: headline.map((p) => p.text).join(' '),
        ...(forgotten.size
          ? { observations: reveal.observations.filter((o) => !forgotten.has(o.id)) }
          : {}),
        ...(chapters ? { chapters } : {}),
        ...(reveal.script ? { script } : {})
      },
      lines,
      headline
    },
    judgeOnce
  );
}

/** The last verdicts, by the rules and the lines they judged: the reveal is read on many screens. */
let memo: { key: string; verdicts: Verdict[] } | null = null;

/** The matcher's verdicts, read again only when the rules or the lines changed. */
async function judgeOnce(inputs: Judged[]): Promise<Verdict[]> {
  const rules = JSON.stringify(await (await memory()).guardrails());
  const key = createHash('sha256')
    .update(rules)
    .update(JSON.stringify(inputs.map((j) => [j.text, !!j.mine])))
    .digest('hex');
  if (memo?.key === key) return memo.verdicts;
  const verdicts = await (await openMatcher()).judge(inputs);
  memo = { key, verdicts };
  return verdicts;
}

/**
 * The reveal with what the rules hold now left out, as every exit leaves it out (hard rule 3), so a
 * rule saved after the reveal was written reaches it at once, short version included: a held
 * observation goes with its beats and its place in a chapter, a held line of evidence, sentence of
 * the headline, subtitle, beat, question or offer goes alone. The user's own words are judged by
 * their own rules only. What went joins `withheld`, by category and count. A rule about figures
 * holds only the lines that give one.
 */
export async function withRulesNow(
  now: RevealNow,
  judge: (inputs: Judged[]) => Promise<Verdict[]>
): Promise<RevealNow> {
  const { reveal, headline } = now;
  const observations = reveal.observations ?? [];
  const inputs: Judged[] = [
    ...headline.map((p) => ({ text: p.text, ...(p.told ? { mine: true } : {}) })),
    ...observations.map((o) => ({ text: o.claim })),
    ...observations.flatMap((o) => o.evidence.map((e) => ({ text: e.detail }))),
    ...(reveal.chapters ?? []).map((c) => ({ text: c.subtitle ?? '' })),
    ...(reveal.script ?? []).map((b) => ({ text: b.text })),
    ...(reveal.questions ?? []).map((q) => ({ text: q })),
    ...(reveal.help ? [{ text: reveal.help.text }] : [])
  ];
  const verdicts = await judge(inputs.map((j) => (j.text.trim() ? j : { text: '' })));
  let at = 0;
  const next = () => verdicts[at++] ?? null;
  const held: Withheld[] = [];
  const count = (v: string | null): boolean => {
    if (v === null) return false;
    held.push({ category: v, count: 1 });
    return true;
  };
  const shownHeadline = headline.filter((p) => !count(next()));
  const gone = new Set(observations.filter((o) => count(next())).map((o) => o.id));
  const evidence = observations.map((o) => o.evidence.map(() => next()));
  const kept = observations.flatMap((o, i) =>
    gone.has(o.id) ? [] : [{ ...o, evidence: o.evidence.filter((_, j) => !count(evidence[i][j])) }]
  );
  const chapters = reveal.chapters?.map((c) => {
    const subtitleHeld = count(next()) && !!c.subtitle;
    const ids = c.observationIds.filter((id) => !gone.has(id));
    return { ...c, observationIds: ids, ...(subtitleHeld ? { subtitle: undefined } : {}) };
  });
  const script = reveal.script?.filter((b) => {
    const v = next();
    // A beat on an observation that went goes with it, counted once.
    if (b.observationId && gone.has(b.observationId)) return false;
    return !count(v);
  });
  const questions = reveal.questions?.filter(() => !count(next()));
  const help = reveal.help && count(next()) ? undefined : reveal.help;
  if (!held.length) return now;
  return {
    ...now,
    headline: shownHeadline,
    reveal: {
      ...reveal,
      headline: shownHeadline.map((p) => p.text).join(' '),
      observations: kept,
      ...(chapters ? { chapters } : {}),
      ...(script ? { script } : {}),
      questions: questions ?? [],
      help,
      withheld: joinWithheld(reveal.withheld ?? [], held)
    }
  };
}
