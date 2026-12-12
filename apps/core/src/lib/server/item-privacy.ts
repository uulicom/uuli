// Privacy one thing at a time (docs/decisions/2026-12-07_held-never-missing.md): "Keep private"
// and "Forget" on any Memory line, thing, page or site.
//
// - Keep private: a topic rule about the thing, by its name, kept from anyone the user writes to
//   until they change who (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). The
//   user's AI still reads it and leaves it out of what it writes for those people. A mark kept
//   before rules were topics holds nothing now: Settings offers "Make it a rule" or "Let it out".
// - Forget: the thing goes from memory. A line Uuli worked out is replaced by the user's word with
//   no words in it (`FORGOTTEN_LINE`), so no screen, prompt or later run says it again; Undo is the
//   truth change. A page or a whole site loses its visits, its passages, its log events and its
//   Memory items, and a later read keeps it out (`openForgotten`, at the scan and the door): only
//   a hash of its address and title is kept for that, never the words.
import type { ClaimId, RawItem, UuliEvent } from '@uuli/contract';
import { memory } from '@uuli/memory';
import {
  FORGOTTEN_LINE,
  FORGOTTEN_ORIGIN,
  hashed,
  hostOf,
  onSite,
  openForgotten,
  pageAddress,
  phrase,
  save,
  stored,
  webOfEvent,
  webOfItem,
  type MarkKind,
  type PrivateMark,
  type WebThing
} from './item-marks.ts';
import { clearTraces } from './chat/debug.ts';
import type { Guardrail, RuleArgs, RuleEffect } from '@uuli/contract';
import { effectOf, makeRuleFrom, removeRuleBy, type RuleMade } from './gate/rule-answers.ts';
import { sameThing } from './gate/rules.ts';
import { inLogTurn } from './processors/run.ts';
import { apply } from './truth/apply.ts';
import { claimByHandle, claimById } from './truth/bind.ts';
import { handlesOfNodes } from './truth/now.ts';

// ---------------------------------------------------------------------------------------------
// What a press names, worked out on the Mac from ids: never from words a page sent.

/** What a press names: a claim, a Memory node, or a line of Your day. */
export type Target = { claim: string } | { node: string } | { moment: string };

/** What a target is, as the screens offer it. */
export interface Resolved {
  kind: MarkKind | 'file';
  ref: string;
  label: string;
  /** The claim a line stands on, for Forget, and the handle its writer keeps it under. */
  claim?: ClaimId;
  handle?: string;
  /** A line the user told Uuli: Remove takes it, not Forget. */
  mine?: boolean;
  /** A page's or a site's host. */
  host?: string;
  url?: string | null;
  /** A page's title. */
  title?: string;
}

interface NodeRow {
  id: string;
  type: string;
  kind: string | null;
  key: string | null;
  label: string;
  facts: Record<string, unknown>;
}

/** What a press names, or null when it names nothing that stands. */
export async function resolve(target: Target): Promise<Resolved | null> {
  const mem = await memory();
  if ('claim' in target) {
    // A row of What you told Uuli names its line by the handle its tellings share.
    const c = target.claim.startsWith('c:')
      ? await claimById(target.claim)
      : await claimByHandle(target.claim);
    if (!c || (c.status !== 'standing' && c.status !== 'contested')) return null;
    return {
      kind: 'line',
      ref: c.id,
      label: c.text,
      claim: c.id,
      ...(c.handle ? { handle: c.handle } : {}),
      mine: c.source === 'you'
    };
  }
  if ('moment' in target) {
    const r = await mem.db.query<{
      id: string;
      kind: string;
      title: string;
      detail: string | null;
    }>(`select id, kind, title, detail from moments where id = $1`, [target.moment]);
    const m = r.rows[0];
    const host = hostOf(m?.detail);
    if (!m || m.kind !== 'visit' || !host) return null;
    const title = m.title.trim();
    return {
      kind: 'page',
      ref: m.id,
      label: title && title !== host ? `${title} (${host})` : host,
      host,
      title
    };
  }
  const r = await mem.db.query<NodeRow>(
    `select id, type, kind, key, label, facts from nodes where id = $1`,
    [target.node]
  );
  const n = r.rows[0];
  if (!n) return null;
  if (n.type === 'observation' || n.type === 'topic') {
    const handle = (await handlesOfNodes([n.id])).get(n.id);
    const c = handle ? await claimByHandle(handle) : null;
    if (!c) return null;
    return {
      kind: 'line',
      ref: c.id,
      label: c.text,
      claim: c.id
    };
  }
  if (
    n.type === 'item' &&
    (n.kind === 'page' || n.kind === 'domain' || n.kind === 'download-site')
  ) {
    const web = webOfItem({
      kind: n.kind,
      key: n.key ?? '',
      label: n.label,
      facts: n.facts as RawItem['facts']
    });
    const host = hostOf(web?.host) ?? hostOf(web?.url);
    if (!host) return null;
    if (n.kind !== 'page') return { kind: 'site', ref: host, label: host, host };
    const url = typeof web?.url === 'string' ? web.url : null;
    return {
      kind: 'page',
      ref: n.id,
      label: n.label,
      host,
      url,
      title: n.label
    };
  }
  return { kind: n.type === 'item' ? 'file' : 'thing', ref: n.id, label: n.label };
}

