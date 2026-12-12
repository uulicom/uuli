import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { MemoryWriter, Processor, RawItem, UuliEvent } from '@uuli/contract';
import { itemId } from '@uuli/funnel';
import { useEmbedder } from '@uuli/models';
import { useThrowawayHome } from './home.ts';

// Memory is rebuilt from the log here, so each test writes the log and reads the nodes back as
// the app does.
useThrowawayHome('projections');

const mem = async () => (await import('@uuli/memory')).memory();
const items = () => import('../src/lib/server/processors/items.ts');
const things = () => import('../src/lib/server/processors/things.ts');
const run = () => import('../src/lib/server/processors/run.ts');
const peopleModule = () => import('../src/lib/server/processors/people.ts');

const DIMS = 384;
/** A unit vector along one axis. */
function unit(axis: number): number[] {
  const v = new Array<number>(DIMS).fill(0);
  v[axis] = 1;
  return v;
}

// Every text lies along one axis.
before(() => useEmbedder(async (texts) => texts.map(() => unit(5))));
after(() => useEmbedder(null));

const SEEN = '2026-11-20T09:00:00.000Z';

/** Logs items as a scan would: one `item` event each, keyed by the item's id. */
async function logItems(list: RawItem[]): Promise<void> {
  await (
    await mem()
  ).appendEvents(
    list.map((item): UuliEvent => ({
      id: `${item.source}:${itemId(item)}@${SEEN}`,
      at: item.at ?? SEEN,
      seen: SEEN,
      source: item.source,
      kind: 'item',
      handles: [itemId(item), item.key],
      body: { itemId: itemId(item), item: { ...item } }
    }))
  );
}

beforeEach(async () => {
  const m = await mem();
  await m.resetGathered();
  for (const g of await m.guardrails()) await m.deleteGuardrail(g.id);
});

/** A message from someone else, as the messages source logs one. */
function message(n: number, sender: string): UuliEvent {
  return {
    id: `messages:imessage:${n}`,
    at: `2026-11-1${n}T10:00:00.000Z`,
    seen: SEEN,
    source: 'messages',
    kind: 'message',
    handles: ['+15550100', '+15550100'],
    body: { sender, fromMe: false, group: false, conversation: '+15550100', text: 'see you then' }
  };
}

test('a processor replays the log when its version changes', async () => {
  const m = await mem();
  await m.appendEvents([message(1, 'Marco Diaz'), message(2, 'Marco Diaz')]);
  const { runProcessors } = await run();
  const { people } = await peopleModule();
  await runProcessors([people], { now: new Date(SEEN) });
  const first = (await m.nodes({ type: 'entity', includeHidden: true })).filter(
    (n) => n.facts.by === 'uuli.people'
  );
  assert.equal(first.length, 1);
  assert.equal(first[0].facts.kind, 'person');

  const louder: Processor = {
    ...people,
    version: people.version + 1,
    async apply(e: UuliEvent, w: MemoryWriter) {
      const name = String(e.body.sender).toUpperCase();
      await w.thing({
        kind: 'person',
        name,
        aliases: [name],
        handles: e.handles,
        firstSeen: e.at,
        lastSeen: e.at
      });
    }
  };
  await runProcessors([louder], { now: new Date(SEEN) });
  const replayed = (await m.nodes({ type: 'entity', includeHidden: true })).filter(
    (n) => n.facts.by === 'uuli.people'
  );
  assert.deepEqual(
    replayed.map((n) => n.label),
    ['MARCO DIAZ']
  );
});

test('a thing whose evidence is gone leaves memory', async () => {
  const m = await mem();
  const repo: RawItem = {
    source: 'git',
    kind: 'repo',
    key: '~/code/tidewick',
    label: 'tidewick',
    text: 'A repo with 40 commits',
    weight: 40,
    tokens: ['tidewick']
  };
  const download: RawItem = {
    source: 'files',
    kind: 'file',
    key: '~/Downloads/tidewick-1.2.dmg',
    label: 'tidewick-1.2.dmg',
    text: 'A disk image in Downloads',
    weight: 1,
    tokens: ['tidewick']
  };
  await logItems([repo, download]);
  const { projectItems } = await items();
  const { visible } = await projectItems({ now: new Date(SEEN) });
  const { projectThings } = await things();
  await projectThings(
    visible.map((item) => ({ id: itemId(item), item })),
    '/tmp/x/someone'
  );
  assert.equal((await m.node('e:tidewick'))?.facts.kind, 'project');

  await projectThings([], '/tmp/x/someone');
  assert.equal(await m.node('e:tidewick'), null);
});

