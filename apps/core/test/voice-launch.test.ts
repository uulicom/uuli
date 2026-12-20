import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchRequest, launchDecision } from '../src/lib/screen/launch.ts';
import { useThrowawayHome } from './home.ts';

test('only a whole launch command supplies the spoken target', () => {
  for (const [speech, name] of [
    ['Open Spotify.', 'Spotify'],
    ['Switch to Calendar', 'Calendar'],
    ['Please launch Visual Studio Code!', 'Visual Studio Code'],
    ['Uuli, pull up Messages for me.', 'Messages'],
    ['Could you bring Slack to the foreground?', 'Slack'],
    ['Hey Ooli, can you please open my browser?', 'browser'],
    ['Open the Notes app', 'Notes'],
    ['Please bring up VS Code', 'VS Code'],
    ['Open 1Password', '1Password']
  ]) {
    const request = launchRequest(speech);
    assert.equal(request?.name, name, speech);
    assert.ok(!request.intent.includes(name));
  }
});

test('never act on quoted words, negation, questions about opening or additional instructions', () => {
  for (const words of [
    'Open',
    'Don’t open Mail',
    'Never launch Slack',
    'How do I open Messages?',
    'Tell him to open Slack',
    'Open Slack and send a message',
    'Open Firefox, then close it',
    'Open Mail instead of Notes',
    'Open Notes if you can',
    'Open this file',
    'Start a new chat',
    'Pull up my last email',
    'Go to example.com',
    'Open https://example.org',
    'Open ../Notes',
    'Open "Notes"',
    'Open Notes; launch Mail',
    'Launch Safari\nOpen Slack',
    'Open the link in Safari',
    'Open Slack or Discord',
    'What if I open Maps?',
    'Open my folder',
    'Open Mail for a new message'
  ]) {
    assert.equal(launchRequest(words), null, words);
  }
  assert.equal(launchDecision(0.97), 'open');
  for (const score of [0.65, NaN, Infinity, 2, -1])
    assert.equal(launchDecision(score), 'uncertain');
  assert.equal(launchDecision(null), 'unavailable');
});

useThrowawayHome('app-routing', { scan: true });
test('the pill API rejects marked and invalid requests and never grants access in a standalone server', async () => {
  const { POST } = await import('../src/routes/api/pill/+server.ts');
  const request = (body: object) =>
    POST({
      request: new Request('http://localhost/api/pill', {
        method: 'POST',
        body: JSON.stringify({ action: 'launch', instruction: 'Open Spotify', ...body })
      })
    } as never);
  const previous = process.env.VITE_UULI_DESKTOP_DEV;
  try {
    delete process.env.VITE_UULI_DESKTOP_DEV;
    await assert.rejects(request({}), { status: 400 });
    if (process.platform !== 'darwin') return;
    process.env.VITE_UULI_DESKTOP_DEV = 'daily';
    for (const payload of [
      { looks: ['x'] },
      { marks: [[]] },
      { instruction: 'Open Safari and reply' }
    ]) {
      assert.deepEqual(await (await request(payload)).json(), { decision: 'blocked' });
    }
    const { memoryPressure } = await import('@uuli/models');
    for (const pressure of ['warning', 'critical']) {
      await request({ action: 'memory-pressure', pressure });
      assert.equal(memoryPressure(), pressure);
      assert.deepEqual(await (await request({})).json(), { decision: 'unavailable' });
    }
    await request({ action: 'memory-pressure', pressure: 'normal' });
    assert.equal(memoryPressure(), 'normal');
  } finally {
    if (process.platform === 'darwin')
      await import('@uuli/models').then((m) => m.setMemoryPressure('normal'));
    if (previous === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
    else process.env.VITE_UULI_DESKTOP_DEV = previous;
  }
});

test(
  'live launch traces require a private pipe with a reader in Daily Dev',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { traceLaunch } = await import('#lib/server/launch-trace.ts');
    const { join } = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const {
      readSync,
      writeFileSync,
      readFileSync,
      unlinkSync,
      openSync,
      closeSync,
      chmodSync,
      constants
    } = await import('node:fs');
    const pipe = join(process.env.UULI_HOME!, '.launch-test.fifo');
    const previous = process.env.VITE_UULI_DESKTOP_DEV;
    try {
      process.env.VITE_UULI_DESKTOP_DEV = 'daily';
      const sample = () => traceLaunch('Open Example Music.', 'open', 0.95);
      sample();
      writeFileSync(pipe, 'untouched', { mode: 0o600 });
      sample();
      assert.equal(readFileSync(pipe, 'utf8'), 'untouched');
      unlinkSync(pipe);
      execFileSync('/usr/bin/mkfifo', ['-m', '600', pipe]);
      sample();
      const fd = openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK);
      try {
        delete process.env.VITE_UULI_DESKTOP_DEV;
        sample();
        process.env.VITE_UULI_DESKTOP_DEV = 'fresh';
        sample();
        process.env.VITE_UULI_DESKTOP_DEV = 'daily';
        chmodSync(pipe, 0o644);
        sample();
        chmodSync(pipe, 0o600);
        sample();
        traceLaunch('Open fake@example.invalid', 'ask', null);
        traceLaunch('Minimize all.', 'window', null);
        const buf = Buffer.alloc(2048);
        const lines = buf
          .toString('utf8', 0, readSync(fd, buf))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
        assert.equal(lines.length, 3);
        assert.equal(lines[2].target, '[all windows]');
        assert.equal(lines[2].action, 'minimize-all');
        assert.equal(lines[0].heard, 'Open Example Music.');
        assert.equal(lines[0].target, 'Example Music');
        assert.equal(lines[1].heard, '[withheld]');
        assert.ok(!JSON.stringify(lines).includes('fake@example.invalid'));
      } finally {
        closeSync(fd);
      }
    } finally {
      if (previous === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
      else process.env.VITE_UULI_DESKTOP_DEV = previous;
    }
  }
);

