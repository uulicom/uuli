// Every step that checks the log, the writing table or the writing state and then writes, held
// between the two while the study is turned off. Each one takes turns with it or checks again, so
// what the switch took stays gone. One row per step. A scan's write has no row: only a run scans,
// and a Forget waits for the run (`run-lock.test.ts`). Over a made-up home, a made-up notes
// folder, a fake embedder and a stand-in for the user's AI. Every name is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccessChoice, UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { byPlace } from './fake-embed.ts';

const dir = useThrowawayHome('turn-races', { scan: true, tmp: true });
const home = join(dir, 'home');

// While this file exists the stand-in AI fails, as an AI that cannot answer does.
const AI_FAILS = join(dir, 'ai-fails');
const GUIDE = { overall: 'Plain and short.', registers: [] };
const { standInAgent } = await import('./stand-in-agent.ts');
const { agent, sent } = standInAgent(
  dir,
  `fs.existsSync(${JSON.stringify(AI_FAILS)}) ? process.exit(1) : ${JSON.stringify(GUIDE)}`
);

const { Memory, memory, RESET_FLOORS } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { PROCESSORS } = await import('#lib/server/processors/index.ts');
const { runProcessors } = await import('#lib/server/processors/run.ts');
const { admit } = await import('#lib/server/core/door.ts');
const { raiseWatchFloors } = await import('#lib/server/sources/floors.ts');
const { refreshCorpus } = await import('#lib/server/writing/corpus.ts');
const { addCorrection, editGuide, notLikeMe, removeCorrection, writeGuide } =
  await import('#lib/server/writing/guide.ts');
const { saveChoice, saveState, writingChoice, writingState } =
  await import('#lib/server/writing/state.ts');
const { setStudy } = await import('#lib/server/writing/study.ts');
const { holdMethod, holdStateSave } = await import('./hold.ts');

// Each text gets its own direction, so no line is close by meaning to anything else.
useEmbedder(byPlace);

const NOTES = join(home, 'Notes');
const NOTES_TEXT = {
  'orchard.md': 'We planted the pear trees along the north wall this spring, five in a row.',
  'plums.md': 'Next year we will add a row of plums behind the pears, and a bench by the gate.',
  'apple.md': 'The old apple by the shed needs a hard prune in winter, or it drops small fruit.',
  'cider.md': 'We keep the windfalls for the neighbours, who make a cider better than it should be.'
};

/** Documents on over the notes folder, with the stand-in AI; Messages only when asked. */
const access = (messages = false): AccessChoice => ({
  aiReadsText: true,
  sources: {},
  folders: [NOTES],
  agent,
  deep: { documents: true, searches: false, aiPrompts: false, fullDisk: false, messages }
});

/** A line the user sent Robin, as the messages source logs it. */
function sentLine(row: number, text: string): UuliEvent {
  const at = new Date().toISOString();
  return {
    id: `messages:imessage:${row}`,
    at,
    seen: at,
    source: 'messages',
    kind: 'message',
    handles: ['robin@example.com'],
    body: { text, conversation: 'robin@example.com', app: 'iMessage', fromMe: true, group: false }
  };
}

/**
 * Holds the next write of the writing choice, at the database, so a save of the whole choice and
 * of some of its fields are held alike: the step between reading the choice and saving it.
 */
const db = (await memory()).db;
const holdChoiceSave = () =>
  holdMethod(
    db,
    'query',
    (sql, params) => sql.startsWith('insert into settings') && params?.[0] === 'writing-choice'
  );

/** What the stand-in AI was sent before the step, so a row can tell what the step sent. */
let sentBefore = 0;
/** The study forgotten, and nothing sent to the AI since the step began. */
async function nothingSent(): Promise<void> {
  await studyForgotten();
  assert.equal(sent().length - sentBefore, 0);
}