// ---------------------------------------------------------------------------------------------
// Keep private.

/** Who a rule made from Keep private keeps the thing from; each left out takes its default. */
export type KeptFrom = Partial<Pick<RuleArgs, 'keptFrom' | 'groups' | 'mayKnow'>>;

/** The rule Keep private made: its id, its card's lines, and the rule as it was, for Undo. */
export interface KeptAsRule {
  rule: string;
  effect: RuleEffect;
  before?: RuleMade;
}

/** A rule's answers as a save sends them, each only when chosen. */
const answersOf = (a: KeptFrom) => ({
  ...(a.keptFrom ? { keptFrom: a.keptFrom } : {}),
  ...(a.groups ? { groups: a.groups } : {}),
  ...(a.mayKnow ? { mayKnow: a.mayKnow } : {})
});

/** What a thing is called as a rule's topic: its label, or with `site` on a page, its site. */
const topicOf = (r: Resolved, site: boolean): string => (site && r.host ? r.host : r.label);

/**
 * Keep private: a topic rule about the thing, by its name, kept from the people `answers` names
 * (by default, anyone the user writes to). The user's AI still reads it; it leaves it out of what
 * it writes for those people. A rule already about the same words takes these answers in its place.
 * Null when nothing stands there.
 */
export async function keepAsRule(
  target: Target,
  opts: { site?: boolean } & KeptFrom = {}
): Promise<KeptAsRule | null> {
  const found = await resolve(target);
  if (!found) return null;
  const made = await makeRuleFrom({
    what: topicOf(found, opts.site === true),
    ...answersOf(opts)
  });
  return { rule: made.id, effect: made.effect, ...(made.before ? { before: made.before } : {}) };
}

/** Lets a kept-private thing out again: "Let it out" on a mark kept before rules were topics. */
export async function letOut(id: string): Promise<boolean> {
  const now = await stored();
  const left = now.private.filter((m) => m.id !== id);
  if (left.length === now.private.length) return false;
  await save({ ...now, private: left });
  return true;
}

/**
 * "Make it a rule" on a mark kept before rules were topics: the mark goes, and a topic rule about
 * the same thing keeps it from the people `answers` names (by default, anyone the user writes
 * to). Gives the rule and the mark, for Undo, or null.
 */
export async function ruleFromMark(
  id: string,
  answers: KeptFrom = {}
): Promise<(KeptAsRule & { mark: PrivateMark }) | null> {
  const mark = (await stored()).private.find((m) => m.id === id);
  if (!mark) return null;
  const made = await makeRuleFrom({ what: mark.host ?? mark.label, ...answersOf(answers) });
  await letOut(id);
  return {
    rule: made.id,
    effect: made.effect,
    ...(made.before ? { before: made.before } : {}),
    mark
  };
}

/** Undo of `ruleFromMark`: the rule goes and the mark is kept again as it was. */
export async function markAgain(rule: string, mark: PrivateMark): Promise<boolean> {
  await removeRuleBy(rule);
  const now = await stored();
  if (!now.private.some((m) => m.id === mark.id))
    await save({ ...now, private: [...now.private, mark] });
  return true;
}

/** The rule of the user's own about exactly this thing's name, with its lines, if there is one. */
export async function ruleAbout(
  r: Resolved,
  site = false
): Promise<(Guardrail & { effect: RuleEffect }) | null> {
  const g = await sameThing(topicOf(r, site));
  return g ? { ...g, effect: effectOf(g) } : null;
}

/** Whether a target is kept private now, and the mark of its site when it is a page. */
export async function privacyOf(
  target: Target
): Promise<{ found: Resolved; mark: PrivateMark | null; siteMark: PrivateMark | null } | null> {
  const found = await resolve(target);
  if (!found) return null;
  const marks = (await stored()).private;
  const mark = marks.find((m) => m.ref === found.ref && m.kind !== 'site') ?? null;
  const siteMark = found.host
    ? (marks.find((m) => m.kind === 'site' && m.host && onSite(found.host, m.host)) ?? null)
    : null;
  return { found, mark: found.kind === 'site' ? siteMark : mark, siteMark };
}

// ---------------------------------------------------------------------------------------------
// Forget.

/**
 * Forgets a line Uuli worked out (a reveal finding, a Mirror insight, a topic): the user's word
 * replaces it with no words of theirs, so every screen and prompt leaves it out, the next run
 * keeps it out (a corrected finding stays corrected), and nothing says it was wrong. Answers the
 * truth change, for Undo (`/api/truth` `undo`). What the user told Uuli is removed with Remove
 * (`learned.ts` `removeTold`), not here.
 */
