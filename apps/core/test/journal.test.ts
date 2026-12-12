// One journal for what Uuli changes on the Mac: a draft is a journaled step, its Undo puts it in
// the Trash only through the `trash` it is given, and Organize's History stays what it was. No
// case reaches Finder: every Undo of a draft gets a stand-in that renames into a temp folder.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { after, mock, test } from 'node:test';
import { wordsFor } from '../src/lib/platform.ts';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('journal');

const { journalPath, readJournal, undoBatch, writeDraftFile, writeStep } =
  await import('#lib/server/organize/apply.ts');
const { HIDDEN_MARK } = await import('#lib/server/organize/plan.ts');
// Organize's client reads the computer's words from the page's store, which only Svelte's
// compiler can load; here it is a stand-in with the Mac's words, set before the client loads.
mock.module('#lib/platform.svelte.ts', { namedExports: { platform: { words: wordsFor('Mac') } } });
const { organize } = await import('#lib/organize/client.ts');
const { GET: journalRoute } = await import('../src/routes/api/organize/journal/+server.ts');
const { POST: undoRoute } = await import('../src/routes/api/organize/undo/+server.ts');

const TEXT = 'Halden deck is late, sorry';
let n = 0;
/** A fresh folder for one case: its drafts, its Trash and its journal. */
function place() {
  const dir = join(root, `case-${++n}`);
  mkdirSync(join(dir, 'Trash'), { recursive: true });
  return { dir: join(dir, 'drafts'), trashDir: join(dir, 'Trash'), journal: join(dir, 'j.jsonl') };
}

type Line = Record<string, unknown> & { type: string };
const lines = (journal: string): Line[] =>
  readFileSync(journal, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Line);

/**
 * A stand-in for Finder's Trash: renames each file into `trashDir` and answers its new path. It
 * notes, when called, whether the journal already had an `undo-intent` line naming each path.
 * `throw` stops after moving the files, `throw-first` before moving any.
 */
function stubTrash(
  trashDir: string,
  journal: string,
  opts: { answer?: 'null' | 'throw' | 'throw-first' } = {}
) {
  const calls: string[][] = [];
  const intentFirst: boolean[] = [];
  const move = async (paths: string[]) => {
    calls.push(paths);
    const named = lines(journal)
      .filter((l) => l.type === 'undo-intent')
      .flatMap((l) => l.restoring as string[]);
    intentFirst.push(paths.every((p) => named.includes(p)));
    if (opts.answer === 'null') return paths.map(() => null);
    if (opts.answer === 'throw-first') throw new Error('stopped before Finder moved it');
    const landed = paths.map((p) => {
      const to = join(trashDir, basename(p));
      renameSync(p, to);
      return to;
    });
    if (opts.answer === 'throw') throw new Error('stopped after Finder moved it');
    return landed;
  };
  return { move, calls, intentFirst };
}

/** A move batch exactly as Organize wrote it before drafts shared the journal. */
function oldMoveBatch(journal: string) {
  mkdirSync(dirname(journal), { recursive: true });
  const batch = {
    type: 'batch',
    id: 'bold1',
    at: '2026-11-01T10:00:00.000Z',
    title: 'Old installers',
    action: 'move',
    where: 'Documents/Installers'
  };
  const file = {
    type: 'file',
    batch: 'bold1',
    from: join(root, 'gone', 'a.dmg'),
    to: join(root, 'gone', 'Installers', 'a.dmg'),
    bytes: 100,
    private: false
  };
  appendFileSync(journal, `${JSON.stringify(batch)}\n${JSON.stringify(file)}\n`);
}

const OLD_MOVE = {
  id: 'bold1',
  at: '2026-11-01T10:00:00.000Z',
  title: 'Old installers',
  action: 'move',
  where: 'Documents/Installers',
  count: 1,
  bytes: 100,
  undone: false
};

test('a draft is one journaled step, its intent written before it, and the journal never holds its words', async () => {
  const { dir, journal } = place();
  const r = await writeStep({ title: 'Reply to Sam', dir, name: 'x.md', text: TEXT }, journal);
  const [batch, intent, file, complete, ...rest] = lines(journal);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    { ...batch, id: undefined, at: undefined },
    {
      type: 'batch',
      id: undefined,
      at: undefined,
      title: 'Reply to Sam',
      action: 'write',
      where: 'Uuli Drafts'
    }
  );
  assert.ok(!JSON.stringify(batch).includes(root), 'no path in the batch line');
  const sha = createHash('sha256').update(TEXT).digest('hex');
  assert.deepEqual(intent, {
    type: 'intent',
    batch: r.batchId,
    from: null,
    to: r.file,
    bytes: 26,
    private: false,
    sha256: sha
  });
  assert.deepEqual(file, {
    type: 'file',
    batch: r.batchId,
    from: null,
    to: r.file,
    bytes: 26,
    private: false,
    sha256: sha
  });
  assert.deepEqual(complete, { type: 'complete', batch: r.batchId });
  assert.equal(r.file, join(dir, 'x.md'));
  assert.equal(readFileSync(r.file, 'utf8'), TEXT);
  assert.doesNotMatch(readFileSync(journal, 'utf8'), /Halden/);
});

