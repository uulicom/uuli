// Wayland doesn't give clients the compositor's window list. Use the existing
// accessibility bus only where an app reports its active top-level frame.
// Don't turn accessibility on, walk controls or ask for window names by default.
// Launching a short-lived system Python keeps libatspi/DBus off Node's thread.
import { run } from '../exec.ts';
import { isSandboxed } from '../sandbox.ts';

const TIMEOUT = 2200;
const SESSION = String.raw`
import gi, json, os, sys
from gi.repository import GLib, Gio

def call(bus, pair, interface, method, args=None):
    # GNOME's screen-lock proxy can be session-activated. Other queries
    # must never start a reader or an inactive app on the user's behalf.
    desktop = os.getenv('XDG_CURRENT_DESKTOP','').upper().split(':')
    proxy = interface == 'org.gnome.ScreenSaver' and method == 'GetActive' and 'GNOME' in desktop
    flags = Gio.DBusCallFlags.NONE if proxy else Gio.DBusCallFlags.NO_AUTO_START
    result = bus.call_sync(*pair, interface, method, args, None,
        flags, 600 if proxy else 130, None).unpack()
    return result[0] if result else None

def prop(bus, pair, interface, field):
    return call(bus, pair, 'org.freedesktop.DBus.Properties', 'Get',
        GLib.Variant('(ss)', (interface, field)))

def awake():
    session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    # A desktop that locks at the idle threshold can report both at once.
    # Return the length of the gap without asking for a window.
    try:
        monitor = 'org.gnome.Mutter.IdleMonitor'
        idle = call(session, (monitor, '/org/gnome/Mutter/IdleMonitor/Core'),
                    monitor, 'GetIdletime')
        if idle >= 300000:
            print(json.dumps({'idleMs': idle}))
            sys.exit(0)
    except GLib.Error:
        pass
    known = False
    for name, path in [('org.gnome.ScreenSaver','/org/gnome/ScreenSaver'),
                       ('org.freedesktop.ScreenSaver','/org/freedesktop/ScreenSaver')]:
        try:
            if call(session, (name, path), name, 'GetActive'):
                return False
            known = True
        except GLib.Error:
            pass
    sid = os.getenv('XDG_SESSION_ID')
    if sid:
        try:
            system = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
            service = 'org.freedesktop.login1'
            path = call(system, (service, '/org/freedesktop/login1'), service+'.Manager',
                'GetSession', GLib.Variant('(s,)', (sid,)))
            def state(key):
                return prop(system, (service,path), service+'.Session', key)
            if not state('Active') or state('LockedHint') or state('IdleHint') or state('Remote'):
                return False
            known = True
        except GLib.Error:
            pass
    return known

def focus(expected):
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    address = os.getenv('AT_SPI_BUS_ADDRESS')
    if not address:
        session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        address = call(session, ('org.a11y.Bus','/org/a11y/bus'), 'org.a11y.Bus','GetAddress')
    if not address.startswith(('unix:path=', 'unix:abstract=')) or ';' in address:
        return None
    bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
        Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
    interface = 'org.a11y.atspi.Accessible'
    def children(obj):
        return call(bus, obj, interface, 'GetChildren')
    def active(obj):
        flags = call(bus, obj, interface, 'GetState')
        def has(state):
            return flags[int(state)//32] & (1 << (int(state)%32))
        state = Atspi.StateType
        return has(state.ACTIVE) and has(state.SHOWING) and has(state.VISIBLE) and not has(state.ICONIFIED)
    root = ('org.a11y.atspi.Registry','/org/a11y/atspi/accessible/root')
    apps = children(root)
    if len(apps) > 128:
        return None
    found = []
    for app in apps:
        try:
            frames = children(app)
            if len(frames) > 128:
                return None
            for frame in frames:
                if active(frame):
                    role = call(bus, frame, interface, 'GetRole')
                    if role not in (Atspi.Role.FRAME, Atspi.Role.WINDOW, Atspi.Role.DIALOG):
                        return None
                    found.append((app,frame,role))
        except GLib.Error:
            continue
    # GNOME's compositor can expose its own container window alongside
    # the focused application. Exclude only the shell's WINDOW role, never
    # a dialog, a lock screen, or a competing application frame.
    if len(found) > 1 and 'GNOME' in os.getenv('XDG_CURRENT_DESKTOP','').upper().split(':'):
        containers = [entry for entry in found if entry[2] == Atspi.Role.WINDOW
                      and prop(bus, entry[0], interface, 'Name') == 'gnome-shell']
        if len(containers) == 1 and any(entry[2] == Atspi.Role.FRAME for entry in found):
            found.remove(containers[0])
    if not found or any(entry[0] != found[0][0] for entry in found):
        return None
    # Several windows of one app identify the app, but never a unique title.
    if expected is not None and len(found) != 1:
        return None
    app, frame, _ = found[0]
    identity = prop(bus, app, interface, 'Name')
    if not active(frame) or not awake():
        return None
    if expected is None:
        return identity
    if expected != identity:
        return None
    title = prop(bus, frame, interface, 'Name')
    return title[:200] if active(frame) and awake() else None

request = json.load(sys.stdin)
if not awake():
    print('null')
elif request['sessionOnly']:
    print('true')
else:
    print(json.dumps(focus(request['expected'])))
`;

