import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import * as system from '../src/os.ts';
import type { RunOptions } from '../src/exec.ts';
import { linuxFocus } from '../src/actions/front-linux.ts';

const X = { XDG_SESSION_TYPE: 'x11', DISPLAY: ':97' };
const WL = { ...X, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1' };

function fixture(...answers: string[]) {
  const calls: { program: string; args: string[]; input?: string }[] = [];
  const exec = async (program: string, args: string[], opts: RunOptions = {}) => {
    calls.push({ program, args, input: opts.input });
    return { ok: true, code: 0, stdout: answers.shift() ?? '', stderr: '', timedOut: false };
  };
  return { calls, exec };
}

test('locked, idle and unavailable Wayland sessions never fall back to an XWayland window', async () => {
  for (const reply of ['null', '"gnome-shell"', '"kscreenlocker_greet"', 'invalid', '""']) {
    const f = fixture(reply);
    assert.equal(await linuxFocus(null, f.exec, WL), null);
    assert.deepEqual(
      f.calls.map((c) => c.program),
      ['/usr/bin/python3']
    );
    assert.deepEqual(JSON.parse(f.calls[0].input!), { sessionOnly: false, expected: null });
  }
  const f = fixture('null');
  assert.equal(await linuxFocus('Example', f.exec, X), null);
  assert.equal(f.calls.length, 1);
});

test('an idle session tells the watcher when to stop counting, without a window lookup', async () => {
  for (const env of [WL, X]) {
    for (const ms of [301234, 0, 299999, -1, 310000.5, '310000', null]) {
      const f = fixture(JSON.stringify({ idleMs: ms }));
      const gaps: number[] = [];
      assert.equal(await linuxFocus(null, f.exec, env, (n) => gaps.push(n)), null);
      assert.deepEqual(gaps, ms === 301234 ? [ms] : []);
      assert.equal(f.calls.length, 1);
    }
  }
});

test('a Linux sandbox or another home never probes the actual desktop', async () => {
  for (const env of [
    { NODE_TEST_CONTEXT: '1' },
    { UULI_SANDBOX: '1' },
    { UULI_SCAN_HOME: '/fixture' },
    { UULI_HOME: '/scratch' }
  ]) {
    const f = fixture();
    assert.equal(await linuxFocus(null, f.exec, { ...WL, ...env }), null);
    assert.deepEqual(f.calls, []);
  }
});

test('X11 asks only for the app by default and drops a changed window or class', async () => {
  const active = '_NET_ACTIVE_WINDOW(WINDOW): window id # 0x1a2';
  const app = 'WM_CLASS(STRING) = "demo", "Orchard Studio"';
  const name = 'Café 木 🍊 \\342 "Notes"';
  const title = '_NET_WM_NAME = ' + [...Buffer.from(name)].join(', ');
  const f = fixture('true', active, app);
  assert.equal(await linuxFocus(null, f.exec, X), 'Orchard Studio');
  assert.ok(!f.calls.some((c) => c.args.includes('_NET_WM_NAME')));
  const mismatch = fixture('true', active, app);
  assert.equal(await linuxFocus('Other', mismatch.exec, X), null);
  assert.equal(mismatch.calls.length, 3);
  for (const [again, status, want] of [
    [active, 'true', name],
    [active + '1', 'true', null],
    [active, 'null', null]
  ] as const) {
    const read = fixture('true', active, app, title, again, app, status);
    assert.equal(await linuxFocus('Orchard Studio', read.exec, X), want);
    assert.ok(read.calls.some((c) => c.args.includes('_NET_WM_NAME') && c.args.includes('8c')));
  }
  for (const malformed of ['255', '226, 128', '300', '42, , 45', '"string"', '']) {
    const read = fixture('true', active, app, '_NET_WM_NAME = ' + malformed, active, app, 'true');
    assert.equal(await linuxFocus('Orchard Studio', read.exec, X), null);
  }
});

test('Linux needs its own title consent and the name already seen', async (t) => {
  const calls: (string | null)[] = [];
  mock.module('../src/os.ts', { exports: { ...system, os: 'linux' } });
  mock.module('../src/actions/front-linux.ts', {
    exports: {
      linuxFocus: async (a: string | null) => {
        calls.push(a);
        return 'Example page';
      }
    }
  });
  t.after(() => mock.restoreAll());
  const { frontWindowTitle } = await import('../src/actions/front.ts');
  assert.equal(await frontWindowTitle({ allowedOnWindows: true }), null);
  assert.equal(await frontWindowTitle({ allowedOnWindows: false, allowedOnLinux: true }), null);
  assert.equal(await frontWindowTitle({ allowedOnWindows: false, expectedApp: 'Studio' }), null);
  assert.deepEqual(calls, []);
  assert.equal(
    await frontWindowTitle({
      allowedOnWindows: false,
      allowedOnLinux: true,
      expectedApp: 'Studio'
    }),
    'Example page'
  );
  assert.deepEqual(calls, ['Studio']);
});

test(
  'GNOME shell container does not mask an app, while competing apps and ambiguous titles stay out',
  { skip: process.platform !== 'linux' },
  async () => {
    const { execFileSync } = await import('node:child_process');
    let probe = '';
    await linuxFocus(
      null,
      async (_exe, args) => {
        probe = args[2];
        return { ok: true, code: 0, stdout: 'null', stderr: '', timedOut: false };
      },
      WL
    );
    const decision = probe.slice(
      probe.indexOf("    # GNOME's compositor"),
      probe.indexOf('request = json.load')
    );
    assert.ok(decision.length > 100);
    const cases = `import os
from types import SimpleNamespace
Atspi=SimpleNamespace(Role=SimpleNamespace(WINDOW=1,FRAME=2))
bus=interface=None
def prop(bus,obj,interface,field):return obj
def active(frame):return True
def awake():return True
def choose(found,expected=None):
${decision}
shell=('gnome-shell','shell',1)
editor=('Editor','orchard',2)
second=('Editor','pears',2)
assert choose([shell,editor])=='Editor'
assert choose([shell,editor],'Editor')=='orchard'
assert choose([editor,second])=='Editor'
assert choose([editor,second],'Editor') is None
assert choose([shell,editor,('Other','file',2)]) is None
assert choose([('gnome-shell','dialog',3),editor]) is None
os.environ['XDG_CURRENT_DESKTOP']='KDE'
assert choose([shell,editor]) is None`;
    execFileSync('/usr/bin/python3', ['-I', '-c', cases], {
      env: { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }
    });
  }
);
