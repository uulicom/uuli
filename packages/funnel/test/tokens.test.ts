import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  hostOf,
  registrableDomain,
  registrableName,
  splitExt,
  tokensFromName,
  tokensFromPath
} from '../src/tokens.ts';
import { parseDockLabels, parseHardware } from '../src/scanners/system.ts';
import { parseMdlsDate } from '../src/scanners/apps.ts';
import { fileType, folderDepth, siteFromWhereFroms } from '../src/scanners/files.ts';
import { extensionId } from '../src/scanners/tools.ts';
import { projectWords } from '../src/scanners/agents.ts';
import { parseHostCounts } from '../src/scanners/browser.ts';
import { parseNowPlaying } from '../src/scanners/music.ts';
import {
  codexMethod,
  emailFromStatus,
  parseVersion,
  profileLabel,
  profileLabelFor
} from '../src/agents-detect.ts';

test('tokensFromName splits on non-letters and drops short, stop and extension words', () => {
  assert.deepEqual(tokensFromName('Drifting_Orb_loop-fixed.wav'), ['drifting', 'loop']);
  assert.deepEqual(tokensFromName('Final copy of Quarterly-Report (2).pdf'), [
    'quarterly',
    'report'
  ]);
  assert.deepEqual(tokensFromName('IMG_2041.HEIC'), []);
  assert.deepEqual(tokensFromName('Orb.wav', 3), ['orb']);
});

test('splitExt only takes short alphanumeric extensions', () => {
  assert.deepEqual(splitExt('a.tar.gz'), { stem: 'a.tar', ext: 'gz' });
  assert.deepEqual(splitExt('.env'), { stem: '.env', ext: '' });
  assert.deepEqual(splitExt('notes'), { stem: 'notes', ext: '' });
  assert.deepEqual(splitExt('Meeting 3.5 notes'), { stem: 'Meeting 3.5 notes', ext: '' });
});

test('tokensFromPath keeps project folders and drops generic ones', () => {
  assert.deepEqual(tokensFromPath('tidewick/repositories/platform'), ['tidewick']);
  assert.deepEqual(tokensFromPath('marakokafor/repositories/MaraEmbedded'), [
    'marakokafor',
    'maraembedded'
  ]);
  assert.deepEqual(tokensFromPath('apps/src'), []);
});

