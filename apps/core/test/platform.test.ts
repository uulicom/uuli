// What differs by computer, as the app says and reads it: the platform table and each screen's
// words on the Mac and a PC, the provider icon's browsers, the AI CLI's PATH, whose home a copy
// reads and Help's big files. Nothing here reads the real home folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { profileLabelFor } from '@uuli/funnel';
import { capabilities, FEATURE_IDS, os, type FeatureId, type Os } from '@uuli/platform';
import { GET } from '../src/routes/api/platform/+server.ts';
import { cannotSee } from '../src/lib/cannot-see.ts';
import { asMac, reasonOff, shortcutFor, wordsFor } from '../src/lib/platform.ts';
import { cannotSeeRule, OWN_WORDS_RULE, sourcesRule } from '../src/lib/server/answer-rules.ts';
import { cloudNote, skippedNote, uncheckedNote, why } from '../src/lib/organize/words.ts';
import { fellBackLine, keptLine, PHASE_LOOK } from '../src/lib/flow/run-words.ts';
import {
  messagesHeard,
  messagesRowText,
  readsHere,
  SWITCHES,
  switchText
} from '../src/lib/switches.ts';
import {
  answerLine,
  listReads,
  notReading,
  seesAll,
  waitingEmpty,
  type ListReads
} from '../src/lib/keepers/reading.ts';
import type { WatchView } from '../src/lib/shell/watch.svelte.ts';
import {
  answersWithGone,
  changedEmpty,
  changedLine,
  leftLine,
  ownSetupLine,
  ranACommand,
  studyLine
} from '../src/lib/settings/words.ts';
import { faviconFiles } from '../src/lib/server/agent-icon.ts';
import { agentEnv, callEnv } from '../src/lib/server/agent-env.ts';
import {
  NO_HOME,
  homeOnly,
  limitedToHome,
  windowsSample,
  worktreeDesktop,
  isLiveScratchCopy,
  isScratchCopy,
  readHome
} from '../src/lib/server/homes.ts';
import { listHelpFiles } from '#lib/server/help.ts';
import { fullDiskGranted } from '../src/lib/server/full-disk.ts';
import type { AccessChoice, DetectedAgent } from '@uuli/contract';
import { NO_AI, preselectAgent } from '../src/lib/flow/agent-pick.ts';

test('GET /api/platform answers what works on this computer, each feature with a label', async () => {
  const res = GET();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.os, os);
  assert.deepEqual(Object.keys(body.features), FEATURE_IDS);
  for (const id of FEATURE_IDS) {
    const f = body.features[id];
    assert.equal(typeof f.label, 'string', id);
    assert.equal(typeof f.available, 'boolean', id);
    if (!f.available) assert.match(f.reason, /^Not available on \w+ yet$/, id);
  }
  assert.deepEqual(body, {
    ...capabilities(),
    macDesktop: false,
    worktreeDesktop: false,
    projectCommands: false,
    linuxDesktop: false,
    voiceControl: false,
    interactiveSignIn: os === 'darwin'
  });
});

test('a normal Windows install never presents personal data as sample data', () => {
  const env = {
    UULI_WINDOWS_SAMPLE: '1',
    UULI_APP: '1',
    UULI_NO_WATCH: '1',
    UULI_HOME: 'data',
    UULI_SCAN_HOME: 'sample',
    UULI_SANDBOX: '1'
  };
  assert.ok(windowsSample(env, 'win32'));
  assert.ok(limitedToHome(env));
  for (const name of [
    'UULI_WINDOWS_SAMPLE',
    'UULI_NO_WATCH',
    'UULI_HOME',
    'UULI_SCAN_HOME',
    'UULI_SANDBOX'
  ])
    assert.equal(windowsSample({ ...env, [name]: undefined }, 'win32'), false, name);
  assert.equal(windowsSample(env, 'darwin'), false);
});