/** The study forgotten: no writing state and no pieces. */
async function studyForgotten(): Promise<void> {
  const mem = await memory();
  assert.deepEqual(
    {
      state: (await mem.getSetting('writing-state')) ?? null,
      pieces: (await mem.writingPieces()).map((p) => p.text)
    },
    { state: null, pieces: [] }
  );
}

type Row = {
  name: string;
  /** What the step needs first. */
  ready?: () => Promise<void>;
  /** Holds the step after its check, before its write. */
  hold: () => ReturnType<typeof holdMethod>;
  step: () => Promise<unknown>;
  /** What lands while the step is held. */
  meanwhile: () => Promise<unknown>;
  /** What must be true once both are done. */
  check: () => Promise<void>;
};

const ROWS: Row[] = [
  {
    name: "a refresh's last save of the writing state, against the study turned off",
    hold: () => holdStateSave((s) => s.working === null),
    step: () => refreshCorpus(),
    meanwhile: () => setStudy(false),
    check: studyForgotten
  },
  {
    name: "the writing processor's keep, in a read of Messages, against the study turned off",
    ready: async () => {
      await (await memory()).setSetting('access', access(true));
      await admit({ id: 'messages', runs: 'live' }, [
        sentLine(1, 'The ferry leaves at nine so bring the blue cooler and the kite')
      ]);
    },
    hold: () => holdMethod(Memory.prototype, 'upsertWriting', (rows) => rows.length > 0),
    step: () => runProcessors(PROCESSORS, { now: new Date() }),
    meanwhile: () => setStudy(false),
    check: studyForgotten
  },
  {
    name: "the guide's first save, against the study turned off",
    hold: () => holdStateSave((s) => s.working === 'guide'),
    step: () => writeGuide(),
    meanwhile: () => setStudy(false),
    check: studyForgotten
  },
  {
    name: 'the save of a new guide, against the study turned off',
    hold: () => holdStateSave((s) => s.guide !== undefined),
    step: () => writeGuide(),
    meanwhile: () => setStudy(false),
    check: studyForgotten
  },
  {
    name: 'the save of a guide the AI could not write, against the study turned off',
    ready: async () => writeFileSync(AI_FAILS, ''),
    hold: () => holdStateSave((s) => s.working === null),
    step: () => writeGuide(),
    meanwhile: () => setStudy(false),
    check: studyForgotten
  },
  {
    name: 'the save of a guide "Not like me" rewrote, against the study turned off',
    ready: async () =>
      saveState({ ...(await writingState()), guide: { at: '', ...GUIDE, sample: {} } }),
    hold: () => holdStateSave(() => true),
    step: () => notLikeMe({ what: 'Too formal for a note' }),
    meanwhile: () => setStudy(false),
    check: studyForgotten
  },
  {
    name: 'a guide started as the study is turned off',
    // Held on reading the choices, after the guide checked the switch and before its first save.
    hold: () => holdMethod(Memory.prototype, 'getSetting', (key) => key === 'access'),
    step: () => writeGuide(),
    meanwhile: () => setStudy(false),
    check: studyForgotten
  },
  {
    name: "the guide's call to the AI, against the study turned off",
    // Held on reading the rules for the sample, after the first save and before the call.
    hold: () => holdMethod(Memory.prototype, 'guardrails', () => true),
    step: () => writeGuide(),
    meanwhile: () => setStudy(false),
    check: nothingSent
  },
  {
    name: 'the guide sent for "Not like me", against the study turned off',
    ready: async () =>
      saveState({ ...(await writingState()), guide: { at: '', ...GUIDE, sample: {} } }),
    // Held on reading the rules the guide passes, after the switch was read and before the call.
    hold: () => holdMethod(Memory.prototype, 'guardrails', () => true),
    step: () => notLikeMe({ what: 'Too formal for a note' }),
    meanwhile: () => setStudy(false),
    check: nothingSent
  },
  {
    name: 'a correction saved, against the study turned off',
    hold: holdChoiceSave,
    step: () => addCorrection('note', 'Short lines, no greetings'),
    meanwhile: () => setStudy(false),
    check: async () => {
      const c = await writingChoice();
      assert.deepEqual(
        { study: c.study, said: c.corrections.map((x) => x.text) },
        { study: false, said: ['Short lines, no greetings'] }
      );
    }
  },
  {
    name: 'a correction removed, against the study turned off',
    ready: async () => void (await addCorrection('note', 'Short lines, no greetings')),
    hold: holdChoiceSave,
    step: async () => removeCorrection((await writingChoice()).corrections[0].id),
    meanwhile: () => setStudy(false),
    check: async () => {
      const c = await writingChoice();
      assert.deepEqual({ study: c.study, said: c.corrections }, { study: false, said: [] });
    }
  },
  {
    name: "the user's own words for the guide saved, against the study turned off",
    hold: holdChoiceSave,
    step: () => editGuide('overall', 'Warm and brief'),
    meanwhile: () => setStudy(false),
    check: async () => {
      const c = await writingChoice();
      assert.deepEqual(
        { study: c.study, edits: c.edits },
        { study: false, edits: { overall: 'Warm and brief' } }
      );
    }
  },
  {
    name: '"Not like me" noted, against the study turned off',
    hold: holdChoiceSave,
    step: () => notLikeMe({ what: 'Too stiff for a note' }),
    meanwhile: () => setStudy(false),
    check: async () => {
      const c = await writingChoice();
      assert.deepEqual(
        { study: c.study, said: c.feedback.map((x) => x.what) },
        { study: false, said: ['Too stiff for a note'] }
      );
    }
  },
  {
    name: "the watcher's floors moved to now, against the study turned off",
    ready: async () =>
      (await memory()).setSetting(RESET_FLOORS, {
        watch: { 'browser.visits': new Date(0).toISOString() },
        writing: { messages: 'messages:imessage:1' }
      }),
    hold: () => holdMethod(Memory.prototype, 'setSetting', (key) => key === RESET_FLOORS),
    step: () => raiseWatchFloors(new Date()),
    meanwhile: () => setStudy(false),
    check: async () => {
      const floors = await (await memory()).getSetting<Record<string, unknown>>(RESET_FLOORS);
      assert.equal(floors?.writing, undefined);
    }
  }
];