test('registrable names and domains', () => {
  assert.equal(registrableName('admin.bakervy.com'), 'bakervy');
  assert.equal(registrableDomain('admin.bakervy.com'), 'bakervy.com');
  assert.equal(registrableDomain('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(registrableName('foo.github.io'), 'foo');
  assert.equal(registrableName('localhost'), 'localhost');
  assert.equal(registrableName('192.168.1.10'), '192.168.1.10');
  assert.equal(hostOf('https://www.Example.com:8443/a?b=c'), 'example.com');
  assert.equal(hostOf('file:///Users/x'), null);
  assert.equal(hostOf('not a url'), null);
});

test('siteFromWhereFroms prefers the page over the file URL and keeps domains only', () => {
  const raw = '(\n    "https://cdn1.suno.ai/abc.wav",\n    "https://suno.com/song/123?x=y"\n)';
  assert.equal(siteFromWhereFroms(raw), 'suno.com');
  assert.equal(siteFromWhereFroms('(\n    "https://files.example.org/a.zip"\n)'), 'example.org');
  assert.equal(siteFromWhereFroms('(\n    "Ana\'s iPhone"\n)'), null);
  assert.equal(siteFromWhereFroms(''), null);
});

test('file types and folder depths', () => {
  assert.equal(fileType('WAV'), 'audio');
  assert.equal(fileType('stl'), '3d');
  assert.equal(fileType('zzz'), 'other');
  assert.equal(folderDepth('/Users/a/Downloads'), 1);
  assert.equal(folderDepth('/Users/a/Desktop'), 1);
  assert.equal(folderDepth('/Users/a/Documents'), 2);
});

test('system parsers', () => {
  const dock = `(\n {\n "tile-data" = {\n "file-label" = Safari;\n };\n },\n {\n "tile-data" = {\n "file-label" = "Microsoft Edge";\n };\n }\n)`;
  assert.deepEqual(parseDockLabels(dock), ['Safari', 'Microsoft Edge']);
  const hw = parseHardware(
    '      Model Name: MacBook Pro\n      Chip: Apple M3 Max\n      Memory: 64 GB\n'
  );
  assert.deepEqual(hw, { 'Model Name': 'MacBook Pro', Chip: 'Apple M3 Max', Memory: '64 GB' });
});

test('mdls dates parse with their offset', () => {
  assert.equal(
    parseMdlsDate('2026-11-19 04:59:26 +0000')?.toISOString(),
    '2026-11-19T04:59:26.000Z'
  );
  assert.equal(parseMdlsDate(''), null);
  assert.equal(parseMdlsDate('(null)'), null);
});

test('editor extension ids drop versions', () => {
  assert.equal(extensionId('ms-python.python-2024.1.0-darwin-arm64'), 'ms-python.python');
  assert.equal(extensionId('svelte.svelte-vscode-109.5.2'), 'svelte.svelte-vscode');
  assert.equal(extensionId('.obsolete'), null);
  assert.equal(extensionId('extensions.json'), null);
});

test('Claude project folder names become project words', () => {
  assert.deepEqual(
    projectWords('-Users-ana-gitroot-tidewick-repositories-platform', '/Users/ana'),
    ['tidewick']
  );
  assert.deepEqual(projectWords('-Users-ana', '/Users/ana'), []);
  assert.deepEqual(projectWords('-Users-ana-Documents-blue-harbor', '/Users/ana'), [
    'blue',
    'harbor'
  ]);
});

test('browser host counts merge www, ports and repeats', () => {
  const m = parseHostCounts('www.github.com\t10\ngithub.com:443\t5\nlocalhost:5173\t3\n\nbad\tx\n');
  assert.deepEqual(
    [...m],
    [
      ['github.com', 15],
      ['localhost', 3]
    ]
  );
});

test('now playing and agent CLI parsers', () => {
  assert.deepEqual(parseNowPlaying('playing\tBonobo\tKerala\n'), {
    state: 'playing',
    artist: 'Bonobo',
    track: 'Kerala'
  });
  assert.equal(parseNowPlaying(''), null);
  assert.equal(parseVersion('2.1.328 (Claude Code)'), '2.1.328');
  assert.equal(parseVersion('codex-cli 0.167.0'), '0.167.0');
  assert.equal(emailFromStatus('{"loggedIn":true,"account":{"email":"a@b.co"}}'), 'a@b.co');
  assert.equal(emailFromStatus('not json'), null);
  assert.equal(codexMethod('Logged in using ChatGPT'), 'ChatGPT');
  assert.equal(codexMethod('Logged in using an API key - sk-abc***'), 'API key');
  assert.equal(codexMethod('Not logged in'), null);
  assert.equal(profileLabel('/Users/a/.claude-work', 'claude', false), 'work');
  assert.equal(profileLabel('/Users/a/.claude', 'claude', true), 'Default');
});

test("a login is named by its folder, and the CLI's own folder or a choice with none is Default", () => {
  const home = join('/Users', 'a');
  const at = (folder: string) => join(home, folder);
  assert.equal(profileLabelFor({ cli: 'claude', profileDir: at('.claude') }, home), 'Default');
  assert.equal(profileLabelFor({ cli: 'claude', profileDir: at('.claude-work') }, home), 'work');
  assert.equal(profileLabelFor({ cli: 'claude' }, home), 'Default');
  assert.equal(profileLabelFor({ cli: 'codex', profileDir: at('.codex') }, home), 'Default');
  assert.equal(profileLabelFor({ cli: 'codex', profileDir: at('.codex-side') }, home), 'side');
  assert.equal(profileLabelFor({ cli: 'codex' }, home), 'Default');
});
