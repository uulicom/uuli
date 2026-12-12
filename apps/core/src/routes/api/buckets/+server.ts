import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { findCandidates } from '#lib/server/life/candidates.ts';
import { whereNow } from '#lib/server/life/place.ts';
import {
  BUCKET_KINDS,
  choose,
  editMember,
  lifeBuckets,
  makeBucket,
  memberEdits,
  moveMember,
  place,
  suggestion,
  unmakeBucket,
  type BucketKind
} from '#lib/server/life/store.ts';
import type { Member } from '#lib/server/life/candidates.ts';
import { namingNow, startSuggesting } from '#lib/server/life/suggest.ts';
import { afterRunState } from '#lib/server/after-run.ts';

/**
 * The parts of your life (2026-12-04, docs/decisions/2026-12-04_uuli-finds-the-parts-of-your-life.md):
 * the buckets with your choices laid over them, where you are now, and when and by whom they were
 * suggested. `?candidates=1` adds what Uuli found before any AI named it.
 */
export async function GET({ url }) {
  const s = await suggestion();
  return json({
    buckets: await lifeBuckets(),
    where: await whereNow(),
    at: s?.at ?? null,
    by: s?.by ?? null,
    // Named once the run's reveal has played: until then it is waiting to be named.
    naming: namingNow() || afterRunState() === 'waiting for the reveal',
    ...(url.searchParams.get('candidates') === '1' ? { found: await findCandidates() } : {})
  });
}

type Body = {
  id?: unknown;
  kind?: unknown;
  about?: unknown;
  member?: unknown;
  source?: unknown;
  into?: unknown;
  under?: unknown;
  action?: unknown;
  name?: unknown;
  calendar?: unknown;
  account?: unknown;
  address?: unknown;
  money?: unknown;
};

const text = (v: unknown, what: string): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') error(400, `${what}: not text`);
  return v;
};