export async function forgetLine(claim: ClaimId): Promise<{ change: number | null } | null> {
  const c = await claimById(claim);
  if (!c || (c.status !== 'standing' && c.status !== 'contested')) return null;
  if (c.source === 'you' || c.slot) return null;
  const done = await apply('forget-line', [
    {
      op: 'supersede',
      target: c.id,
      claim: {
        subject: c.subject,
        about: c.about,
        text: FORGOTTEN_LINE,
        words: null,
        wordsBy: null,
        source: 'you',
        origin: FORGOTTEN_ORIGIN,
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
  // A mark on it has nothing left to hold.
  const now = await stored();
  const left = now.private.filter((m) => !(m.kind === 'line' && m.ref === c.id));
  if (left.length !== now.private.length) await save({ ...now, private: left });
  // A chat debug trace holds whole prompts, so the line may be in any of them: every trace goes,
  // as with Forget on a source.
  await clearTraces();
  return { change: done.change };
}

/** What forgetting a page or a site took, by place. */
export interface WebForgot {
  visits: number;
  passages: number;
  events: number;
  items: number;
}

/**
 * Forgets one page (`site` false) or a whole site: its visits on Your day, its passages, its log
 * events and its Memory items, in the log's turn so no reader writes it back. A hash of its
 * address and title (or of the site) is kept so a later read keeps it out; never its words. No
 * Undo: what went is gone, as Forget on a source is.
 */
export async function forgetWeb(
  target: Target,
  opts: { site?: boolean } = {}
): Promise<WebForgot | null> {
  const r = await resolve(target);
  if (!r || !r.host || (r.kind !== 'page' && r.kind !== 'site')) return null;
  const site = opts.site || r.kind === 'site';
  const host = r.host;
  const title = site ? '' : phrase(r.title ?? '');
  const url = site ? null : (r.url ?? null);
  const keys = site
    ? [hashed(`site:${host}`)]
    : [
        ...(title ? [hashed(`page:${host}|${title}`)] : []),
        ...(url && pageAddress(url) ? [hashed(`url:${pageAddress(url)}`)] : [])
      ];
  if (!keys.length) return null;
  // Every chat debug trace goes first, as with Forget on a source: any prompt may hold the page.
  await clearTraces();
  const now = await stored();
  // Marks on what is gone have nothing left to hold.
  const left = now.private.filter(
    (m) => !(site ? m.host && onSite(m.host, host) : m.ref === r.ref)
  );
  await save({ private: left, forgotten: [...new Set([...now.forgotten, ...keys])] });
  const gone = await openForgotten();
  const thing = (t: WebThing) => (site ? onSite(t.host ?? t.url, host) : gone(t));
  const mem = await memory();
  return inLogTurn(async () => {
    const like = `%${host}%`;
    const moments = (
      await mem.db.query<{ id: string; title: string; detail: string | null }>(
        `select id, title, detail from moments where kind = 'visit' and detail ilike $1`,
        [like]
      )
    ).rows
      .filter((m) => thing({ host: m.detail, title: m.title }))
      .map((m) => m.id);
    const logged = (
      await mem.db.query<{ id: string; kind: string; handles: string[]; body: UuliEvent['body'] }>(
        `select id, kind, handles, body from events
         where (kind = 'visit' and array_to_string(handles, ' ') ilike $1)
            or (body ? 'itemId' and body::text ilike $1)`,
        [like]
      )
    ).rows.filter((e) => {
      const web = webOfEvent(e);
      return !!web && thing(web);
    });
    const itemIds = logged.flatMap((e) =>
      typeof e.body.itemId === 'string' ? [e.body.itemId] : []
    );
    const nodes = (
      await mem.db.query<NodeRow>(
        `select id, type, kind, key, label, facts from nodes
         where type = 'item' and (id = any($1) or (kind in ('page', 'domain', 'download-site') and (key ilike $2 or facts::text ilike $2)))`,
        [itemIds, like]
      )
    ).rows
      .filter((n) => {
        if (itemIds.includes(n.id)) return true;
        const web = webOfItem({
          kind: n.kind ?? '',
          key: n.key ?? '',
          label: n.label,
          facts: n.facts as RawItem['facts']
        });
        return !!web && thing(web);
      })
      .map((n) => n.id);
    const passages = (
      await mem.db.query<{ id: string; url: string | null; title: string | null; item: string }>(
        `select id, url, title, item from passages where url ilike $1 or item = any($2)`,
        [like, [...itemIds, ...nodes]]
      )
    ).rows
      .filter(
        (p) =>
          itemIds.includes(p.item) ||
          nodes.includes(p.item) ||
          thing({ host: p.url, url: p.url, title: p.title })
      )
      .map((p) => p.id);
    const purged = await mem.purgeRows({
      events: logged.map((e) => e.id),
      moments,
      appHistory: []
    });
    if (passages.length) await mem.db.query(`delete from passages where id = any($1)`, [passages]);
    await mem.deleteNodes(nodes);
    return {
      visits: purged.moments,
      passages: passages.length,
      events: purged.events,
      items: nodes.length
    };
  });
}