beforeEach(async () => {
  const mem = await memory();
  await mem.resetGathered();
  rmSync(AI_FAILS, { force: true });
  rmSync(NOTES, { recursive: true, force: true });
  mkdirSync(NOTES, { recursive: true });
  for (const [name, text] of Object.entries(NOTES_TEXT))
    writeFileSync(join(NOTES, name), `${text}\n`);
  await mem.setSetting('access', access());
  await saveChoice({ study: true, corrections: [], edits: {}, feedback: [] });
  // The notes are read and measured, so there is a corpus, a place and numbers to forget.
  await refreshCorpus();
  assert.notDeepEqual((await writingState()).profile?.registers ?? {}, {});
});

test('two corrections saved at once both stay', async () => {
  await Promise.all([
    addCorrection('note', 'Short lines, no greetings'),
    addCorrection('never', 'Never sign off with cheers')
  ]);
  assert.deepEqual((await writingChoice()).corrections.map((c) => c.text).sort(), [
    'Never sign off with cheers',
    'Short lines, no greetings'
  ]);
});

for (const row of ROWS)
  // A timeout, so a step and the turn waiting on each other fail the test instead of hanging it.
  test(`${row.name}: what the switch took stays gone`, { timeout: 20_000 }, async () => {
    await row.ready?.();
    sentBefore = sent().length;
    const hold = row.hold();
    try {
      const stepping = row.step();
      await hold.held;
      const landing = row.meanwhile();
      // What lands may finish while the step is held, or wait for it; either way, then let it go.
      await Promise.race([landing, delay(1_000)]);
      hold.release();
      await Promise.all([stepping, landing]);
    } finally {
      hold.restore();
    }
    await row.check();
  });