test('undoing a draft moves it to the Trash through Finder and never deletes it', async (t) => {
  await t.test(
    'Finder moves it: the Trash holds the same bytes and History says undone',
    async () => {
      const { dir, trashDir, journal } = place();
      const r = await writeStep({ title: 'Reply to Sam', dir, name: 'x.md', text: TEXT }, journal);
      const trash = stubTrash(trashDir, journal);
      const u = await undoBatch(r.batchId, journal, trash.move);
      assert.deepEqual(u, { ok: true, restored: 1, refused: [] });
      assert.deepEqual(trash.calls, [[r.file]]);
      assert.deepEqual(trash.intentFirst, [true], 'the undo-intent line came before the Trash');
      assert.equal(existsSync(r.file), false);
      assert.equal(readFileSync(join(trashDir, 'x.md'), 'utf8'), TEXT);
      assert.equal(readJournal(journal)[0].undone, true);
    }
  );

  await t.test('Finder refuses: the draft stays and is not undone', async () => {
    const { dir, trashDir, journal } = place();
    const r = await writeStep({ title: 'Reply to Sam', dir, name: 'x.md', text: TEXT }, journal);
    const trash = stubTrash(trashDir, journal, { answer: 'null' });
    const u = await undoBatch(r.batchId, journal, trash.move);
    assert.deepEqual(u, { ok: false, restored: 0, refused: [{ name: 'x.md', reason: 'failed' }] });
    assert.equal(readFileSync(r.file, 'utf8'), TEXT);
    assert.equal(readJournal(journal)[0].undone, false);
  });

  await t.test('a crash after Finder moved it still reads as undone', async () => {
    const { dir, trashDir, journal } = place();
    const r = await writeStep({ title: 'Reply to Sam', dir, name: 'x.md', text: TEXT }, journal);
    const trash = stubTrash(trashDir, journal, { answer: 'throw' });
    await assert.rejects(undoBatch(r.batchId, journal, trash.move), /stopped after Finder/);
    assert.ok(!lines(journal).some((l) => l.type === 'undo'), 'the crash left no undo line');
    assert.equal(readJournal(journal)[0].undone, true);
    const again = stubTrash(trashDir, journal);
    assert.deepEqual(await undoBatch(r.batchId, journal, again.move), {
      ok: true,
      restored: 0,
      refused: []
    });
    assert.deepEqual(again.calls, []);
  });
});

test('an edited draft stays when undone', async (t) => {
  for (const [how, edit] of [
    ['a line added', (f: string) => appendFileSync(f, 'one more line\n')],
    ['the same size', (f: string) => writeFileSync(f, TEXT.replace('late', 'LATE'))]
  ] as const)
    await t.test(how, async () => {
      const { dir, trashDir, journal } = place();
      const r = await writeStep({ title: 'Reply to Sam', dir, name: 'x.md', text: TEXT }, journal);
      edit(r.file);
      const trash = stubTrash(trashDir, journal);
      const u = await undoBatch(r.batchId, journal, trash.move);
      assert.deepEqual(u, {
        ok: false,
        restored: 0,
        refused: [{ name: 'x.md', reason: 'edited' }]
      });
      assert.deepEqual(trash.calls, []);
      assert.ok(existsSync(r.file));
      assert.equal(readJournal(journal)[0].undone, false);
    });
});

/**
 * A real draft, then its journal as a crash would leave it: only the lines of the types `keep`
 * names (each appears once in a draft's batch, so this is the journal up to the cut). `disk` is
 * what is at the draft's place afterwards.
 */
async function crashed(keep: string[], disk: 'as written' | 'gone' | 'edited' | 'other') {
  const p = place();
  const r = await writeStep(
    { title: 'Reply to Sam', dir: p.dir, name: 'x.md', text: TEXT },
    p.journal
  );
  const kept = lines(p.journal).filter((l) => keep.includes(l.type));
  writeFileSync(p.journal, kept.map((l) => JSON.stringify(l) + '\n').join(''));
  if (disk === 'gone') rmSync(r.file);
  if (disk === 'edited') appendFileSync(r.file, 'one more line\n');
  if (disk === 'other') writeFileSync(r.file, 'A note of their own');
  return { ...p, ...r, before: existsSync(r.file) ? readFileSync(r.file, 'utf8') : null };
}

