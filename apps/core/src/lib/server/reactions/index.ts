// Uuli reacts: one emoji on a chat message the user sent, picked on this Mac by the reaction model
// (no AI call, nothing leaves). The model scores; the fixed rule in `pick` decides:
// - Serious (`serious` threshold, or weight on `SAD` at `sad`): only `safe_on_serious`, or nothing.
// - `STRICT` reactions need a serious score under `strict`.
// - One reaction at `react` confidence goes on. So does a `GROUP` of like reactions whose weight
//   together reaches `react`, only on a clearly light message (serious under `cheer`) and with its
//   strongest at `single`. Under that, nothing.
// - A correction gets nothing; a request or a question only a caring reaction (`SAD`): see
//   `allowed`. The moment model and a few plain words read which it is.
// Exclamation marks never make bad news light: a line with them is also read without them.
// Thresholds ship in the model's reactions.json; safety check: tools/reactions/safety.ts. A
// reaction the user takes back teaches a lesson. Decision: 2026-11-25_uuli-reacts-on-the-mac.md.
import { modelStore } from '../model-packs.ts';
import { createHash } from 'node:crypto';
import { memory } from '@uuli/memory';
import {
  embed,
  readMoment,
  reactionConfig,
  reactionScores,
  similarity,
  type MomentRead,
  type ReactionConfig,
  type ReactionScores
} from '@uuli/models';
import { MEANING } from '../../chats/reactions.ts';
import { learn, reactionLessons, type Learned } from '../lessons/index.ts';

export { MEANING };

/** The reactions that say sadness: the model's weight on them is a sign the news is bad. */
export const SAD = ['😔', '🫶'];
/** Reactions that say the same thing, so their weight counts together. */
export const GROUP: Record<string, string> = {
  '🎉': 'cheer',
  '🔥': 'cheer',
  '👏': 'cheer',
  '😮': 'cheer',
  '😔': 'sad',
  '🫶': 'sad',
  '💪': 'hope',
  '🤞': 'hope',
  '😂': 'laugh',
  '😬': 'laugh'
};
/** Reactions that read as playing along, so they need the message to be clearly not serious. */
export const STRICT = ['🤔', '🎂'];
/** How alike a message must be to one the user took a reaction off, for Uuli to stay quiet. */
export const LIKE = 0.85;

let configOverride: ReactionConfig | null | undefined;
/** For tests: the config to use instead of the model's reactions.json. `undefined` puts it back. */
export function useReactionConfig(cfg: ReactionConfig | null | undefined): void {
  configOverride = cfg;
}
const config = () => (configOverride !== undefined ? configOverride : reactionConfig());

/** Whether the scores read as serious news, so only the reactions safe on it may go on. */
export function held(r: ReactionScores, cfg: ReactionConfig): boolean {
  const t = cfg.thresholds;
  return r.serious >= t.serious || SAD.reduce((a, c) => a + (r.scores[c] ?? 0), 0) >= t.sad;
}

/**
 * What a message may get: any reaction, only a caring one (`SAD`), or none. A correction is the
 * user putting Uuli right, never news to cheer or laugh at; a request or a question is work.
 */
export type Allow = 'any' | 'care' | 'none';

/** The moment model's correction score at which a line is read as one, for reactions. */
export const CORRECTION_AT = 0.3;
/** Its format or constraint score at which a line is read as telling Uuli how to do something. */
export const STEER_AT = 0.5;

