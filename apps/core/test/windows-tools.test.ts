// A real turn and tool list with fictional data. Restore a profile with
// every Mac switch enabled to exercise the server independently of the UI.
import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AccessChoice } from '@uuli/contract';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';

const home = join(useThrowawayHome('windows-tools', { scan: true }), 'home');
const folder = join(home, 'School Garden');
mkdirSync(folder);
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'win32',
    machine: 'PC',
    available: (id: platform.FeatureId, os: platform.Os = 'win32') => platform.available(id, os)
  }
});
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { applySet, codeFor, setsOf, undoSet } = await import('../src/lib/server/live/changes.ts');
const { sourcesRule } = await import('../src/lib/server/answer-rules.ts');
const { here } = await import('../src/lib/server/words.ts');
const { memory } = await import('@uuli/memory');

const access = {
  agent: { cli: 'claude' as const },
  aiReadsText: true,
  liveReads: true,
  liveWrites: true,
  liveInstalls: true,
  liveCalendar: true,
  writeFolders: [{ path: folder, kind: 'everyday' as const }],
  sources: { browser: true, files: true, calendar: true },
  folders: [folder],
  deep: {
    messages: true,
    calendar: true,
    mail: true,
    documents: true,
    searches: true,
    aiPrompts: false,
    fullDisk: true
  }
} satisfies AccessChoice;

async function rpc(token: string, method: string, params?: Record<string, unknown>) {
  const r = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer ' + token,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    })
  );
  assert.equal(r.status, 200);
  return (await r.json()).result;
}

test('the available chat tools and instructions respect Windows even with a restored Mac profile', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', access);
  const turn = openTurn({
    agent: access.agent,
    access,
    chat: 'garden',
    firstLine: 1,
    now: new Date()
  })!;
  t.after(() => closeTurn(turn));
  const listed = (await rpc(turn.token, 'tools/list')).tools as {
    name: string;
    description: string;
  }[];
  const names = listed.map((x) => x.name);
  for (const name of [
    'read_file',
    'write_file',
    'make_document',
    'convert_image',
    'make_spreadsheet',
    'combine_pdf',
    'search_messages',
    'search_history'
  ])
    assert.ok(names.includes(name), name);
  for (const name of [
    'search_mail',
    'read_calendar',
    'add_event',
    'run_command',
    'offer_work_session',
    'install_tool',
    'request_mac_command',
    'commit'
  ])
    assert.ok(!names.includes(name), name);
  const rules = sourcesRule(access, here, false, turn.tools);
  assert.match(rules, /notification previews/);
  assert.doesNotMatch(rules, /Apple Mail|this Mac|Start session|liveInstalls/);
  assert.match(rules, /text recognition/);
  assert.match(listed.find((t) => t.name === 'make_document')!.description, /docx/);
  for (const tool of listed)
    assert.doesNotMatch(tool.description, /\bMac\b|Finder|macOS/, tool.name);
});

test(
  'Windows reads a selected Unicode document and keeps AppData and hidden metadata private',
  { skip: process.platform !== 'win32' },
  async (t) => {
    await (await memory()).setSetting('access', access);
    const turn = openTurn({ agent: access.agent, access, firstLine: 1, now: new Date() })!;
    t.after(() => closeTurn(turn));
    const path = join(folder, 'Café notes.md');
    writeFileSync(path, 'The garden gate opens in April.');
    const read = async (file: string) =>
      JSON.stringify(
        (await rpc(turn.token, 'tools/call', { name: 'read_file', arguments: { path: file } }))
          .content
      );
    assert.match(await read(path), /garden gate opens/);
    for (const root of [join(home, 'AppData'), join(folder, '.git')]) {
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'account.txt'), 'private garden details');
      assert.doesNotMatch(
        await read(join(root.toLowerCase(), 'account.txt')),
        /private garden details/
      );
    }
  }
);

test(
  'Windows previews an edit, PDF and Excel workbook, checks Apply once, and undoes all three',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const chat = 'garden-documents';
    const path = join(folder, 'Sowing schedule.md');
    const pdf = join(folder, 'Résumé.pdf');
    const book = join(folder, 'Seeds.xlsx');
    writeFileSync(path, 'Plant in April.\r\n');
    await (await memory()).setSetting('access', access);
    const turn = openTurn({ agent: access.agent, access, chat, firstLine: 1, now: new Date() })!;
    t.after(() => closeTurn(turn));
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await rpc(turn.token, 'tools/call', { name, arguments: args });
      return result.content.map((item: { text: string }) => item.text).join(' ');
    };
    const edit = await call('edit_file', { path, old_text: 'April', new_text: 'May' });
    const document = await call('make_document', {
      path: pdf,
      markdown: '# Seeds\n\nCarrots and peas.'
    });
    const sheet = await call('make_spreadsheet', {
      path: book,
      sheets: [
        {
          name: 'Seeds',
          rows: [
            ['Kind', 'Packets'],
            ['Carrots', 3]
          ]
        }
      ]
    });
    closeTurn(turn);
    const set = setsOf(chat).at(-1);
    assert.equal(set?.items.length, 3, [edit, document, sheet].join('\n'));
    assert.ok(set);
    assert.equal(applySet(set, 'wrong', access).ok, false);
    assert.equal(readFileSync(path, 'utf8'), 'Plant in April.\r\n');
    for (const p of [pdf, book]) assert.equal(existsSync(p), false);
    const code = codeFor(set);
    const result = applySet(set, code, access);
    assert.equal(result.applied, 3, JSON.stringify(result));
    assert.equal(applySet(set, code, access).ok, false);
    assert.match(readFileSync(path, 'utf8'), /Plant in May/);
    assert.equal(readFileSync(pdf).toString('ascii', 0, 5), '%PDF-');
    assert.equal(readFileSync(book).toString('ascii', 0, 2), 'PK');
    const back = await undoSet(set);
    assert.equal(back.undone, 3, back.left.join(' '));
    assert.equal(readFileSync(path, 'utf8'), 'Plant in April.\r\n');
    for (const p of [pdf, book]) assert.equal(existsSync(p), false);
  }
);

test('Windows Plan mode only offers an available Ask switch for a PDF', () => {
  for (const enabled of [true, false]) {
    const rules = sourcesRule(
      { ...access, liveReads: enabled, liveWrites: enabled },
      here,
      false,
      null,
      { inline: true, planMode: true }
    );
    assert.match(rules, /return switchToAsk in permissions/);
    assert.doesNotMatch(rules, /liveWrites|liveInstalls|start a repo session/);
    assert.match(
      rules,
      enabled ? /only switch blocking edits/ : /includes missing file permissions/
    );
  }
  const blocked = sourcesRule(access, here, false, null, {
    inline: true,
    planMode: true,
    canSwitch: false
  });
  assert.doesNotMatch(blocked, /switchToAsk|liveWrites|liveInstalls/);
});