const LISTED = {
  title: 'Reply to Sam',
  action: 'write',
  where: 'Uuli Drafts',
  count: 1,
  bytes: 26,
  undone: false
};
/** What the journal lists, less each batch's id and time. */
const listed = (journal: string) => readJournal(journal).map(({ id, at, ...b }) => b);

test('a draft a crash cut off is listed only while its file is the one Uuli wrote', async (t) => {
  const BEFORE_WRITE = ['batch', 'intent'];
  for (const [state, keep, disk] of [
    ['after the batch line only: nothing on disk, nothing listed', ['batch'], 'gone'],
    [
      'after the intent line, before the write: nothing on disk, nothing listed',
      BEFORE_WRITE,
      'gone'
    ],
    ['after the write, then the person edited it: not listed, not trashed', BEFORE_WRITE, 'edited'],
    ['another file with other bytes at its place: not claimed, not trashed', BEFORE_WRITE, 'other']
  ] as const)
    await t.test(state, async () => {
      const c = await crashed([...keep], disk);
      assert.deepEqual(readJournal(c.journal), []);
      const trash = stubTrash(c.trashDir, c.journal);
      assert.deepEqual(await undoBatch(c.batchId, c.journal, trash.move), {
        ok: true,
        restored: 0,
        refused: []
      });
      assert.deepEqual(trash.calls, []);
      assert.equal(existsSync(c.file) ? readFileSync(c.file, 'utf8') : null, c.before);
    });

  for (const [state, keep] of [
    ['after the write, before the file line: listed with Undo, and Undo trashes it', BEFORE_WRITE],
    ['after the file line, before complete: listed once with Undo', ['batch', 'intent', 'file']],
    ['a completed draft: listed once with Undo, as today', ['batch', 'intent', 'file', 'complete']]
  ] as const)
    await t.test(state, async () => {
      const c = await crashed([...keep], 'as written');
      assert.deepEqual(listed(c.journal), [LISTED]);
      const trash = stubTrash(c.trashDir, c.journal);
      assert.deepEqual(await undoBatch(c.batchId, c.journal, trash.move), {
        ok: true,
        restored: 1,
        refused: []
      });
      assert.deepEqual(trash.calls, [[c.file]]);
      assert.equal(readFileSync(join(c.trashDir, 'x.md'), 'utf8'), TEXT);
      assert.deepEqual(listed(c.journal), [{ ...LISTED, undone: true }]);
    });
});

test('a draft a crash cut off is judged by where its file is once Undo starts, as a completed one is', async (t) => {
  const recovered = () => crashed(['batch', 'intent'], 'as written');

  await t.test('Undo completes: listed as undone, not dropped', async () => {
    const c = await recovered();
    const trash = stubTrash(c.trashDir, c.journal);
    await undoBatch(c.batchId, c.journal, trash.move);
    assert.deepEqual(listed(c.journal), [{ ...LISTED, undone: true }]);
  });

  await t.test(
    'a crash after the undo-intent line, before Finder moved it: listed with Undo, the draft still there',
    async () => {
      const c = await recovered();
      const trash = stubTrash(c.trashDir, c.journal, { answer: 'throw-first' });
      await assert.rejects(undoBatch(c.batchId, c.journal, trash.move), /stopped before Finder/);
      assert.ok(lines(c.journal).some((l) => l.type === 'undo-intent'));
      assert.equal(readFileSync(c.file, 'utf8'), TEXT);
      assert.deepEqual(listed(c.journal), [LISTED]);
      const again = stubTrash(c.trashDir, c.journal);
      assert.deepEqual(await undoBatch(c.batchId, c.journal, again.move), {
        ok: true,
        restored: 1,
        refused: []
      });
    }
  );

  await t.test(
    'a crash after Finder moved it, before the undo line: listed as undone',
    async () => {
      const c = await recovered();
      const trash = stubTrash(c.trashDir, c.journal, { answer: 'throw' });
      await assert.rejects(undoBatch(c.batchId, c.journal, trash.move), /stopped after Finder/);
      assert.ok(!lines(c.journal).some((l) => l.type === 'undo'));
      assert.deepEqual(listed(c.journal), [{ ...LISTED, undone: true }]);
    }
  );

  await t.test(
    'Undo completes, then the person puts it back from the Trash: listed as undone, and Undo leaves it',
    async () => {
      const c = await recovered();
      const trash = stubTrash(c.trashDir, c.journal);
      await undoBatch(c.batchId, c.journal, trash.move);
      renameSync(join(c.trashDir, 'x.md'), c.file);
      assert.deepEqual(listed(c.journal), [{ ...LISTED, undone: true }]);
      const again = stubTrash(c.trashDir, c.journal);
      assert.deepEqual(await undoBatch(c.batchId, c.journal, again.move), {
        ok: true,
        restored: 0,
        refused: []
      });
      assert.deepEqual(again.calls, []);
      assert.equal(readFileSync(c.file, 'utf8'), TEXT);
    }
  );

  await t.test(
    'Undo completes, then a file with other bytes appears at its place: listed as undone, and Undo leaves it',
    async () => {
      const c = await recovered();
      const trash = stubTrash(c.trashDir, c.journal);
      await undoBatch(c.batchId, c.journal, trash.move);
      writeFileSync(c.file, 'A note of their own');
      assert.deepEqual(listed(c.journal), [{ ...LISTED, undone: true }]);
      const again = stubTrash(c.trashDir, c.journal);
      assert.deepEqual(await undoBatch(c.batchId, c.journal, again.move), {
        ok: true,
        restored: 0,
        refused: []
      });
      assert.deepEqual(again.calls, []);
      assert.equal(readFileSync(c.file, 'utf8'), 'A note of their own');
    }
  );
});

