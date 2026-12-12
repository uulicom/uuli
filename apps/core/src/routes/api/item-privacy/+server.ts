import { error, json } from '@sveltejs/kit';
import { READER_GROUPS, type ReaderGroup, type RuleEffect } from '@uuli/contract';
import { effectOf, ruleArgsOf } from '#lib/server/gate/rule-answers.ts';
import { privateMarks } from '#lib/server/item-marks.ts';
import {
  forgetLine,
  forgetWeb,
  keepAsRule,
  letOut,
  markAgain,
  privacyOf,
  ruleAbout,
  ruleFromMark,
  type KeptFrom,
  type Target
} from '#lib/server/item-privacy.ts';

/** A target named by id: `claim`, `node` (Memory) or `moment` (a line of Your day). */
function targetOf(v: Record<string, unknown> | URLSearchParams): Target | null {
  const get = (k: string) => {
    const x = v instanceof URLSearchParams ? v.get(k) : v[k];
    return typeof x === 'string' && x.trim() ? x.trim() : null;
  };
  const claim = get('claim');
  if (claim) return { claim };
  const node = get('node');
  if (node) return { node };
  const moment = get('moment');
  return moment ? { moment } : null;
}

/**
 * What Keep private does, in the lines every rule says: a rule naming no one holds at its default
 * (`ruleArgsOf`), kept from anyone the user writes to.
 */
function keepEffect(): RuleEffect {
  const a = ruleArgsOf({ what: '' });
  return effectOf({ kind: 'never_say', groups: a.groups });
}

/** Names as sent, each trimmed and once; null when none were sent. */
function namesSent(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.flatMap((x) => (typeof x === 'string' && x.trim() ? [x.trim().slice(0, 60)] : []));
  return [...new Set(out)].slice(0, 12);
}

/** Who a rule from Keep private keeps the thing from, as the request chose; each left out at its default. */
function answersSent(body: Record<string, unknown>): KeptFrom {
  const keptFrom = namesSent(body.keptFrom);
  const mayKnow = namesSent(body.mayKnow);
  const groups = Array.isArray(body.groups)
    ? body.groups.filter((g): g is ReaderGroup => READER_GROUPS.includes(g as ReaderGroup))
    : null;
  return {
    ...(keptFrom ? { keptFrom } : {}),
    ...(groups ? { groups } : {}),
    ...(mayKnow ? { mayKnow } : {})
  };
}

/**
 * With `?claim=`, `?node=` or `?moment=`: what Keep private and Forget would act on there, the
 * rule already about it (`rule`, with its lines) and an old mark on it (`mark`, `siteMark` for a
 * page's site). With none: every old mark, for Settings.
 */
export async function GET({ url }) {
  const target = targetOf(url.searchParams);
  if (!target) return json({ marks: await privateMarks(), effect: keepEffect() });
  const p = await privacyOf(target);
  if (!p) return json({ target: null });
  const { found, mark, siteMark } = p;
  return json({
    target: {
      kind: found.kind,
      label: found.label,
      host: found.host ?? null,
      mine: found.mine === true,
      mark: mark?.id ?? null,
      siteMark: siteMark?.id ?? null,
      rule: await ruleAbout(found),
      siteRule: found.host && found.kind === 'page' ? await ruleAbout(found, true) : null
    },
    // What Keep private does, in the lines every rule says.
    effect: keepEffect()
  });
}

/**
 * - `{ action: 'private', claim | node | moment, site?, keptFrom?, groups?, mayKnow? }`: a topic
 *   rule about it (or, with `site`, its whole site), kept from the people and groups sent, by
 *   default anyone the user writes to. Answers `{ rule, effect, before? }`; Undo removes the rule
 *   (`/api/guardrails` DELETE), or with `before` saves it back as it was.
 * - `{ action: 'make-rule', id, keptFrom?, groups?, mayKnow? }`: a mark kept before rules were
 *   topics becomes a topic rule. Answers `{ rule, effect, mark }`; Undo is `mark-again`.
 * - `{ action: 'mark-again', rule, mark }`: the rule goes and the mark is kept again.
 * - `{ action: 'let-out', id }`: an old mark taken back.
 * - `{ action: 'forget', claim | node | moment, site? }`: a line Uuli worked out answers
 *   `{ change }` (Undo through `/api/truth` `undo`); a page or a site answers `{ forgot }`, counts
 *   only, with no Undo. Anything else answers 409.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== 'string') error(400, 'Send an action.');
  const site = body.site === true;
  if (body.action === 'make-rule') {
    if (typeof body.id !== 'string') error(400, 'id: a mark');
    const done = await ruleFromMark(body.id, answersSent(body));
    if (!done) error(404, 'No such mark.');
    return json({ ok: true, ...done });
  }
  if (body.action === 'mark-again') {
    const mark = body.mark as Parameters<typeof markAgain>[1] | undefined;
    if (typeof body.rule !== 'string' || !mark || typeof mark.id !== 'string')
      error(400, 'rule and mark');
    return json({ ok: await markAgain(body.rule, mark) });
  }
  if (body.action === 'let-out') {
    if (typeof body.id !== 'string') error(400, 'id: a mark');
    return json({ ok: await letOut(body.id) });
  }
  const target = targetOf(body);
  if (!target) error(400, 'claim, node or moment');
  if (body.action === 'private') {
    const made = await keepAsRule(target, { site, ...answersSent(body) });
    if (!made) error(404, 'Nothing stands there.');
    return json({ ok: true, ...made });
  }
  if (body.action === 'forget') {
    const p = await privacyOf(target);
    if (!p) error(404, 'Nothing stands there.');
    if (p.found.kind === 'line' && p.found.claim) {
      const done = await forgetLine(p.found.claim);
      if (!done) error(409, 'Only a line Uuli worked out is forgotten here.');
      return json({ ok: true, change: done.change });
    }
    if (p.found.kind === 'page' || p.found.kind === 'site') {
      const forgot = await forgetWeb(target, { site });
      if (!forgot) error(404, 'Nothing stands there.');
      return json({ ok: true, forgot });
    }
    error(409, 'Only a line, a page or a site is forgotten here.');
  }
  error(400, 'action: private, make-rule, mark-again, let-out or forget');
}
