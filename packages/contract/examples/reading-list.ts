// Compiled by the type check so the core shapes fail it when they stop composing; it is not a
// published example, and nothing imports or runs it.

import type { Processor, Source } from '../src/index.ts';

const readingList = {
  id: 'acme.reading-list',
  reads: 'The titles of articles you saved to read later',
  gatedBy: {
    id: 'acme.reading-list',
    label: 'Reading list',
    reads: 'Saved titles',
    contents: true
  },
  runs: { everyMinutes: 60 },
  async *read(ctx) {
    yield {
      id: 'acme.reading-list:item-1',
      at: '2026-11-18T09:30:00Z',
      seen: ctx.now.toISOString(),
      source: 'acme.reading-list',
      kind: 'saved-article',
      handles: ['reading.example'],
      body: { title: 'A Field Guide to Quiet Mornings', url: 'https://reading.example/quiet' },
      allowedBy: 'acme.reading-list'
    };
  }
} satisfies Source;

const readingTopics = {
  id: 'acme.reading-topics',
  version: 1,
  listens: ['saved-article'],
  async apply(event, memory) {
    const title = event.body.title;
    if (typeof title !== 'string') return;
    await memory.thing({
      kind: 'topic',
      name: title,
      aliases: [],
      handles: event.handles,
      firstSeen: event.at,
      lastSeen: event.at
    });
  }
} satisfies Processor;