describe('what each screen says on each computer', () => {
  test("the Mac view in development is exactly the Mac's own table, from any system's", () => {
    assert.deepEqual(asMac(capabilities('win32')), capabilities('darwin'));
    assert.deepEqual(asMac(capabilities('linux')), capabilities('darwin'));
  });

  test('a feature that does not work here has its reason, and one that works has none', () => {
    const win = capabilities('win32');
    assert.equal(reasonOff(win, 'people'), 'Not available on Windows yet');
    assert.equal(reasonOff(win, 'git'), undefined);
    for (const id of FEATURE_IDS)
      assert.equal(
        reasonOff(capabilities('darwin'), id),
        id === 'system-voice' ? 'Not available on macOS yet' : undefined,
        id
      );
  });

  test('without the table every feature is offered, as before the table existed', () => {
    for (const id of FEATURE_IDS) assert.equal(reasonOff(null, id), undefined, id);
  });

  test('the Mac keeps its own words, and Windows says them its way', () => {
    assert.deepEqual(wordsFor('Mac'), {
      computer: 'Mac',
      system: 'macOS',
      fileManager: 'Finder',
      trash: 'Trash',
      settingsApp: 'System Settings',
      keychain: 'Keychain',
      cloud: 'iCloud',
      videos: 'Movies',
      chats: {
        name: 'Messages and chats',
        named: 'Messages and chats',
        read: 'Read Messages and chats',
        reads: 'Messages, WhatsApp, and alerts from Slack, Teams and Signal'
      }
    });
    assert.deepEqual(wordsFor('PC'), {
      computer: 'computer',
      system: 'Windows',
      fileManager: 'File Explorer',
      trash: 'Recycle Bin',
      settingsApp: 'Settings',
      keychain: 'Credential Manager',
      cloud: 'the cloud',
      videos: 'Videos',
      chats: {
        name: 'Chat app alerts',
        named: 'chat app alerts',
        read: 'Read chat app alerts',
        reads: 'Alerts from chat apps such as Slack, Teams and Discord'
      }
    });
    assert.equal(wordsFor(capabilities('win32').machine).computer, 'computer');
  });

  test('shortcuts are written and held with Command on the Mac and Ctrl elsewhere', () => {
    const press = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    const mac = shortcutFor('darwin');
    assert.equal(mac.label('K'), '⌘K');
    assert.equal(mac.aria('K'), 'Meta+K');
    assert.equal(mac.held({ ...press, metaKey: true }), true);
    assert.equal(mac.held({ ...press, ctrlKey: true }), false);
    for (const os of ['win32', 'linux'] as const) {
      const other = shortcutFor(os);
      assert.equal(other.label('N'), 'Ctrl+N');
      assert.equal(other.aria('N'), 'Control+N');
      assert.equal(other.held({ ...press, ctrlKey: true }), true);
      assert.equal(other.held({ ...press, metaKey: true }), false);
    }
    // Any other modifier held as well makes it another shortcut, as on the Mac before.
    for (const extra of ['altKey', 'shiftKey', 'ctrlKey'] as const)
      assert.equal(mac.held({ ...press, metaKey: true, [extra]: true }), false, extra);
    for (const extra of ['altKey', 'shiftKey', 'metaKey'] as const)
      assert.equal(
        shortcutFor('win32').held({ ...press, ctrlKey: true, [extra]: true }),
        false,
        extra
      );
  });

  test('the Mac still says iCloud, and a PC or Linux computer says the cloud', () => {
    const mac = wordsFor('Mac');
    assert.equal(why(mac).cloud, 'only in iCloud');
    assert.equal(cloudNote(2, mac), '2 files that live only in iCloud were left alone.');
    for (const machine of ['PC', 'computer'] as const) {
      assert.equal(why(wordsFor(machine)).cloud, 'only in the cloud');
      assert.equal(
        cloudNote(2, wordsFor(machine)),
        '2 files that live only in the cloud were left alone.'
      );
    }
  });

  test('files too new to move are said, also when nothing else is to tidy', () => {
    const mac = wordsFor('Mac');
    assert.equal(
      skippedNote({ recent: 1, cloud: 0, unchecked: 0 }, mac),
      '1 file newer than 30 days left alone. Uuli suggests moving a file only once it is a month old.'
    );
    assert.equal(
      skippedNote({ recent: 3, cloud: 2, unchecked: 0 }, mac),
      '3 files newer than 30 days left alone. Uuli suggests moving a file only once it is a month old. 2 files that live only in iCloud were left alone.'
    );
    assert.equal(skippedNote({ recent: 0, cloud: 0, unchecked: 0 }, mac), '');
  });

  test("the note for a failed cloud check says so in the computer's words", () => {
    assert.equal(
      uncheckedNote(3, wordsFor('PC')),
      '3 files were left alone because Uuli could not check which are kept only in the cloud.'
    );
    assert.equal(why(wordsFor('Mac')).unchecked, 'not checked for files kept only in iCloud');
  });

  test("What Uuli changed says what it lists and where Undo puts a draft, in the computer's words", () => {
    const line = (bin: string) =>
      `Files Uuli moved, drafts it wrote, and what a chat changed or installed, newest first. Undo puts a change back, moves a draft to the ${bin}, or uninstalls a tool. Changes to Tasks are undone there.`;
    assert.equal(changedLine(wordsFor('Mac')), line('Trash'));
    assert.equal(changedLine(wordsFor('PC')), line('Recycle Bin'));
  });

  test("What Uuli changed, when empty, keeps the Mac's words, and a PC says its own", () => {
    assert.equal(changedEmpty(wordsFor('Mac')).title, "Uuli hasn't changed anything on this Mac.");
    assert.equal(
      changedEmpty(wordsFor('PC')).title,
      "Uuli hasn't changed anything on this computer."
    );
  });

  test('What left this Mac says how many requests Uuli sent, never that all went to your AI', () => {
    const mac = wordsFor('Mac');
    assert.equal(
      leftLine(mac, { calls: 3, bytes: 2000, held: 0 }),
      'In the last 7 days Uuli sent 3 requests: about 2 KB.'
    );
    assert.equal(
      leftLine(mac, { calls: 1, bytes: 400, held: 2 }),
      'In the last 7 days Uuli sent 1 request: about 400 bytes. It held back 2 things by your rules.'
    );
    assert.equal(
      leftLine(mac, { calls: 0, bytes: 0, held: 0 }),
      'Nothing has left this Mac in the last 7 days.'
    );
    assert.equal(
      leftLine(wordsFor('PC'), { calls: 0, bytes: 0, held: 0 }),
      'Nothing has left this computer in the last 7 days.'
    );
  });

  test('after a failed read Settings says requests are paused and when Uuli reads again', () => {
    const line = ownSetupLine({ available: 'failed', app: 'Claude Code', retryMinutes: 10 });
    assert.equal(
      line,
      'Uuli could not check Claude Code, so requests needing this check are paused. Uuli checks again after 10 minutes.'
    );
    assert.doesNotMatch(line, /in a moment/);
    assert.doesNotMatch(line, /Update it/);
    assert.equal(
      ownSetupLine({ available: false, app: 'Codex' }),
      "Your version of Codex can't leave its setup out. Update it to use this."
    );
  });

  test("a command Codex ran is named in the computer's words", () => {
    assert.equal(ranACommand(wordsFor('Mac')), 'Ran a command on this Mac');
    assert.equal(ranACommand(wordsFor('PC')), 'Ran a command on this computer');
  });

  test("the writing study's line keeps the Mac's words, and a PC says its own", () => {
    const rest =
      ', guarded, and your AI reads a small sample to learn your voice. Drafts then sound like you.';
    assert.equal(
      studyLine(wordsFor('Mac')),
      `Uuli keeps what you wrote yourself on this Mac${rest}`
    );
    assert.equal(
      studyLine(wordsFor('PC')),
      `Uuli keeps what you wrote yourself on this computer${rest}`
    );
  });

  test("what Uuli cannot see is one sentence, true to the Mail switch, in the Mac's words and a PC's", () => {
    const mac = wordsFor('Mac');
    assert.equal(
      cannotSee(mac),
      'Uuli does not read your Mail while Read my mail is off, and it cannot see your phone.'
    );
    // On, it never says Uuli does not read Mail: only what is still out of reach.
    assert.equal(
      cannotSee(mac, { on: true }),
      'Uuli reads your mail in Apple Mail, not in other mail apps or on the web, and it cannot see your phone.'
    );
    assert.doesNotMatch(cannotSee(mac, { on: true }), /does not read/);
    // Off with mail still kept from before: no new mail, and what was read stays until forgotten.
    assert.match(
      cannotSee(mac, { on: false, kept: true }),
      /reads no new mail; it keeps what it read/
    );
    // A PC has no mail reader, whatever the switch says.
    for (const on of [true, false])
      assert.equal(
        cannotSee(wordsFor('PC'), { on }),
        'Uuli does not read your email, and it cannot see your phone.'
      );
  });

  test("the cannot-see rule tells the AI to say that one sentence, in each computer's words, by the switch", () => {
    for (const w of [wordsFor('Mac'), wordsFor('PC')])
      for (const on of [true, false])
        assert.ok(cannotSeeRule(w, { on }).includes(cannotSee(w, { on })));
    const mac = wordsFor('Mac');
    // The chat's sources line carries it, so a chat with Mail on never says it cannot read mail.
    const deep = { mail: true } as AccessChoice['deep'];
    assert.ok(sourcesRule({ sources: {}, deep }, mac).includes(cannotSeeRule(mac, { on: true })));
    assert.ok(sourcesRule(null, mac).includes(cannotSeeRule(mac)));
  });

  test('Linux chat guidance matches the available sources and local work session tools', async () => {
    const { appHelp } = await import('../src/lib/capabilities.ts');
    const w = wordsFor('computer');
    const linux = sourcesRule(
      {
        sources: { files: true },
        deep: {
          documents: true,
          searches: false,
          aiPrompts: true,
          fullDisk: false,
          calendar: true,
          mail: true,
          messages: true
        },
        liveWrites: true,
        liveReads: true
      },
      w,
      true,
      { files: true, writes: true, mail: true, messages: true, calendar: true, installs: true }
    );
    assert.match(linux, /the text of documents/);
    assert.match(linux, /isolated worktree/);
    assert.match(linux, /text recognition on this computer/);
    assert.doesNotMatch(sourcesRule({ sources: { files: true } }, w), /text recognition/);
    assert.doesNotMatch(
      linux,
      /Apple Mail|Mac\b|request_mac_command|Homebrew|read their calendar|search their messages|search their mail|app activity|type to their AI/
    );
    assert.doesNotMatch(
      sourcesRule({ sources: {} }, w),
      /run repo commands|allow checks|Uuli reads, on this computer: \./
    );
    const help = appHelp(w);
    assert.match(help, /check screen lock/);
    assert.match(help, /Sharing & tools, choose whether your AI can use names/);
  });

  test('the sources line says what Uuli reads by their switches, and what an answer cannot do', () => {
    const mac = wordsFor('Mac');
    const on = sourcesRule(
      {
        sources: { browser: true, files: true },
        deep: {
          documents: true,
          searches: true,
          aiPrompts: false,
          fullDisk: false,
          messages: true,
          calendar: true
        }
      },
      mac
    );
    assert.match(on, /their messages \(Messages, WhatsApp/);
    assert.match(on, /the text of documents in the folders they picked/);
    assert.match(on, /their calendar/);
    assert.match(on, /never say Uuli cannot see their phone/);
    assert.match(on, /cannot open or read a file/);
    // Saving a draft is something a chat does (the draft tool, `save`), so the rule never says it cannot.
    assert.doesNotMatch(on, /save a file/);
    assert.doesNotMatch(on, /Off in Settings/);
    // With messages and the calendar off it says so, and claims no messages.
    const off = sourcesRule({ sources: {}, deep: undefined }, mac);
    assert.match(off, /Off in Settings, so not read: their messages and their calendar\./);
    assert.doesNotMatch(off, /WhatsApp/);
    // With the AI's own tools on, it does not say the AI cannot look things up.
    assert.doesNotMatch(sourcesRule(null, mac, true), /cannot open/);
    // Calls and voicemail are what the phone holds that Uuli cannot see.
    assert.match(cannotSeeRule(mac), /calls or voicemail on their phone/);
  });

  test("the user's own words are always theirs, figures and sums included", () => {
    assert.match(OWN_WORDS_RULE, /on any topic, figures and sums included/);
  });

  test('a source read only in part says so on the run screen, by name, with its own look', () => {
    const p = { source: 'browser', phase: 'partial', message: 'Read 40 pages' } as const;
    assert.equal(PHASE_LOOK.partial.words(p), 'Read 40 pages. Browser was read only in part.');
    assert.equal(
      PHASE_LOOK.partial.words(
        { ...p, source: 'messages', message: 'Read 2 previews' },
        wordsFor('PC')
      ),
      'Read 2 previews. Chat app alerts were read only in part.'
    );
    // It kept what it found, so it is a tick, never the plain dot a skipped source shows.
    assert.equal(PHASE_LOOK.partial.mark, 'tick');
    assert.notEqual(PHASE_LOOK.partial.tone, PHASE_LOOK.done.tone);
    assert.equal(PHASE_LOOK.skipped.mark, 'dot');
  });

  test('a failed AI reveal explains why the local version is shorter', () => {
    assert.equal(
      fellBackLine(wordsFor('Mac')),
      'Your AI couldn’t finish the reveal. Uuli made a shorter version on this Mac.'
    );
    assert.equal(
      fellBackLine(wordsFor('PC')),
      'Your AI couldn’t finish the reveal. Uuli made a shorter version on this computer.'
    );
  });

  test('the Memory map says how many things are kept, not how many it draws', () => {
    const mac = wordsFor('Mac');
    assert.equal(
      keptLine({ kept: 1200, buckets: 6 }, mac),
      `${(1200).toLocaleString()} things in 6 buckets, kept on this Mac.`
    );
    assert.equal(keptLine({ kept: 1, buckets: 1 }, mac), '1 thing in 1 bucket, kept on this Mac.');
    assert.equal(
      keptLine({ kept: 0, buckets: 0 }, wordsFor('PC')),
      'Nothing yet. What Uuli learns about you is kept here, on this computer.'
    );
  });

  test('Linux source choices describe this computer and the separate browser controls', () => {
    const w = wordsFor('computer');
    for (const key of [
      'documents',
      'searches',
      'aiPrompts',
      'aiTurns',
      'messages',
      'calendar',
      'mail'
    ] as const) {
      const text = switchText(key, w);
      assert.doesNotMatch(
        text.label + ' ' + text.reads,
        /\b(Mac|MacOS|Finder|Apple|PC|Safari)\b/i,
        key
      );
    }
    assert.match(switchText('aiTurns', w).reads, /on this computer/);
    assert.doesNotMatch(switchText('aiTurns', w).reads, /Claude app/);
    assert.match(switchText('searches', w).reads, /full addresses/);
    assert.match(switchText('searches', w).reads, /turn off Sites you visit/i);
    assert.match(switchText('aiTurns', wordsFor('PC')).reads, /on this computer/);
    assert.equal(switchText('aiTurns', wordsFor('Mac')).reads, SWITCHES.aiTurns.reads);
  });

  test("the Calendar switch says the user's AI sees event titles too, in the computer's words", () => {
    assert.match(SWITCHES.calendar.reads, /Your AI sees event titles too/);
    assert.equal(
      readsHere(SWITCHES.calendar, wordsFor('PC')),
      "Every calendar added to your computer's Calendar app: what kinds of things fill your week, and what is coming. Your AI sees event titles too, never notes, places or who is invited."
    );
  });

  test("the Messages switch says other people's words reach the user's AI fenced and marked, in what it reads on each computer", () => {
    const mac =
      "Kept on this Mac, word for word; your AI reads them for what you ask, other people's words marked as theirs.";
    assert.equal(messagesHeard(wordsFor('Mac')), mac);
    assert.equal(
      SWITCHES.messages.reads,
      `Messages, WhatsApp, and alerts from Slack, Teams and Signal. ${mac}`
    );
    // A PC reads chat alerts alone, so there are no messages of the user's own to name.
    assert.equal(
      messagesHeard(wordsFor('PC')),
      "Kept on this computer, word for word; your AI reads them for what you ask, other people's chat alerts marked as theirs."
    );
    // The access screen and Settings each say it through the function they call.
    for (const w of [wordsFor('Mac'), wordsFor('PC')]) {
      assert.ok(switchText('messages', w).reads.includes(messagesHeard(w)), w.computer);
      assert.ok(messagesRowText(w).includes(messagesHeard(w)), w.computer);
    }
    assert.equal(
      messagesHeard(wordsFor('computer')),
      "Kept on this computer, word for word; your AI reads them for what you ask, other people's words marked as theirs."
    );
  });

  test('Home names each read the user switched off, and a read Full Disk Access blocks first', () => {
    const mac = wordsFor('Mac');
    const on: ListReads = { collecting: true, messages: 'on', calendar: 'on', fullDisk: 'granted' };
    assert.equal(notReading(on, mac), null);
    assert.deepEqual(notReading({ ...on, messages: 'off' }, mac), {
      text: "Uuli isn't reading Messages and chats, so your list may be missing things.",
      fix: 'switch',
      action: 'Turn it on'
    });
    assert.deepEqual(notReading({ ...on, calendar: 'off' }, mac), {
      text: "Uuli isn't reading your calendar, so your list may be missing things.",
      fix: 'switch',
      action: 'Turn it on'
    });
    assert.deepEqual(notReading({ ...on, messages: 'off', calendar: 'off' }, mac), {
      text: "Uuli isn't reading Messages and chats or your calendar, so your list may be missing things.",
      fix: 'switch',
      action: 'Turn them on'
    });
    const blocked = { text: '', fix: 'full-disk', action: 'Open System Settings' };
    assert.deepEqual(notReading({ ...on, fullDisk: 'missing' }, mac), {
      ...blocked,
      text: "Uuli can't read Messages and chats or your calendar without Full Disk Access."
    });
    assert.deepEqual(notReading({ ...on, calendar: 'off', fullDisk: 'missing' }, mac), {
      ...blocked,
      text: "Uuli can't read Messages and chats without Full Disk Access."
    });
    // With both switches off Full Disk Access opens nothing, so the switches are named.
    assert.equal(
      notReading({ ...on, messages: 'off', calendar: 'off', fullDisk: 'missing' }, mac)?.fix,
      'switch'
    );
    // The watcher is not named: Home says its own lines while it is off or on a breather.
    assert.equal(notReading({ ...on, collecting: false }, mac), null);
  });

  test('a read this computer cannot do counts as seen, so a PC with every switch it has on is clear', () => {
    const canOn = (o: Os) => (id: FeatureId) => capabilities(o).features[id].available;
    const reads = (
      o: Os,
      switches: { messages: boolean; calendar: boolean },
      diskGranted: boolean | null
    ) => listReads({ switches, collecting: true, can: canOn(o), diskGranted });
    const now = new Date(2026, 10, 30, 10);
    const empty = { count: 0, first: null, protected: null };
    // A PC: the calendar is not read there, so its switch, on or off, is not here.
    const pc = wordsFor('PC');
    for (const calendar of [true, false]) {
      const clear = reads('win32', { messages: true, calendar }, null);
      assert.deepEqual(clear, {
        collecting: true,
        messages: 'on',
        calendar: 'not-here',
        fullDisk: 'not-needed'
      });
      assert.equal(notReading(clear!, pc), null);
      assert.equal(seesAll(clear, pc), true, 'the menu says nothing needs the user');
      assert.equal(answerLine(empty, clear, pc, now), 'Nothing needs you right now.');
    }
    const off = reads('win32', { messages: false, calendar: false }, null);
    assert.equal(
      notReading(off!, pc)?.text,
      "Uuli isn't reading chat app alerts, so your list may be missing things."
    );
    assert.equal(seesAll(off, pc), false, 'the menu says it cannot see everything');
    // The Mac: the calendar off is named, and nothing is said before Full Disk Access is read.
    const mac = wordsFor('Mac');
    assert.equal(
      notReading(reads('darwin', { messages: true, calendar: false }, true)!, mac)?.text,
      "Uuli isn't reading your calendar, so your list may be missing things."
    );
    assert.equal(reads('darwin', { messages: true, calendar: true }, null), null);
    assert.equal(seesAll(reads('darwin', { messages: true, calendar: true }, true), mac), true);
  });

  test("Home's header and the menu say nothing needs the user only while the watcher notes and every read is seen", () => {
    const mac = wordsFor('Mac');
    const now = new Date(2026, 10, 30, 10);
    const on: ListReads = { collecting: true, messages: 'on', calendar: 'on', fullDisk: 'granted' };
    const empty = { count: 0, first: null, protected: null };
    const header = (reads: ListReads | null) => answerLine(empty, reads, mac, now);
    assert.equal(header(on), 'Nothing needs you right now.');
    const unseen = 'Nothing Uuli can see needs you right now.';
    assert.equal(header({ ...on, messages: 'off' }), unseen);
    assert.equal(header({ ...on, calendar: 'off' }), unseen);
    assert.equal(header({ ...on, fullDisk: 'missing' }), unseen);
    assert.equal(header({ ...on, collecting: false }), unseen, 'the watcher off or on a breather');
    assert.equal(seesAll({ ...on, collecting: false }, mac), false);
    assert.equal(header(null), unseen, 'before Home knows what is on');
    // A full Now says what needs the user, whatever is off.
    const one = { count: 1, first: 'Send the form', protected: null };
    assert.equal(
      answerLine(one, { ...on, messages: 'off' }, mac, now),
      '1 thing needs you now: Send the form'
    );
  });

  test('Your list says nothing is waiting only while Uuli sees every read, and else what it cannot see', () => {
    const mac = wordsFor('Mac');
    const macCan = (id: FeatureId) => capabilities('darwin').features[id].available;
    const on: WatchView = {
      on: true,
      collecting: true,
      paused: false,
      pausedUntil: null,
      pausedIndefinitely: false,
      aiSort: false,
      messages: true,
      calendar: true,
      lastSweep: null,
      started: null,
      moments: 0,
      open: 0,
      check: 0
    };
    const empty = (view: WatchView | null, disk: boolean | null = true) =>
      waitingEmpty(view, macCan, disk, mac);
    const cannot = "Uuli can't see everything yet.";
    // 1. Everything on: the line it always said.
    assert.deepEqual(empty(on), {
      seen: true,
      title: 'Nothing is waiting on you.',
      line: 'New asks from your messages land here as they arrive.',
      gap: null
    });
    // 2. Messages off: Home's line for it, with the switch to turn on.
    assert.deepEqual(empty({ ...on, messages: false }), {
      seen: false,
      title: cannot,
      line: "Uuli isn't reading Messages and chats, so your list may be missing things.",
      gap: {
        text: "Uuli isn't reading Messages and chats, so your list may be missing things.",
        fix: 'switch',
        action: 'Turn it on'
      }
    });
    // 3. Full Disk Access missing with the reads on: Home's line for it, and where to grant it.
    const blocked = empty(on, false);
    assert.equal(blocked?.title, cannot);
    assert.equal(
      blocked?.line,
      "Uuli can't read Messages and chats or your calendar without Full Disk Access."
    );
    assert.equal(blocked?.gap?.action, 'Open System Settings');
    assert.equal(blocked?.gap?.fix, 'full-disk');
    // 4. The watcher off: its line wins over a read that is off, as on Home.
    const watcherOff = "Uuli isn't noting your day, so nothing is read.";
    const off = { ...on, on: false, collecting: false };
    for (const view of [off, { ...off, messages: false }])
      assert.deepEqual(empty(view), { seen: false, title: cannot, line: watcherOff, gap: null });
    // 5. A breather: its line wins over a read that is off, as on Home.
    const breather = 'Uuli is on a breather until you are back, so nothing is read.';
    const resting = { ...on, collecting: false, paused: true, pausedIndefinitely: true };
    for (const view of [resting, { ...resting, messages: false }])
      assert.deepEqual(empty(view), { seen: false, title: cannot, line: breather, gap: null });
    // Until the watch view and Full Disk Access are known, nothing is said, never the title.
    assert.equal(empty(null), null);
    assert.equal(empty(on, null), null);
    assert.equal(empty(off, null), null);
    // A PC asks for no Full Disk Access, and a calendar it cannot read is not named.
    const pcCan = (id: FeatureId) => capabilities('win32').features[id].available;
    assert.equal(waitingEmpty({ ...on, calendar: false }, pcCan, null, wordsFor('PC'))?.seen, true);
  });

  test('"Uuli answers with" names a gone login as its choice did: Default for the CLI\'s own folder', () => {
    // The label as `/api/sources` gives it: worked out from this computer's home, never read.
    const gone = (profileDir?: string) =>
      answersWithGone(wordsFor('Mac'), 'claude', profileLabelFor({ cli: 'claude', profileDir }));
    assert.equal(
      gone(join(homedir(), '.claude')),
      'Claude Code · Default is no longer on this Mac. Pick another, or None.'
    );
    assert.equal(
      gone(join(homedir(), '.claude-work')),
      'Claude Code · work is no longer on this Mac. Pick another, or None.'
    );
    assert.equal(gone(), 'Claude Code · Default is no longer on this Mac. Pick another, or None.');
    assert.equal(
      answersWithGone(wordsFor('PC'), 'codex', 'Default'),
      'Codex · Default is no longer on this computer. Pick another, or None.'
    );
  });

  test("GET /api/sources looks in the app's home and gives Settings the saved login's label from it", async (t) => {
    // The route walks for code folders, so the home, the scanned home and Uuli's data are fresh
    // temp folders. HOME is set on the real environment: the home folder is read from it, not from
    // a copy of `process.env`. HOME and the scanned home differ, so a look in HOME shows.
    const dir = mkdtempSync(join(tmpdir(), 'uuli-sources-'));
    const home = join(dir, 'home');
    const scanHome = join(dir, 'scan-home');
    mkdirSync(home);
    mkdirSync(scanHome);
    const set = { HOME: home, UULI_SCAN_HOME: scanHome, UULI_HOME: join(dir, 'uuli') };
    const was = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
    Object.assign(process.env, set);
    t.after(() => {
      for (const [k, v] of Object.entries(was)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(dir, { recursive: true, force: true });
    });
    // Looking for AI logins runs the installed apps, found on PATH and in fixed install folders
    // whatever HOME says, so the look is stubbed and finds none. The label stays the real
    // `profileLabelFor`'s.
    const funnel = await import('@uuli/funnel');
    const lookForAgents = t.mock.fn<typeof funnel.detectAgents>(async () => []);
    t.mock.module('@uuli/funnel', { exports: { ...funnel, detectAgents: lookForAgents } });
    const { memory } = await import('@uuli/memory');
    const { GET: sources } = await import('../src/routes/api/sources/+server.ts');
    const mem = await memory();
    const savedLogin = async (profileDir?: string) => {
      await mem.setSetting('access', {
        sources: {},
        folders: [],
        agent: { cli: 'claude', profileDir }
      });
      return (await (await sources()).json()).savedLogin;
    };
    assert.equal(await savedLogin(join(scanHome, '.claude-work')), 'work');
    assert.equal(await savedLogin(join(scanHome, '.claude')), 'Default');
    assert.notEqual(await savedLogin(join(home, '.claude')), 'Default', 'HOME is not the app home');
    assert.equal(await savedLogin(), 'Default');
    // A choice saved with no folder is the default login, named by its folder as each found
    // login is, so Settings finds it among them and never calls it gone.
    const { saved } = (await (await sources()).json()) as { saved: AccessChoice };
    assert.deepEqual(saved.agent, { cli: 'claude', profileDir: join(scanHome, '.claude') });
    assert.deepEqual(
      lookForAgents.mock.calls.map((c) => c.arguments),
      Array(5).fill([{ home: scanHome }]),
      'every look went to the stub, in the scanned home'
    );
    const work = join(scanHome, '.claude-work');
    mkdirSync(join(work, 'projects', 'studio', 'nested'), { recursive: true });
    writeFileSync(join(work, 'projects', 'studio', 'one.jsonl'), '123');
    writeFileSync(join(work, 'projects', 'studio', 'nested', 'two.jsonl'), '45678');
    writeFileSync(join(work, 'projects', 'studio', 'notes.md'), 'unrelated');
    const codex = join(scanHome, '.codex');
    for (const folder of ['sessions', 'archived_sessions']) {
      mkdirSync(join(codex, folder), { recursive: true });
      writeFileSync(join(codex, folder, 'rollout.jsonl'), '123456');
    }
    lookForAgents.mock.mockImplementationOnce(async () => [
      {
        ...CLAUDE,
        profiles: [join(scanHome, '.claude'), work].map((dir) => ({
          dir,
          label: dir,
          account: null
        }))
      },
      { ...CLAUDE, cli: 'codex', profiles: [{ dir: codex, label: 'Default', account: null }] }
    ]);
    await mem.setSetting('access', { agent: { cli: 'claude', profileDir: work } });
    const welcome = await sources({ url: new URL('http://127.0.0.1:4600/api/sources?agents') });
    const found = await welcome.json();
    assert.equal(found[1].profiles[0].transcriptBytes, 12);
    assert.deepEqual(
      found[0].profiles,
      [
        {
          dir: join(scanHome, '.claude'),
          label: join(scanHome, '.claude'),
          account: null,
          connected: false,
          primary: false,
          transcriptBytes: 0,
          setup: 'claude auth login'
        },
        {
          dir: work,
          label: work,
          account: null,
          connected: false,
          transcriptBytes: 8,
          primary: true
        }
      ],
      'a missing default gets a setup card, never a connected one'
    );
    // A scratch copy offers only its own home's folders, never the ones HOME points at.
    mkdirSync(join(scanHome, 'Downloads'));
    mkdirSync(join(home, 'Desktop'));
    const { folders } = (await (await sources()).json()) as { folders: { path: string }[] };
    assert.ok(
      folders.some((f) => f.path === join(scanHome, 'Downloads')),
      'its own Downloads'
    );
    assert.deepEqual(
      folders.filter((f) => !f.path.startsWith(scanHome)),
      [],
      'no folder outside its home'
    );
  });

  // The start screen's AI, picked before anything is shown. Fictional logins and paths.
  const CLAUDE: DetectedAgent = {
    cli: 'claude',
    label: 'Claude Code',
    version: null,
    path: '/opt/fiction/bin/claude',
    profiles: [{ dir: '/Users/sam/.claude', label: 'Default', account: null }]
  };
  const CODEX: DetectedAgent = {
    cli: 'codex',
    label: 'Codex',
    version: null,
    path: '/opt/fiction/bin/codex',
    profiles: [{ dir: '/Users/sam/.codex', label: 'Default', account: null }]
  };
  const access = (agent?: AccessChoice['agent']): AccessChoice => ({
    sources: {},
    folders: [],
    ...(agent ? { agent } : {})
  });
  const OPENS_WITH: {
    state: string;
    saved: AccessChoice | null;
    resume?: AccessChoice;
    agents: DetectedAgent[];
    picked: string;
  }[] = [
    {
      state: 'a first run, with nothing saved, opens on the one AI found',
      saved: null,
      agents: [CLAUDE],
      picked: 'claude|/Users/sam/.claude'
    },
    {
      state: 'a first run with no AI found opens on No AI',
      saved: null,
      agents: [],
      picked: NO_AI
    },
    {
      // Settings' None deletes `agent`, so it is absent, not null.
      state: 'Run again after Settings picked None opens on No AI, though an AI is found',
      saved: access(),
      agents: [CLAUDE, CODEX],
      picked: NO_AI
    },
    {
      state: 'Run again opens on the AI Settings holds while it is still found',
      saved: access({ cli: 'codex', profileDir: '/Users/sam/.codex' }),
      agents: [CLAUDE, CODEX],
      picked: 'codex|/Users/sam/.codex'
    },
    {
      state: 'Run again keeps a saved AI that is gone, so no AI found takes its place',
      saved: access({ cli: 'codex', profileDir: '/Users/sam/.codex' }),
      agents: [CLAUDE],
      picked: 'codex|/Users/sam/.codex'
    },
    {
      state: 'Run again keeps a saved login that is gone while its app has another',
      saved: access({ cli: 'claude', profileDir: '/Users/sam/.claude-old' }),
      agents: [CLAUDE],
      picked: 'claude|/Users/sam/.claude-old'
    },
    {
      state: 'stepping back to the screen keeps No AI picked a moment ago, over the saved AI',
      saved: access({ cli: 'claude', profileDir: '/Users/sam/.claude' }),
      resume: access(),
      agents: [CLAUDE],
      picked: NO_AI
    }
  ];
  for (const row of OPENS_WITH)
    test(`the start screen's AI: ${row.state}`, () => {
      const picked = preselectAgent({
        saved: row.saved,
        resume: row.resume ?? null,
        agents: row.agents
      });
      assert.equal(picked, row.picked);
    });
});

describe('where the provider icon looks', () => {
  // The provider icon looks for a site icon in the same Chromium browsers whose history Uuli
  // reads, now taken from that one list. Nothing here reads the real home folder.
  test("the provider icon looks in each Chromium browser's default profile", () => {
    if (os === 'linux') {
      assert.deepEqual(faviconFiles('/home/ana'), [
        '/home/ana/.config/microsoft-edge/Default/Favicons',
        '/home/ana/.config/google-chrome/Default/Favicons',
        '/home/ana/.config/BraveSoftware/Brave-Browser/Default/Favicons',
        '/home/ana/.config/chromium/Default/Favicons'
      ]);
      return;
    }
    assert.deepEqual(faviconFiles('/Users/ana'), [
      '/Users/ana/Library/Application Support/Microsoft Edge/Default/Favicons',
      '/Users/ana/Library/Application Support/Google/Chrome/Default/Favicons',
      '/Users/ana/Library/Application Support/BraveSoftware/Brave-Browser/Default/Favicons',
      '/Users/ana/Library/Application Support/Vivaldi/Default/Favicons',
      '/Users/ana/Library/Application Support/Dia/User Data/Default/Favicons',
      '/Users/ana/Library/Application Support/Comet/Default/Favicons',
      '/Users/ana/Library/Application Support/com.openai.atlas/Default/Favicons',
      '/Users/ana/Library/Application Support/Arc/User Data/Default/Favicons'
    ]);
  });
});

describe("the AI CLI's environment", () => {
  test('the AI CLI gets one PATH, the one given, even when the app has it spelled Path', (t) => {
    // Windows spells it `Path`. A plain object stands in for the app's environment, so the test
    // reads the same on every system.
    const app = process.env;
    t.after(() => (process.env = app));
    process.env = { Path: 'C:\\Windows\\old', UULI_TEST_KEPT: 'yes' };
    const env = agentEnv({ cli: 'claude' }, 'C:\\Tools;C:\\Windows');
    assert.deepEqual(
      Object.keys(env).filter((k) => k.toUpperCase() === 'PATH'),
      ['PATH']
    );
    assert.equal(env.PATH, 'C:\\Tools;C:\\Windows');
    assert.equal(env.UULI_TEST_KEPT, 'yes');
  });

  test("a call to Claude leaves the login's own instructions and memory out; other runs keep them", () => {
    const call = callEnv({ cli: 'claude' }, '/usr/bin');
    assert.equal(call.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
    assert.equal(call.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
    assert.equal(call.PATH, '/usr/bin');
    // Connect's `claude mcp` commands carry no prompt and use the plain environment.
    assert.equal(agentEnv({ cli: 'claude' }, '/usr/bin').CLAUDE_CODE_DISABLE_CLAUDE_MDS, undefined);
    // Codex has no such variables; its memories go by a flag (CODEX_MEMORY_OFF).
    assert.equal(callEnv({ cli: 'codex' }, '/usr/bin').CLAUDE_CODE_DISABLE_CLAUDE_MDS, undefined);
  });
});

describe('whose home a copy reads', () => {
  // Each copy's environment as data: this file itself runs in a sandbox, which reads no home.
  test('whose home a copy reads', () => {
    assert.equal(readHome({}), homedir(), 'the owner dev server');
    assert.equal(readHome({ UULI_HOME: '/tmp/scratch' }), null, 'a scratch copy reads no one');
    assert.equal(readHome({ UULI_HOME: '/tmp/scratch', UULI_APP: '1' }), homedir(), 'the Mac app');
    assert.equal(
      readHome({ UULI_HOME: '/tmp/scratch', UULI_SCAN_HOME: '/tmp/persona/home' }),
      '/tmp/persona/home',
      'a synthetic person'
    );
  });

  test('a scratch or persona copy is told apart from the app and the owner dev server', () => {
    assert.equal(isScratchCopy({}), false, 'the owner dev server');
    assert.equal(isScratchCopy({ UULI_HOME: '/tmp/scratch', UULI_APP: '1' }), false, 'the Mac app');
    assert.equal(isScratchCopy({ UULI_HOME: '/tmp/scratch' }), true, 'a scratch copy');
    assert.equal(
      isScratchCopy({ UULI_HOME: '/tmp/scratch', UULI_SCAN_HOME: '/tmp/persona/home' }),
      true,
      'a synthetic person'
    );
  });

  test('a live scratch copy is a scratch copy outside a sandbox', () => {
    const scratch = { UULI_HOME: '/tmp/scratch', UULI_SCAN_HOME: '/tmp/persona/home' };
    assert.equal(isLiveScratchCopy(scratch), true, 'a persona copy on its own port');
    assert.equal(isLiveScratchCopy({ ...scratch, UULI_SANDBOX: '1' }), false, 'a sandbox');
    assert.equal(isLiveScratchCopy({ ...scratch, NODE_TEST_CONTEXT: 'child' }), false, 'a test');
    assert.equal(isLiveScratchCopy({ ...scratch, UULI_APP: '1' }), false, 'the Mac app');
    assert.equal(isLiveScratchCopy({}), false, 'the owner dev server');
  });

  test('a live scratch copy never asks for Full Disk Access: its home is plain files', (t) => {
    const set = {
      UULI_HOME: '/tmp/uuli-fd-scratch/uuli',
      UULI_SCAN_HOME: '/tmp/uuli-fd-scratch/home'
    };
    const keys = [...Object.keys(set), 'NODE_TEST_CONTEXT', 'UULI_APP'];
    const was = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    t.after(() => {
      for (const [k, v] of Object.entries(was)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    Object.assign(process.env, set);
    delete process.env.UULI_APP;
    // Under a test the invented home holds no Screen Time file, so the check reads as missing.
    assert.equal(fullDiskGranted(), false);
    delete process.env.NODE_TEST_CONTEXT;
    assert.equal(fullDiskGranted(), true);
    process.env.UULI_APP = '1';
    assert.equal(fullDiskGranted(), false, 'the Mac app still checks');
  });

  test('a scratch copy reads only home sources, and only folders inside its own home', () => {
    const asked = {
      sources: {
        apps: true,
        system: true,
        tools: true,
        music: true,
        browser: true,
        messages: true
      },
      folders: [
        '/tmp/persona/home/Documents',
        '~/Desktop',
        '~/../not-this-home',
        '/Users/someone/Documents',
        '/tmp/persona/homework'
      ]
    };
    const kept = homeOnly(asked, '/tmp/persona/home');
    assert.deepEqual(kept.sources, { browser: true, messages: true });
    assert.deepEqual(kept.folders, ['/tmp/persona/home/Documents', '~/Desktop']);
    assert.deepEqual(homeOnly(asked, null).folders, [], 'a copy with no home reads no folder');
  });

  test('the home boundary also applies to sandboxed desktop and browser sessions', () => {
    assert.equal(limitedToHome({ UULI_APP: '1', UULI_HOME: 'data' }), false);
    assert.equal(limitedToHome({ UULI_APP: '1', UULI_SANDBOX: '1' }), true);
    assert.equal(limitedToHome({ UULI_HOME: 'data', UULI_SANDBOX: '1' }), true);
    assert.equal(limitedToHome({ UULI_SCAN_HOME: 'fixture' }), true);
  });

  test('a sandbox reads no home, even started as the app, unless it is given a synthetic one', () => {
    assert.equal(readHome({ UULI_SANDBOX: '1' }), null, 'a hand-check server');
    assert.equal(readHome({ UULI_SANDBOX: '1', UULI_APP: '1' }), null, 'the app in a sandbox');
    assert.equal(readHome({ NODE_TEST_CONTEXT: 'child-v8' }), null, 'a test');
    assert.equal(
      readHome({ UULI_SANDBOX: '1', UULI_SCAN_HOME: '/tmp/persona/home' }),
      '/tmp/persona/home',
      'a synthetic person in a sandbox'
    );
  });

  test("POST /api/agent-tools looks for a picked AI in the app's home, never in HOME", async (t) => {
    // HOME and the scanned home differ, so a look in HOME shows. The stub finds no AI, so each
    // pick is refused before memory is opened and nothing is saved.
    const dir = mkdtempSync(join(tmpdir(), 'uuli-agent-tools-'));
    const scanHome = join(dir, 'scan-home');
    const set = { HOME: join(dir, 'home'), UULI_SCAN_HOME: scanHome };
    const was = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
    Object.assign(process.env, set);
    t.after(() => {
      for (const [k, v] of Object.entries(was)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(dir, { recursive: true, force: true });
    });
    // Mocked before the route is first loaded, so the route's look is the stub: the real one runs
    // the installed apps.
    const funnel = await import('@uuli/funnel');
    const lookForAgents = t.mock.fn<typeof funnel.detectAgents>(async () => []);
    t.mock.module('@uuli/funnel', { exports: { ...funnel, detectAgents: lookForAgents } });
    const { POST } = await import('../src/routes/api/agent-tools/+server.ts');
    // A pick of the right shape, so the route looks before it answers.
    const pick = () =>
      assert.rejects(
        POST({
          request: new Request('http://127.0.0.1/api/agent-tools', {
            method: 'POST',
            body: JSON.stringify({
              agent: { cli: 'claude', profileDir: join(scanHome, '.claude') }
            })
          })
        } as Parameters<typeof POST>[0]),
        { status: 400 }
      );
    await pick();
    delete process.env.UULI_SCAN_HOME;
    await pick();
    assert.deepEqual(
      lookForAgents.mock.calls.map((c) => c.arguments),
      [[{ home: scanHome }], [{ home: NO_HOME }]],
      'the scanned home, then, in this sandbox with none given, no home at all'
    );
  });
});

describe("Help's big files", () => {
  // "Show me" against a made-up home folder in the temp directory.
  // Run from apps/core: node --test test/platform.test.ts
  const home = mkdtempSync(join(tmpdir(), 'uuli-help-'));
  after(() => rmSync(home, { recursive: true, force: true }));

  test('each big file names the everyday folder it was found in', async () => {
    const downloads = join(home, 'Downloads');
    const documents = join(home, 'Documents');
    mkdirSync(join(documents, 'Taxes'), { recursive: true });
    mkdirSync(downloads, { recursive: true });
    writeFileSync(join(downloads, 'film.mov'), 'x'.repeat(3000));
    writeFileSync(join(documents, 'Taxes', 'scan.pdf'), 'x'.repeat(2000));
    // The Mac's rule, by name, on every system.
    const rows = await listHelpFiles(
      'large-files',
      { sources: {}, folders: [downloads, documents] },
      { os: 'darwin' }
    );
    assert.deepEqual(
      rows.map((r) => [r.name, r.folder]),
      [
        ['film.mov', 'Downloads'],
        ['scan.pdf', 'Documents']
      ]
    );
  });

  test(
    'on Windows, Help looks in the same everyday folders as Organize, Videos included',
    { skip: os === 'win32' ? false : 'the system folders differ by computer' },
    async () => {
      const pc = join(home, 'pc');
      const videos = join(pc, 'Videos');
      const elsewhere = join(pc, 'Projects', 'Downloads');
      mkdirSync(join(videos, 'Trip'), { recursive: true });
      mkdirSync(elsewhere, { recursive: true });
      writeFileSync(join(videos, 'holiday.mp4'), 'x'.repeat(4000));
      // One level below Videos is not read, as Organize does not read it.
      writeFileSync(join(videos, 'Trip', 'day-two.mp4'), 'x'.repeat(5000));
      // Named Downloads, but not where this computer keeps Downloads.
      writeFileSync(join(elsewhere, 'setup.exe'), 'x'.repeat(6000));
      const rows = await listHelpFiles(
        'large-files',
        { sources: {}, folders: [videos, elsewhere] },
        { home: pc }
      );
      assert.deepEqual(
        rows.map((r) => [r.name, r.folder]),
        [['holiday.mp4', 'Videos']]
      );
    }
  );
});

test('only the packaged Mac runtime gets installed desktop capabilities', async () => {
  const { installedMac, installedWindows } = await import('../src/lib/server/homes.ts');
  const app = { UULI_APP: '1', UULI_RESOURCES: '/app/Resources' };
  assert.ok(installedMac(app, 'darwin', true));
  assert.equal(installedMac(app, 'darwin', false), false);
  assert.equal(installedMac(app, 'win32', true), false);
  assert.equal(installedWindows(app, 'win32', true), true);
  assert.equal(installedWindows(app, 'darwin', true), false);
  assert.equal(installedWindows(app, 'win32', false), false);
  for (const overrides of [
    { UULI_APP: undefined },
    { UULI_RESOURCES: '' },
    { UULI_SANDBOX: '1' },
    { UULI_SCAN_HOME: '/fixtures' },
    { NODE_TEST_CONTEXT: 'child' },
    { VITE_UULI_DESKTOP_DEV: 'fresh' },
    { VITE_UULI_DESKTOP_DEV: 'daily' }
  ]) {
    assert.equal(installedMac({ ...app, ...overrides }, 'darwin', true), false);
    assert.equal(installedWindows({ ...app, ...overrides }, 'win32', true), false);
  }
});

test('Windows and Linux daily desktop Dev can sign in without enabling packaged app privileges', async () => {
  const { interactiveSignIn, installedWindows, installedLinux } =
    await import('../src/lib/server/homes.ts');
  const app = {
    UULI_APP: '1',
    UULI_HOME: '/profiles/dev',
    UULI_RESOURCES: '/app/Resources',
    VITE_UULI_DESKTOP_DEV: 'daily'
  };
  for (const system of ['win32', 'linux'] as const) {
    assert.ok(interactiveSignIn(app, system, false, true));
    assert.ok(interactiveSignIn({ ...app, VITE_UULI_DESKTOP_DEV: undefined }, system, true, false));
    assert.equal(interactiveSignIn(app, system, true, false), false);
    assert.equal(installedWindows(app, system, false), false);
    assert.equal(installedLinux(app, system, false), false);
    for (const patch of [
      { UULI_APP: undefined },
      { UULI_HOME: '' },
      { UULI_RESOURCES: '' },
      { UULI_SCAN_HOME: '/other' },
      { UULI_SANDBOX: '1' },
      { NODE_TEST_CONTEXT: 'child' },
      { VITE_UULI_DESKTOP_DEV: 'fresh' },
      { VITE_UULI_DESKTOP_DEV: undefined }
    ]) {
      assert.equal(interactiveSignIn({ ...app, ...patch }, system, false, true), false);
    }
  }
});

test('Windows and Linux worktree UI requires the installed app or daily desktop', () => {
  const app = { UULI_APP: '1', UULI_RESOURCES: 'resources', UULI_HOME: 'profile' };
  const dev = { ...app, VITE_UULI_DESKTOP_DEV: 'daily' };
  assert.ok(worktreeDesktop(app, 'linux', true, false));
  assert.ok(worktreeDesktop(dev, 'linux', false, true));
  assert.equal(worktreeDesktop({ ...dev, UULI_SANDBOX: '1' }, 'linux', false, true), false);
  assert.ok(worktreeDesktop(app, 'win32', true, false));
  assert.ok(worktreeDesktop(dev, 'win32', false, true));
  for (const env of [
    app,
    { ...dev, UULI_SCAN_HOME: 'sample' },
    { ...dev, UULI_SANDBOX: '1' },
    { ...dev, VITE_UULI_DESKTOP_DEV: 'fresh' }
  ])
    assert.equal(worktreeDesktop(env, 'win32', false, true), false);
});

test('installed chat efficiency and daily account access have independent boundaries', async () => {
  const { optimizedChat, accountDesktop } = await import('../src/lib/server/homes.ts');
  const app = { UULI_APP: '1', UULI_RESOURCES: 'resources', UULI_HOME: 'profile' };
  for (const os of ['win32', 'linux'] as const) {
    const daily = { ...app, VITE_UULI_DESKTOP_DEV: 'daily' };
    assert.ok(optimizedChat(app, os, true));
    assert.ok(optimizedChat(daily, os, false));
    assert.ok(accountDesktop(app, os, true, false));
    assert.ok(accountDesktop(daily, os, false, true));
    assert.equal(
      accountDesktop({ ...daily, VITE_UULI_DESKTOP_DEV: 'fresh' }, os, false, true),
      false
    );
    assert.equal(accountDesktop(daily, os, true, false), false);
    for (const patch of [
      { UULI_SCAN_HOME: 'sample' },
      { UULI_SANDBOX: '1' },
      { UULI_RESOURCES: '' },
      { UULI_APP: '' }
    ]) {
      assert.equal(optimizedChat({ ...app, ...patch }, os, true), false);
      assert.equal(accountDesktop({ ...app, ...patch }, os, true, false), false);
      assert.equal(accountDesktop({ ...daily, ...patch }, os, false, true), false);
    }
  }
});