type Runner = typeof run;
type Env = NodeJS.ProcessEnv;

async function session(
  exec: Runner,
  sessionOnly: boolean,
  expected: string | null
): Promise<unknown> {
  const result = await exec('/usr/bin/python3', ['-I', '-c', SESSION], {
    timeoutMs: TIMEOUT,
    input: JSON.stringify({ sessionOnly, expected }),
    maxBuffer: 8192
  });
  if (!result.ok) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

const xprop = async (exec: Runner, args: string[]) => {
  const r = await exec('/usr/bin/xprop', args, { timeoutMs: 600, maxBuffer: 8192 });
  return r.ok ? r.stdout : '';
};

async function activeX11(exec: Runner) {
  const raw = await xprop(exec, ['-root', '_NET_ACTIVE_WINDOW']);
  const id = /window id # (0x[0-9a-f]+)\s*$/i.exec(raw)?.[1];
  if (!id || !Number.parseInt(id, 16)) return null;
  const props = await xprop(exec, ['-id', id, 'WM_CLASS']);
  const app = /,\s*"([^"\n]+)"\s*$/.exec(props)?.[1];
  return app ? { id, app } : null;
}

async function x11(exec: Runner, expected: string | null) {
  const win = await activeX11(exec);
  if (!win || (expected !== null && win.app !== expected)) return null;
  if (expected === null) return win.app;
  // xprop quotes non-ASCII text as octal escapes in a C locale. Ask for
  // the UTF-8 bytes so punctuation and literal backslashes stay distinct.
  const field = '_NET_WM_NAME';
  const title = await xprop(exec, ['-id', win.id, '-notype', '-f', field, '8c', field]);
  const again = await activeX11(exec);
  if (again?.id !== win.id || again.app !== expected || (await session(exec, true, null)) !== true)
    return null;
  const raw = /^_NET_WM_NAME = ([0-9, ]+)\s*$/.exec(title)?.[1];
  if (!raw) return null;
  const bytes = raw.split(',').map((s) => s.trim());
  if (bytes.some((s) => !/^\d{1,3}$/.test(s) || Number(s) > 255)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes, Number));
  } catch {
    return null;
  }
}

// The app name is read first. Only a second, explicitly allowed call with
// that exact app may ask for a title. XWayland's last X11 app is not global focus.
export async function linuxFocus(
  expected: string | null,
  exec: Runner = run,
  env: Env = process.env,
  onIdle?: (ms: number) => void
) {
  if (isSandboxed(env) || env.UULI_SCAN_HOME || (env.UULI_HOME && env.UULI_APP !== '1'))
    return null;
  if (expected !== null && !validApp(expected)) return null;
  const wayland = !!env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland';
  if (!wayland && (!env.DISPLAY || env.XDG_SESSION_TYPE !== 'x11')) return null;
  const state = await session(exec, !wayland, expected);
  if (state && typeof state === 'object' && 'idleMs' in state) {
    const ms = state.idleMs;
    if (expected === null && typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 300_000)
      onIdle?.(ms);
    return null;
  }
  const value = wayland ? state : state === true ? await x11(exec, expected) : null;
  if (typeof value !== 'string') return null;
  if (expected === null) return validApp(value) ? value : null;
  return (
    value
      .replace(/[\x00-\x1f\x7f\s]+/g, ' ')
      .trim()
      .slice(0, 200) || null
  );
}

function validApp(name: string) {
  return (
    name.length <= 120 &&
    name.trim() === name &&
    !!name &&
    !/[\x00-\x1f\x7f]/.test(name) &&
    !/^(?:gnome-shell|plasmashell|kscreenlocker_greet|gdm|xscreensaver|light-locker|loginwindow|polkit-.*|gnome-keyring.*|pinentry.*)$/i.test(
      name
    )
  );
}
