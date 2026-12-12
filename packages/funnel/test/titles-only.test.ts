// "Titles and dates only" for a picked folder: its files are listed by name and date, and their
// text is never read. Invented files in a temp home; nothing on this Mac is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccessChoice, RawItem } from '@uuli/contract';
import { runScan } from '../src/scan.ts';
import { filesScanner } from '../src/scanners/files.ts';
import type { Scanner } from '../src/types.ts';
import { inTitlesOnly } from '../src/util/never-read.ts';
import { ctxFor, tempHome } from './helpers.ts';

test('a path is in a titles-only folder only when it sits inside one', () => {
  const folders = ['/Users/odile/Documents/Clients'];
  assert.equal(inTitlesOnly('/Users/odile/Documents/Clients/Vireo/brief.md', folders), true);
  assert.equal(inTitlesOnly('/Users/odile/Documents/Clients', folders), true);
  assert.equal(inTitlesOnly('/Users/odile/Documents/Clients-old/brief.md', folders), false);
  assert.equal(inTitlesOnly('/Users/odile/Documents/notes.md', folders), false);
  assert.equal(inTitlesOnly('/Users/odile/Documents/notes.md', undefined), false);
});

test('the files scanner lists a titles-only folder but reads none of its text', async () => {
  const { home, cleanup } = tempHome();
  try {
    const docs = join(home, 'Documents');
    const clients = join(docs, 'Clients');
    mkdirSync(clients, { recursive: true });
    writeFileSync(
      join(clients, 'Vireo terms.md'),
      'The Vireo launch price is held under contract.'
    );
    writeFileSync(join(docs, 'garden plan.md'), 'Plant the broad beans in the long bed in March.');
    const ctx = {
      ...ctxFor(home, [docs], new Date(Date.now() + 60_000), { documents: true }),
      titlesOnly: [clients]
    };
    const items: RawItem[] = await filesScanner.run(ctx);
    const read = items.filter((i) => i.kind === 'doc').map((i) => i.label);
    assert.deepEqual(read, ['garden plan.md'], 'only the open folder is read');
    assert.ok(
      items.every((i) => !(i.body ?? '').includes('Vireo')),
      'no word of the titles-only file comes back'
    );
    const listed = items.filter((i) => i.kind === 'file').map((i) => i.label);
    assert.ok(listed.includes('Vireo terms.md'), 'its name and date are still listed');
  } finally {
    cleanup();
  }
});

test('the scan hands the titles-only folders to its scanners, home folder expanded', async () => {
  const { home, cleanup } = tempHome();
  try {
    let seen: string[] | undefined;
    const recorder: Scanner = {
      kind: 'files',
      label: 'Recorder',
      reads: 'Nothing',
      async run(ctx) {
        seen = ctx.titlesOnly;
        return [];
      }
    };
    const choice: AccessChoice = {
      sources: { files: true },
      folders: ['~/Documents'],
      titlesOnly: ['~/Documents/Clients']
    };
    await runScan(choice, () => {}, { home, scanners: { files: recorder } });
    assert.deepEqual(seen, [join(home, 'Documents', 'Clients')]);
  } finally {
    cleanup();
  }
});