const CORRECTS =
  /\b(you('ve| have| got)?( \w+){0,2} wrong|(that'?s|that is|it'?s|it is|this is) (wrong|not right|not true|incorrect|not what)|not quite|not true|i never said|i didn'?t say|that'?s not)\b|^\s*no[,.!]\s/i;
const ASKS =
  /(^|[.!:;]\s+)(please|can you|could you|would you|will you|write|draft|make|find|help|give|send|tell me|show|list|remind|add|plan|check|look up|book|put|move|change|fix|set up|sort|summari[sz]e|explain)\b/i;

/** What a message may get from its words and, when the model is here, its moment scores. */
export function allowed(text: string, moment: MomentRead | null = null): Allow {
  const m = moment?.scores ?? {};
  if (CORRECTS.test(text) || (m.correction ?? 0) >= CORRECTION_AT) return 'none';
  if (text.includes('?') || ASKS.test(text)) return 'care';
  if ((m.format ?? 0) >= STEER_AT || (m.constraint ?? 0) >= STEER_AT) return 'care';
  return 'any';
}

/** The reaction for one message's scores, or null. Pure: the whole rule is here. */
export function pick(r: ReactionScores, cfg: ReactionConfig, allow: Allow = 'any'): string | null {
  if (allow === 'none') return null;
  const t = cfg.thresholds;
  const safe = new Set(cfg.safe_on_serious);
  const heavy = held(r, cfg);
  // Each group's weight together, and its strongest reaction.
  const mass = new Map<string, number>();
  const top = new Map<string, [string, number]>();
  for (const c of cfg.classes) {
    if (
      c === 'none' ||
      (heavy && !safe.has(c)) ||
      (r.serious >= t.strict && STRICT.includes(c)) ||
      (allow === 'care' && !SAD.includes(c))
    )
      continue;
    const s = r.scores[c] ?? 0;
    const g = GROUP[c] ?? c;
    mass.set(g, (mass.get(g) ?? 0) + s);
    if (!top.has(g) || s > top.get(g)![1]) top.set(g, [c, s]);
  }
  let best: string | null = null;
  let weight = 0;
  for (const [g, m] of mass) if (m > weight) [best, weight] = [g, m];
  if (!best) return null;
  const [emoji, alone] = top.get(best)!;
  if (alone >= t.react) return emoji;
  if (weight >= t.react && r.serious < t.cheer && alone >= t.single) return emoji;
  return null;
}

/**
 * The model's scores for a line, as the rule reads them. Exclamation marks say how strongly, never
 * which way: a line with them is read again without them, and when that reads serious and the loud
 * one did not, it is serious. The safety check reads lines through this too.
 */
export async function readLine(
  text: string,
  context: string[],
  cfg: ReactionConfig
): Promise<ReactionScores | null> {
  const scores = await reactionScores(text, context);
  if (!scores || !text.includes('!') || held(scores, cfg)) return scores;
  const calm = await reactionScores(text.replace(/!+/g, '.'), context);
  return calm && held(calm, cfg) ? calm : scores;
}

/** Whether Uuli reacts at all: Settings, "Uuli reacts to your messages". On unless turned off. */
export async function reactionsOn(): Promise<boolean> {
  return (await (await memory()).getSetting<{ on: boolean }>('reactions'))?.on ?? true;
}

export async function setReactions(on: boolean): Promise<void> {
  await (await memory()).setSetting('reactions', { on });
}

/**
 * The reaction for a message the user sent, or null: when reactions are off, the model is not on
 * this Mac, the rule says nothing, or the user took a reaction off a message like it. `context` is
 * the user's earlier lines in the same chat, oldest first: "she was the best" after "we lost Grandma
 * today" is grief, not a compliment.
 */
export async function reactTo(text: string, context: string[] = []): Promise<string | null> {
  if (!text.trim() || !(await reactionsOn())) return null;
  const store = modelStore();
  if (store && !store.status('reactions').ready) {
    void store.ensure('reactions').catch(() => {});
    return null;
  }
  const cfg = config();
  if (!cfg) return null;
  const scores = await readLine(text, context, cfg);
  if (!scores) return null;
  // Read alone: the moment model takes Uuli's words before a line, not the user's.
  const moment = await readMoment(text).catch(() => null);
  const emoji = pick(scores, cfg, allowed(text, moment));
  if (!emoji) return null;
  const taken = (await reactionLessons()).flatMap((l) => (l.effect.like ? [l.effect.like] : []));
  if (taken.length) {
    const [v, ...others] = await embed([text, ...taken]);
    if (others.some((o) => similarity(v, o) >= LIKE)) return null;
  }
  return emoji;
}

const short = (t: string) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > 40 ? `${s.slice(0, 39).trimEnd()}…` : s;
};

/**
 * The user took a reaction off one of their messages: a lesson, so a message like it gets no
 * reaction again. Null when the user took this lesson back less than 30 days ago.
 */
export async function tookBack(text: string, emoji: string): Promise<Learned | null> {
  const key = `reaction:${createHash('sha1').update(text.trim().toLowerCase()).digest('hex').slice(0, 12)}`;
  const l = await learn({
    kind: 'reaction',
    key,
    text: `No reaction on messages like "${short(text)}"`,
    why: `You took ${emoji} off "${short(text)}".`,
    effect: { kind: emoji, like: text.slice(0, 500) }
  });
  return l ? { id: l.id, text: l.text } : null;
}