/**
 * { action: 'suggest' } asks again (your AI names them, or Uuli by its rules). For one bucket,
 * { id, action }: 'keep', 'drop' (not a bucket), 'restore' (back to suggested), or 'set' with
 * any of name, calendar, account, address and money ('' clears one). Reorganising:
 * { action: 'merge', id, into } moves a whole bucket's sources into another; { action: 'move',
 * source, into } one source; { action: 'alone', source } makes a source its own bucket;
 * { action: 'unplace', source } undoes either; { action: 'nest', id, under } puts a bucket inside
 * another ('' back at the top). Their own: { action: 'create', name, kind?, about? }
 * makes a bucket (the answer carries its id); { action: 'add' | 'remove', id, member } puts a
 * person, chat, project, topic, thing or calendar in it by hand, or takes one out;
 * { action: 'delete', id } deletes a bucket they made; 'set' also takes kind and about;
 * { action: 'transfer', id, into, member } moves one thing from bucket id into another (drag and
 * drop; undo is the same move back).
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as Body;
  if (body.action === 'suggest') {
    const access = await (await memory()).getSetting<AccessChoice>('access');
    const s = await startSuggesting(access?.agent);
    return json({ ok: true, by: s.by, buckets: await lifeBuckets() });
  }
  const all = await lifeBuckets();
  const bucket = (v: unknown, what: string) => {
    if (typeof v !== 'string' || !v) error(400, `${what}: missing`);
    const b = all.find((x) => x.id === v);
    if (!b) error(404, `${what}: no such bucket`);
    return b;
  };
  const source = (v: unknown) => {
    if (typeof v !== 'string' || !all.some((b) => b.sources.some((x) => x.id === v)))
      error(404, 'source: no such source');
    return v;
  };
  // A source a bucket is known by: its own id while that source is still in it.
  const anchor = (b: (typeof all)[number]) =>
    b.custom || !b.sources.length
      ? b.id
      : b.sources.some((x) => x.id === b.id)
        ? b.id
        : b.sources[0].id;
  const kindOf = (v: unknown): BucketKind | undefined => {
    if (v === undefined || v === '') return undefined;
    if (typeof v !== 'string' || !(BUCKET_KINDS as readonly string[]).includes(v))
      error(400, `kind: one of ${BUCKET_KINDS.join(', ')}`);
    return v as BucketKind;
  };
  const MEMBER_KINDS = [
    'person',
    'chat',
    'project',
    'repo',
    'topic',
    'thing',
    'calendar',
    'workspace',
    'profile',
    'place'
  ];
  const memberOf = (v: unknown): Member => {
    const m = v as Partial<Member> | null;
    if (!m || typeof m !== 'object' || typeof m.label !== 'string' || !m.label.trim())
      error(400, 'member: a kind and a label');
    if (typeof m.kind !== 'string' || !MEMBER_KINDS.includes(m.kind))
      error(400, `member.kind: one of ${MEMBER_KINDS.join(', ')}`);
    return {
      kind: m.kind as Member['kind'],
      label: m.label,
      weight: 0,
      ...(typeof m.detail === 'string' && m.detail ? { detail: m.detail } : {}),
      ...(typeof m.id === 'string' && m.id ? { id: m.id } : {})
    };
  };
  // A bucket of their own, and what they put in a bucket by hand.
  if (body.action === 'create') {
    const name = text(body.name, 'name')?.trim();
    if (!name) error(400, 'name: missing');
    const made = await makeBucket(
      name,
      kindOf(body.kind) ?? 'other',
      text(body.about, 'about') ?? ''
    );
    return json({ ok: true, id: made.id, buckets: await lifeBuckets() });
  }
  // Drag and drop: one thing from one bucket into another, as one change.
  if (body.action === 'transfer') {
    const from = bucket(body.id, 'id');
    const into = bucket(body.into, 'into');
    if (from.id === into.id) error(400, 'into: the same bucket');
    await moveMember(from.id, into.id, memberOf(body.member));
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  if (body.action === 'add' || body.action === 'remove') {
    const b = bucket(body.id, 'id');
    await editMember(b.id, memberOf(body.member), body.action);
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  if (body.action === 'delete') {
    const b = bucket(body.id, 'id');
    if (!b.custom)
      error(400, 'id: only a bucket you made can be deleted; mark this one not a bucket');
    await unmakeBucket(b.id);
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  // Reorganising: by source, so a move holds through renames and new suggestions.
  if (body.action === 'merge') {
    const from = bucket(body.id, 'id');
    const into = bucket(body.into, 'into');
    if (from.id === into.id) error(400, 'into: the same bucket');
    for (const s of from.sources) await place(s.id, { with: anchor(into) });
    if (from.custom) {
      for (const m of (await memberEdits())[from.id]?.added ?? [])
        await editMember(into.id, m, 'add');
      await unmakeBucket(from.id);
    }
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  if (body.action === 'move') {
    const s = source(body.source);
    const into = bucket(body.into, 'into');
    await place(s, { with: anchor(into) });
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  if (body.action === 'alone') {
    await place(source(body.source), { alone: true });
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  if (body.action === 'unplace') {
    await place(source(body.source), null);
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  if (body.action === 'nest') {
    const b = bucket(body.id, 'id');
    const under = body.under === '' ? null : bucket(body.under, 'under');
    if (under?.id === b.id) error(400, 'under: the same bucket');
    await choose(b.id, { under: under ? anchor(under) : '' });
    return json({ ok: true, buckets: await lifeBuckets() });
  }
  if (typeof body.id !== 'string' || !body.id) error(400, 'id: missing');
  const known = all.some((b) => b.id === body.id);
  if (!known) error(404, 'No such bucket');
  if (body.action === 'keep') await choose(body.id, { status: 'kept' });
  else if (body.action === 'drop') await choose(body.id, { status: 'dropped' });
  else if (body.action === 'restore') await choose(body.id, { status: '' });
  else if (body.action === 'set') {
    const money = text(body.money, 'money');
    if (money && !/^[A-Za-z]{3}$/.test(money.trim())) error(400, 'money: a three-letter code');
    await choose(body.id, {
      name: text(body.name, 'name'),
      kind: kindOf(body.kind),
      about: text(body.about, 'about'),
      calendar: text(body.calendar, 'calendar'),
      account: text(body.account, 'account'),
      address: text(body.address, 'address'),
      money: money?.trim().toUpperCase()
    });
  } else
    error(400, 'action: keep, drop, restore, set, merge, move, alone, nest, unplace or suggest');
  return json({ ok: true, buckets: await lifeBuckets() });
}