test('spoken controls accept one explicit action against the focused window', async () => {
  const { windowRequest } = await import('../src/lib/screen/launch.ts');
  for (const [words, action] of [
    ['Minimize this.', 'minimize'],
    ['Maximise this window.', 'maximize'],
    ['Please move it to the left side.', 'left'],
    ['Move this to the right.', 'right'],
    ['Put this window in the upper-left corner of my screen', 'top-left'],
    ['Can you move it to the top right?', 'top-right'],
    ['Snap it bottom left', 'bottom-left'],
    ['Tile this to the lower right corner', 'bottom-right'],
    ['Move it to the top half', 'top'],
    ['Move it to the bottom', 'bottom'],
    ['Close it.', 'close'],
    ['Hide this app', 'hide'],
    ['Quit this app', 'quit']
  ])
    assert.deepEqual(windowRequest(words), { action, name: '' }, words);
  for (const verb of ['close', 'hide', 'minimize', 'maximize', 'quit']) {
    assert.deepEqual(windowRequest('Can you ' + verb + ' my Contacts?'), {
      action: verb,
      name: 'Contacts'
    });
  }
  assert.deepEqual(windowRequest('Close the Contacts window.'), {
    action: 'close',
    name: 'Contacts'
  });
  assert.deepEqual(windowRequest('Move Spotify to the left half of the screen.'), {
    action: 'left',
    name: 'Spotify'
  });
  assert.deepEqual(launchRequest('Can you open the illustrator 2027?')?.name, 'illustrator 2027');
});

test('only an explicit minimize command may act on all windows', async () => {
  const { windowRequest } = await import('../src/lib/screen/launch.ts');
  for (const words of [
    'Minimize all.',
    'Minimise all open windows',
    'Minimize all my apps',
    'Minimize everything',
    'Please minimize every window.',
    'Can you minimize all of my windows?'
  ])
    assert.deepEqual(windowRequest(words), { action: 'minimize-all', name: '' }, words);
  for (const words of [
    'Minimize all except Messages',
    'Minimize all windows in Finder',
    'Minimize all and then quit',
    'Minimize all but one',
    'How do I minimize all?',
    'Don’t minimize all',
    'Hide all',
    'Quit all',
    'Close all',
    'Maximize all',
    'Close Messages here'
  ])
    assert.equal(windowRequest(words), null, words);
});

test('multiword app names are generic and joined speech fragments only suggest', async () => {
  const { windowRequest } = await import('../src/lib/screen/launch.ts');
  for (const name of ['River Link', 'Acme River Link', 'RiverLink', 'Orbit Studio']) {
    assert.deepEqual(launchRequest('Open ' + name + '.'), { name, intent: 'Open the app' });
  }
  for (const [heard, name] of [
    ['River and Link', 'River Link'],
    ['Acme, Riverly', 'Acme Riverly'],
    ['Orbit and Studio', 'Orbit Studio']
  ]) {
    assert.deepEqual(launchRequest('Open ' + heard + '.'), {
      name,
      intent: 'Open the app',
      suggestOnly: true,
      heard
    });
    assert.equal(windowRequest('Close ' + heard), null);
    assert.equal(launchRequest('Open ' + heard + ' here'), null);
  }
  for (const words of [
    'Open the link',
    'Open a link',
    'Open my link',
    'Open that link',
    'Open River and Link and quit',
    'Open Orbit and quit',
    'Open Acme, quit'
  ])
    assert.equal(launchRequest(words), null);
});

test('a launch can place just that app on the selected display', () => {
  for (const [words, placement] of [
    ['Open Messages here.', 'here'],
    ['Open Messages on this screen', 'here'],
    ['Open Messages here in the top left.', 'top-left'],
    ['Open Messages here. Move it to the top left.', 'top-left'],
    ['Open Messages here, and then put it in the upper right corner.', 'top-right'],
    ['Open Messages here, in the bottom-left.', 'bottom-left'],
    ['Open Messages on this display on the right half', 'right'],
    ['Open Messages and move it to the bottom right', 'bottom-right']
  ]) {
    assert.deepEqual(
      launchRequest(words),
      { name: 'Messages', intent: 'Open the app', placement },
      words
    );
  }
  for (const words of [
    'Open Messages here and close Finder',
    'Open Messages here and move Mail to the left',
    'Open Messages here. Move it to the top left and quit',
    'Open Messages here on the left or right',
    'Open Messages here and send a message',
    'Open Messages here\nMove it to the left',
    'Don’t open Messages here',
    'Open it here',
    'Open Messages here if it is running'
  ])
    assert.equal(launchRequest(words), null, words);
  assert.equal(launchRequest('Open Messages')?.placement, undefined);
});

test('window controls ignore questions, ambiguous targets and combined commands', async () => {
  const { windowRequest } = await import('../src/lib/screen/launch.ts');
  for (const words of [
    'How do I close Contacts?',
    'Don’t minimize this.',
    'Close all windows',
    'Quit everything',
    'Close this tab',
    'Close',
    'Quit this window',
    'Close my account',
    'Close it and open Mail',
    'Move this file to the left',
    'Minimize this\nClose this',
    'Move it to the right and quit',
    'Close Contacts or Mail',
    'Move to the left',
    'Close this document',
    'Force quit Contacts'
  ])
    assert.equal(windowRequest(words), null, words);
});
