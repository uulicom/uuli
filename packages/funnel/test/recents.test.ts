import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bambuNames,
  bookmarkPath,
  davinciRecents,
  editorRecents,
  foldersFromRecentList,
  officeNames,
  officeRecents,
  recentItems,
  slackRecents,
  systemRecents
} from '../src/scanners/recents.ts';
import { makeBookmark, notMac, sqlite, tempHome, writeBinaryPlist } from './helpers.ts';

let home: string;
let cleanup: () => void;
const support = () => join(home, 'Library', 'Application Support');

before(() => {
  ({ home, cleanup } = tempHome());
  // VS Code: the recent list in state.vscdb plus folders in storage.json.
  const code = join(support(), 'Code', 'User', 'globalStorage');
  mkdirSync(code, { recursive: true });
  const recent = JSON.stringify({
    entries: [
      { folderUri: 'file:///Users/ana/code/tidewick' },
      { fileUri: 'file:///Users/ana/notes/todo.md' },
      { workspace: { configPath: 'file:///Users/ana/code/kiln.code-workspace' } }
    ]
  }).replace(/'/g, "''");
  sqlite(
    join(code, 'state.vscdb'),
    `create table ItemTable (key text, value text); insert into ItemTable values ('history.recentlyOpenedPathsList', '${recent}');`
  );
  writeFileSync(
    join(code, 'storage.json'),
    JSON.stringify({
      profileAssociations: { workspaces: { 'file:///Users/ana/code/drift%20orb': '__default__' } },
      backupWorkspaces: { folders: [{ folderUri: 'file:///Users/ana/code/tidewick' }] },
      windowsState: { lastActiveWindow: { folder: 'file:///Users/ana/code/lanterns' } }
    })
  );

  // DaVinci Resolve: one folder per project.
  const resolve = join(
    support(),
    'Blackmagic Design',
    'DaVinci Resolve',
    'Resolve Disk Database',
    'Resolve Projects',
    'Users',
    'guest',
    'Projects'
  );
  mkdirSync(join(resolve, 'Harbour Film'), { recursive: true });

  // Slack, the direct-download copy and the App Store copy in its container.
  mkdirSync(join(support(), 'Slack', 'storage'), { recursive: true });
  writeFileSync(
    join(support(), 'Slack', 'storage', 'root-state.json'),
    JSON.stringify({ workspaces: { T1: { name: 'Kiln Collective', domain: 'kiln' } } })
  );
  const container = join(
    home,
    'Library',
    'Containers',
    'com.tinyspeck.slackmacgap',
    'Data',
    'Library',
    'Application Support',
    'Slack',
    'storage'
  );
  mkdirSync(container, { recursive: true });
  writeFileSync(
    join(container, 'root-state.json'),
    JSON.stringify({ workspaces: { T2: { name: 'Pottery Club' } } })
  );
});

after(() => cleanup());

test('editorRecents reads folder names from state.vscdb and storage.json', async () => {
  const [code] = await editorRecents(home);
  assert.equal(code.app, 'vscode');
  assert.equal(code.kind, 'recent-project');
  assert.deepEqual(code.names.sort(), ['drift orb', 'kiln', 'lanterns', 'tidewick']);
});

test('foldersFromRecentList skips files and bad JSON', () => {
  assert.deepEqual(foldersFromRecentList('{"entries":[{"fileUri":"file:///a/b.md"}]}'), []);
  assert.deepEqual(foldersFromRecentList('not json'), []);
});

test('bambuNames reads the JSON config and the older INI form, names only', () => {
  const json = `# header line\n{"app":{},"recent_projects":{"001":"/Users/ana/prints/Gear Box.3mf","002":"/Users/ana/prints/hook.3mf"}}`;
  assert.deepEqual(bambuNames(json), ['Gear Box', 'hook']);
  const ini = '[app]\nx = 1\n[recent_projects]\n001 = /Users/ana/Vase.3mf\n[other]\ny = 2\n';
  assert.deepEqual(bambuNames(ini), ['Vase']);
});

test('davinciRecents lists project folder names', async () => {
  const [r] = await davinciRecents(home);
  assert.deepEqual(r.names, ['Harbour Film']);
});

test('slackRecents reads the container copy only with Full Disk Access', async () => {
  assert.deepEqual((await slackRecents(home, false))[0].names, ['Kiln Collective']);
  assert.deepEqual((await slackRecents(home, true))[0].names.sort(), [
    'Kiln Collective',
    'Pottery Club'
  ]);
});

test(
  'officeRecents reads file names from securebookmarks keys',
  { skip: notMac('plutil') },
  async () => {
    // Office: securebookmarks keys are the recent files' URLs.
    const word = join(
      home,
      'Library',
      'Containers',
      'com.microsoft.Word',
      'Data',
      'Library',
      'Preferences'
    );
    mkdirSync(word, { recursive: true });
    writeBinaryPlist(
      join(word, 'com.microsoft.Word.securebookmarks.plist'),
      '<dict><key>file:///Users/ana/Documents/Garden%20Plan.docx</key><dict><key>kBookmarkDataKey</key><data>AA==</data></dict></dict>'
    );
    const [w] = await officeRecents(home);
    assert.equal(w.label, 'Microsoft Word');
    assert.deepEqual(w.names, ['Garden Plan.docx']);
    assert.deepEqual(officeNames(null), []);
  }
);

test('bookmarkPath reads a real macOS bookmark', { skip: notMac('osascript') }, () => {
  const file = join(home, 'Trip to Lisbon.pages');
  writeFileSync(file, 'x');
  assert.equal(bookmarkPath(makeBookmark(file)), file);
  assert.equal(bookmarkPath(Buffer.from('nope')), null);
});

test(
  'systemRecents reads names from a recent-documents list',
  { skip: notMac('osascript and plutil') },
  async () => {
    const file = join(home, 'Budget Ideas.numbers');
    writeFileSync(file, 'x');
    const dir = join(
      home,
      'Library',
      'Application Support',
      'com.apple.sharedfilelist',
      'com.apple.LSSharedFileList.ApplicationRecentDocuments'
    );
    mkdirSync(dir, { recursive: true });
    const b64 = makeBookmark(file).toString('base64');
    writeBinaryPlist(
      join(dir, 'com.apple.iwork.numbers.sfl3'),
      `<dict><key>$objects</key><array><string>$null</string><dict><key>Bookmark</key><data>${b64}</data></dict></array></dict>`
    );
    const lists = await systemRecents(
      home,
      (id) => (id === 'com.apple.iwork.numbers' ? 'Numbers' : id),
      () => {}
    );
    assert.deepEqual(lists, [
      {
        app: 'com.apple.iwork.numbers',
        label: 'Numbers',
        kind: 'recent-doc',
        names: ['Budget Ideas.numbers']
      }
    ]);
  }
);

test('recentItems gives one count item per app and one item per name with the app as a token', () => {
  const items = recentItems([
    { app: 'bambu', label: 'Bambu Studio', kind: 'recent-project', names: ['Gear Box'] }
  ]);
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, 'app-recents');
  assert.equal(items[0].facts?.count, 1);
  assert.equal(items[1].kind, 'recent-project');
  assert.equal(items[1].key, 'bambu:Gear Box');
  assert.ok(items[1].tokens?.includes('bambu'));
  assert.ok(items[1].tokens?.includes('gear'));
});