test("a thing's first seen is its items' earliest first activity", async () => {
  const m = await mem();
  const repo: RawItem = {
    source: 'git',
    kind: 'repo',
    key: '~/code/tidewick',
    label: 'tidewick',
    text: 'A repo first committed in 2023',
    weight: 40,
    at: '2026-11-18T10:00:00.000Z',
    firstAt: '2023-03-02T10:00:00.000Z',
    tokens: ['tidewick']
  };
  const download: RawItem = {
    source: 'files',
    kind: 'file',
    key: '~/Downloads/tidewick-1.2.dmg',
    label: 'tidewick-1.2.dmg',
    text: 'A disk image in Downloads',
    weight: 1,
    at: '2026-05-01T10:00:00.000Z',
    tokens: ['tidewick']
  };
  await logItems([repo, download]);
  const { projectItems } = await items();
  const { visible } = await projectItems({ now: new Date(SEEN) });
  const { projectThings } = await things();
  await projectThings(
    visible.map((item) => ({ id: itemId(item), item })),
    '/tmp/x/someone'
  );
  const facts = (await m.node('e:tidewick'))?.facts;
  assert.equal(facts?.firstSeen, '2023-03-02T10:00:00.000Z');
  assert.equal(facts?.lastSeen, '2026-11-18T10:00:00.000Z');
});

test('two meanings of a common word never merge into one thing', async () => {
  const m = await mem();
  // The Preview app and a repo named preview share only a word on the common-word list.
  const app: RawItem = {
    source: 'apps',
    kind: 'app',
    key: '/System/Applications/Preview.app',
    label: 'Preview',
    text: 'An app used 12 times',
    weight: 12
  };
  const repo: RawItem = {
    source: 'git',
    kind: 'repo',
    key: '~/code/preview',
    label: 'preview',
    text: 'A repo with 3 commits',
    weight: 3
  };
  await logItems([app, repo]);
  const { projectItems } = await items();
  const { visible } = await projectItems({ now: new Date(SEEN) });
  const { projectThings } = await things();
  await projectThings(
    visible.map((item) => ({ id: itemId(item), item })),
    '/tmp/x/someone'
  );
  assert.equal(await m.node('e:preview'), null);
});

test('a calendar event leaves the log once every processor that listens to it has passed it', async () => {
  const m = await mem();
  await m.appendEvents([
    {
      id: 'calendar.live:standup-1',
      at: '2026-11-21T09:30:00.000Z',
      seen: SEEN,
      source: 'calendar',
      kind: 'calendar-event',
      handles: [],
      body: { title: 'Team standup', calendar: 'Work' }
    }
  ]);
  const { runProcessors } = await run();
  let commitmentsOn = false;
  const reader = (id: string, on: () => boolean) => ({
    id,
    listens: ['calendar-event'],
    active: async () => on(),
    run: async () => {}
  });
  const list = [
    reader('test.moments', () => true),
    reader('test.commitments', () => commitmentsOn)
  ];
  const logged = async () => (await m.events({ kinds: ['calendar-event'] })).length;

  await runProcessors(list, { now: new Date(SEEN) });
  assert.equal(await logged(), 1, 'kept while one listener has not read it');

  commitmentsOn = true;
  await runProcessors(list, { now: new Date(SEEN) });
  assert.equal(await logged(), 0, 'gone once both have read it');
});

test('a text reader stops before a message whose text is gone, and reads it once a re-read puts the text back', async () => {
  const m = await mem();
  const { runProcessors, processorCursor } = await run();
  const said = message(1, 'Robin Vale');
  await m.appendEvents([said]);
  // A call with no text reader takes the text out of what it passed.
  await runProcessors([], { now: new Date(SEEN) });
  const [stripped] = await m.events({ kinds: ['message'] });
  assert.equal(stripped.body.text, undefined, 'the text is gone');

  const read: string[] = [];
  const reader = {
    id: 'test.writing',
    listens: ['message'],
    active: async () => true,
    run: async (events: { body: { text?: unknown } }[]) => {
      for (const e of events) if (typeof e.body.text === 'string') read.push(e.body.text);
    }
  };
  await runProcessors([reader], { now: new Date(SEEN) });
  assert.ok(((await processorCursor(reader.id)) ?? 0) < stripped.seq, 'its cursor stays before it');

  // The messages source reads it again: the logged body takes its text back.
  await m.appendEvents([said]);
  await runProcessors([reader], { now: new Date(SEEN) });
  assert.deepEqual(read, ['see you then']);
  assert.equal(await processorCursor(reader.id), await m.headSeq(), 'then it goes on');
});

test('a text reader reads a message a re-read could not give back while its text is still in the log', async () => {
  const m = await mem();
  const { runProcessors, processorCursor } = await run();
  const said = message(1, 'Robin Vale');
  await m.appendEvents([said]);
  const read: string[] = [];
  const reader = {
    id: 'test.writing',
    listens: ['message'],
    active: async () => true,
    run: async (events: { body: { text?: unknown } }[]) => {
      for (const e of events) if (typeof e.body.text === 'string') read.push(e.body.text);
    }
  };
  await runProcessors([reader], { now: new Date(SEEN), unreturned: new Set([said.id]) });
  assert.deepEqual(read, ['see you then']);
  assert.equal(await processorCursor(reader.id), await m.headSeq());
});