test('a draft never writes over a file: a taken name throws, that file keeps its bytes, and nothing is listed', async (t) => {
  for (const [how, theirs] of [
    ['other bytes', 'A note of their own'],
    // The same bytes the draft would have had: still not Uuli's, so never claimed.
    ['the same bytes', TEXT]
  ] as const)
    await t.test(how, () => {
      const { dir, journal } = place();
      mkdirSync(dir, { recursive: true });
      const to = join(dir, 'x.md');
      writeFileSync(to, theirs);
      assert.throws(() => writeDraftFile({ title: 'Reply to Sam', to, text: TEXT }, journal), {
        code: 'EEXIST'
      });
      assert.equal(readFileSync(to, 'utf8'), theirs);
      assert.deepEqual(readJournal(journal), []);
    });
});

test("Organize's history is what it was, old journals included, and drafts show only in What Uuli changed", async () => {
  const { dir, journal } = place();
  oldMoveBatch(journal);
  const r = await writeStep({ title: 'Reply to Sam‮', dir, name: 'x.md', text: TEXT }, journal);
  assert.deepEqual(readJournal(journal, 'organize'), [OLD_MOVE]);
  const all = readJournal(journal);
  assert.deepEqual(
    all.map((b) => b.id),
    [r.batchId, 'bold1']
  );
  assert.equal(all[0].title, `Reply to Sam${HIDDEN_MARK}`);
  assert.equal(all[0].action, 'write');
  assert.equal(all[0].where, 'Uuli Drafts');
});

test("Organize's two routes list every change, the undo path empties a draft into the Trash with a stub, and Organize's History asks for its own", async () => {
  const journal = journalPath();
  const { dir, trashDir } = place();
  oldMoveBatch(journal);
  const r = await writeStep({ title: 'Reply to Sam', dir, name: 'x.md', text: TEXT });
  const listed = async (query = '') => {
    const url = new URL(`http://127.0.0.1/api/organize/journal${query}`);
    const res = await journalRoute({ url } as Parameters<typeof journalRoute>[0]);
    return ((await res.json()) as { batches: { id: string; undone: boolean }[] }).batches;
  };
  assert.deepEqual(
    (await listed()).map((b) => b.id),
    [r.batchId, 'bold1']
  );
  assert.deepEqual(
    (await listed('?only=organize')).map((b) => b.id),
    ['bold1']
  );

  const trash = stubTrash(trashDir, journal);
  assert.deepEqual(await undoBatch(r.batchId, undefined, trash.move), {
    ok: true,
    restored: 1,
    refused: []
  });
  assert.deepEqual(trash.calls, [[r.file]]);
  assert.equal((await listed()).find((b) => b.id === r.batchId)?.undone, true);

  // Organize's History asks the route for its own batches only.
  const keepFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify({ batches: [] }));
  }) as typeof fetch;
  try {
    await organize.journal();
  } finally {
    globalThis.fetch = keepFetch;
  }
  assert.deepEqual(asked, ['/api/organize/journal?only=organize']);

  // The undo route is a pass-through; these cases need no Trash.
  const undo = async (batchId: string) => {
    const request = new Request('http://127.0.0.1/api/organize/undo', {
      method: 'POST',
      body: JSON.stringify({ batchId })
    });
    return (await undoRoute({ request } as Parameters<typeof undoRoute>[0])).json();
  };
  assert.deepEqual(await undo('nope'), {
    ok: false,
    message: 'That batch is not in the journal.',
    restored: 0,
    refused: []
  });
  assert.deepEqual(await undo(r.batchId), { ok: true, restored: 0, refused: [] });
});
