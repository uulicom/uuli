import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { desktopEntry, linuxAppsScanner, linuxSystemScanner } from '../src/scanners/linux.ts';
import { linuxScreenshotsScanner } from '../src/scanners/windows/screenshots.ts';
import { ctxFor, tempHome } from './helpers.ts';

test('only the desktop entry group supplies an installed app, never a launch command or action', () => {
  const entry =
    '[Desktop Entry]\nType=Application\nName=Orchard\\sStudio\nCategories=Development;IDE;\n';
  assert.deepEqual(desktopEntry(entry + 'Exec=other\n[Desktop Action New]\nName=New'), {
    name: 'Orchard Studio',
    category: 'development'
  });
  for (const flag of ['Hidden=true', 'NoDisplay=true', 'Type=Link', 'Name=']) {
    assert.equal(desktopEntry(entry + flag), null);
  }
});

test('an isolated Linux scan sees app names and recent work, with no inferred usage or messages', async (t) => {
  const { home, cleanup } = tempHome();
  t.after(cleanup);
  function put(file: string, text: string) {
    const path = join(home, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const app =
    '[Desktop Entry]\nName=Orchard\nType=Application\nExec=touch ' + join(home, 'executed');
  put('.local/share/applications/orchard.desktop', app);
  put('.local/share/applications/obsolete.desktop', app + '\nHidden=true');
  put('.local/share/flatpak/exports/share/applications/obsolete.desktop', app + '\nName=Masked');
  if (process.platform !== 'win32') {
    put('outside', app + '\nName=External');
    symlinkSync(join(home, 'outside'), join(home, '.local/share/applications/outside.desktop'));
  }
  put(
    '.config/Code/User/globalStorage/storage.json',
    JSON.stringify({
      profileAssociations: { workspaces: { 'file:///test/Apricots': 'fixture' } }
    })
  );
  put(
    '.config/Slack/storage/root-state.json',
    JSON.stringify({
      workspaces: { one: { name: 'Garden Group', body: 'private message' } }
    })
  );
  const items = await linuxAppsScanner.run(ctxFor(home, []));
  assert.deepEqual(
    items.filter((i) => i.kind === 'app').map((i) => i.label),
    ['Orchard']
  );
  const appItem = items.find((i) => i.kind === 'app');
  assert.equal(appItem?.facts?.uses, null);
  assert.equal(appItem?.facts?.unused, undefined);
  assert.equal(items.find((i) => i.kind === 'recent-project')?.label, 'Apricots');
  assert.equal(items.find((i) => i.kind === 'workspace')?.label, 'Garden Group');
  assert.doesNotMatch(JSON.stringify(items), /message|touch|file:|executed|Masked|External/);
  assert.equal(existsSync(join(home, 'executed')), false);
});

test('a Linux desktop count needs the selected folder and screenshot counts omit names', async (t) => {
  const { home, cleanup } = tempHome();
  t.after(cleanup);
  const desk = join(home, 'Desktop');
  const screenshots = join(home, 'Pictures', 'Screenshots');
  mkdirSync(desk);
  mkdirSync(screenshots, { recursive: true });
  writeFileSync(join(desk, 'private notes'), '');
  writeFileSync(join(desk, '.hidden'), '');
  writeFileSync(join(screenshots, 'private picture.png'), '');
  assert.deepEqual(await linuxSystemScanner.run(ctxFor(home, [])), []);
  const items = await linuxSystemScanner.run(ctxFor(home, [desk]));
  assert.equal(items[0]?.weight, 1);
  const shots = await linuxScreenshotsScanner.run(ctxFor(home, []));
  assert.equal(shots[0].weight, 1);
  assert.match(shots[0].text, /on this computer/);
  assert.doesNotMatch(JSON.stringify([...items, ...shots]), /private|hidden/);
});

test('packaged editor and Slack metadata are merged without opening messages', async (t) => {
  const { home, cleanup } = tempHome();
  t.after(cleanup);
  for (const base of ['.config', '.var/app/com.slack.Slack/config', 'snap/slack/common/.config']) {
    const folder = join(home, base, 'Slack/storage');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'root-state.json'),
      JSON.stringify({
        workspaces: {
          one: { name: base.startsWith('snap') ? 'Orchard' : 'Market', body: 'secret contents' }
        }
      })
    );
  }
  const storage = join(home, '.var/app/com.visualstudio.code/config/Code/User/globalStorage');
  mkdirSync(storage, { recursive: true });
  writeFileSync(
    join(storage, 'storage.json'),
    JSON.stringify({ profileAssociations: { workspaces: { 'file:///test/Apricots': 'sample' } } })
  );
  const items = await linuxAppsScanner.run(ctxFor(home, []));
  assert.deepEqual(
    items
      .filter((x) => x.kind === 'workspace')
      .map((x) => x.label)
      .sort(),
    ['Market', 'Orchard']
  );
  assert.equal(items.find((x) => x.kind === 'recent-project')?.label, 'Apricots');
  assert.doesNotMatch(JSON.stringify(items), /secret contents/);
});
