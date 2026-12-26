// Optional GNOME Shell integration. No file outputs, clipboard,
// global keybinding, arbitrary capture commands, or unfiltered stage capture.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { monitorTiles, unchangedFront, splitInk, replayStack, stackChanged } from './geometry.js';
import { paintAnswer, paintInk } from './paint.js';

const xml = `<node><interface name="ai.uuli.WindowInk">
 <method name="Front"><arg direction="out" type="s"/></method>
 <method name="IncludeFront"><arg direction="in" type="s"/><arg direction="out" type="s"/><arg direction="out" type="aay"/></method>
 <method name="Mark"><arg direction="out" type="s"/><arg direction="out" type="aay"/></method>
 <method name="Replay"><arg direction="in" type="s"/><arg direction="in" type="s"/></method>
 <method name="Clear"/>
</interface></node>`;

function authorized(invocation, uuid) {
  const bus = invocation.get_connection();
  const [pid] = bus
    .call_sync(
      'org.freedesktop.DBus',
      '/org/freedesktop/DBus',
      'org.freedesktop.DBus',
      'GetConnectionUnixProcessID',
      new GLib.Variant('(s)', [invocation.get_sender()]),
      new GLib.VariantType('(u)'),
      Gio.DBusCallFlags.NONE,
      1000,
      null
    )
    .deepUnpack();
  const exe = GLib.file_read_link('/proc/' + pid + '/exe');
  if (uuid === 'window-ink@uuli.com') {
    if (exe !== '/usr/bin/uuli') throw Error('Installed Uuli only');
    const info = Gio.File.new_for_path(exe).query_info(
      'unix::uid,unix::mode',
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      null
    );
    if (
      info.get_attribute_uint32('unix::uid') !== 0 ||
      info.get_attribute_uint32('unix::mode') & 0o022
    )
      throw Error('Untrusted installation');
    return pid;
  }
  if (uuid !== 'uuli-window-ink@uuli.com') throw Error('Invalid extension');
  const root = GLib.get_home_dir() + '/.uuli-dev-all/bin/';
  if (!exe.startsWith(root) || !/^([a-f0-9]{8}-[a-f0-9]{10})\/uuli$/.test(exe.slice(root.length)))
    throw Error('Dev only');
  return pid;
}

function refuse(invocation) {
  invocation.return_dbus_error('ai.uuli.WindowInk.Unavailable', 'Drawing unavailable or cancelled');
}

const excluded =
  /password|keepass|bitwarden|dashlane|lastpass|keychain|credential|keyring|enpass|proton.?pass|authenticator|settings|control.?cent(er|re)|seahorse|vaultwarden|nordpass|kwallet|uuli/i;

function stack(pid) {
  if (Main.sessionMode.isLocked || Main.sessionMode.isGreeter || Main.overview.visible)
    throw Error('Desktop unavailable');
  const windows = global
    .get_window_actors()
    .filter((a) => a.visible && a.metaWindow?.showing_on_its_workspace())
    .map((a) => a.metaWindow);
  return global.display
    .sort_windows_by_stacking(windows)
    .reverse()
    .map((w) => {
      const { x, y, width, height } = w.get_frame_rect();
      const owner = w.get_pid();
      const title = w.get_title() ?? '';
      let program = '';
      if (owner > 0) {
        try {
          program = GLib.path_get_basename(GLib.file_read_link('/proc/' + owner + '/exe'));
        } catch {
          /* Unverified windows block hits. */
        }
      }
      const blocked =
        !program ||
        !title ||
        pid === owner ||
        w.get_window_type() !== Meta.WindowType.NORMAL ||
        excluded.test([program, title, w.get_wm_class(), w.get_gtk_application_id()].join(' '));
      const actor = w.get_compositor_private();
      const bounds = [actor.x, actor.y, actor.width, actor.height];
      const identity = JSON.stringify([
        w.get_stable_sequence(),
        owner,
        program,
        title,
        x,
        y,
        width,
        height,
        bounds,
        blocked
      ]);
      return {
        x,
        y,
        width,
        height,
        owner,
        program,
        actor,
        identity,
        blocked,
        desktop: w.get_window_type() === Meta.WindowType.DESKTOP,
        hud: title === 'Uuli HUD'
      };
    });
}

function check(session) {
  const fresh = stack(session.pid);
  if (session.screen) {
    const current = Main.layoutManager.monitors[session.screen.index];
    if (
      !current ||
      ['x', 'y', 'width', 'height'].some((k) => current[k] !== session.screen[k]) ||
      global.workspace_manager.get_active_workspace() !== session.workspace ||
      stackChanged(session.pinned, screenWindows(fresh, session.pid, session.screen))
    )
      throw Error('Screen changed');
    session.replayWindows = fresh.filter((w) => w.hud && w.owner === session.pid);
    return;
  }
  if (session.front)
    unchangedFront(
      session.front,
      fresh,
      global.display.focus_window?.get_compositor_private(),
      session.pid
    );
  if (session.request) {
    if (stackChanged(session.windows, fresh)) throw Error('Window changed');
    return;
  }
  const next = replayStack(session.selected, fresh);
  const changed = stackChanged(session.replayWindows, next);
  session.replayWindows = next;
  if (changed) session.layer?.queue_repaint();
}

async function readActor(target) {
  const { actor } = target;
  if (
    !actor?.visible ||
    actor.width < 16 ||
    actor.height < 16 ||
    actor.width * actor.height > 16777216
  )
    throw Error('Invalid size');
  // Paint the selected individual actor, including its obscured content.
  const content = actor.paint_to_content(null);
  const texture = content.get_texture();
  if (texture.get_width() * texture.get_height() > 16777216) throw Error('Window too large');
  const stream = Gio.MemoryOutputStream.new_resizable();
  const source = await Shell.Screenshot.composite_to_stream(
    texture,
    0,
    0,
    -1,
    -1,
    1,
    null,
    0,
    0,
    1,
    stream
  );
  stream.close(null);
  return source;
}

function screenWindows(windows, pid, m) {
  return windows.filter(
    (w) =>
      !(w.owner === pid && w.hud) &&
      w.x < m.x + m.width &&
      w.y < m.y + m.height &&
      w.x + w.width > m.x &&
      w.y + w.height > m.y
  );
}

async function monitorPicture(s) {
  const m = s.screen;
  const tiles = monitorTiles(m, s.pinned);
  const scale = Math.min(1, 1152 / Math.max(m.width, m.height));
  const width = Math.floor(m.width * scale),
    height = Math.floor(m.height * scale);
  if (width < 16 || height < 16) throw Error('Invalid screen');
  const pixels = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, width, height);
  pixels.fill(0xffffffff);
  const visible = [];
  for (const [target, regions] of tiles) {
    check(s);
    const source = await readActor(target);
    check(s);
    const a = target.actor;
    for (const r of regions) {
      // Round inward, and crop before resampling so edge interpolation
      // can't pick up a pixel behind a protected window.
      const left = Math.max(r.x, a.x),
        top = Math.max(r.y, a.y);
      const right = Math.min(r.x + r.width, a.x + a.width),
        bottom = Math.min(r.y + r.height, a.y + a.height);
      const x = Math.ceil(((left - m.x) * width) / m.width),
        y = Math.ceil(((top - m.y) * height) / m.height);
      const w = Math.floor(((right - m.x) * width) / m.width) - x,
        h = Math.floor(((bottom - m.y) * height) / m.height) - y;
      const sx = Math.ceil(((left - a.x) * source.width) / a.width),
        sy = Math.ceil(((top - a.y) * source.height) / a.height);
      const sw = Math.floor(((right - a.x) * source.width) / a.width) - sx,
        sh = Math.floor(((bottom - a.y) * source.height) / a.height) - sy;
      if (Math.min(w, h, sw, sh) < 1) continue;
      const crop = source.new_subpixbuf(sx, sy, sw, sh);
      crop.composite(pixels, x, y, w, h, x, y, w / sw, h / sh, GdkPixbuf.InterpType.BILINEAR, 255);
      visible.push(r);
    }
  }
  const [first] = tiles.keys();
  return {
    pixels: pixels.get_pixels(),
    data: {
      key: GLib.uuid_string_random(),
      app: first.program,
      pid: first.owner,
      width,
      height,
      marks: []
    },
    visible
  };
}

async function picture(target, paths) {
  const { actor } = target;
  const source = await readActor(target);
  const scale = Math.min(1, 1152 / Math.max(source.width, source.height));
  const small = source.scale_simple(
    Math.round(source.width * scale),
    Math.round(source.height * scale),
    GdkPixbuf.InterpType.BILINEAR
  );
  const pixels = small.has_alpha ? small : small.add_alpha(false, 0, 0, 0);
  const { width, height } = pixels;
  if (width < 16 || height < 16 || pixels.rowstride !== width * 4) throw Error('Invalid frame');
  const marks = paths.map((path) =>
    path.map(([x, y]) => [
      ((x - actor.x) * width) / actor.width,
      ((y - actor.y) * height) / actor.height
    ])
  );
  return {
    pixels: pixels.get_pixels(),
    data: {
      key: GLib.uuid_string_random(),
      app: target.program,
      pid: target.owner,
      width,
      height,
      marks
    }
  };
}

export default class UuliInk extends Extension {
  enable() {
    this._api = Gio.DBusExportedObject.wrapJSObject(xml, this);
    this._api.export(
      Gio.DBus.session,
      this.uuid === 'window-ink@uuli.com' ? '/ai/uuli/WindowInkRelease' : '/ai/uuli/WindowInk'
    );
  }

  disable() {
    this._api.unexport();
    this._api = null;
    this._clear();
  }

  _endDrawing(s) {
    if (s.grab) Main.popModal(s.grab);
    s.grab = null;
    s.prompt?.destroy();
    s.prompt = null;
    s.layer?.destroy();
    s.layer = null;
  }

  _clear() {
    const s = this._session;
    if (!s) return;
    this._session = null;
    if (s.timer) GLib.Source.remove(s.timer);
    if (s.listener) global.stage.disconnect(s.listener);
    if (s.focusListener) global.display.disconnect(s.focusListener);
    this._endDrawing(s);
    if (s.request) refuse(s.request);
  }

  _expire(s, ms) {
    if (s.timer) GLib.Source.remove(s.timer);
    s.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      s.timer = 0;
      if (this._session === s) this._clear();
      return GLib.SOURCE_REMOVE;
    });
  }

  _layer(s, modal) {
    s.layer = new St.DrawingArea({
      reactive: modal,
      can_focus: modal,
      width: global.stage.width,
      height: global.stage.height
    });
    Main.uiGroup.add_child(s.layer);
    s.layer.connect('repaint', (area) => {
      const ctx = area.get_context();
      try {
        if (modal) paintInk(ctx, s.paths);
        else
          for (const row of s.selected.values())
            if (row.shapes) paintAnswer(ctx, row, s.replayWindows);
      } finally {
        ctx.$dispose();
      }
    });
  }

  // This only reserves a target. Neither a title nor any pixels leave Shell.
  FrontAsync(_args, request) {
    let session;
    try {
      const pid = authorized(request, this.uuid);
      if (this._session?.request) throw Error('Busy');
      this._clear();
      const windows = stack(pid);
      const focus = global.display.focus_window?.get_compositor_private();
      const active = windows.find((w) => w.actor === focus);
      // A protected foreground app must not cause a broader capture.
      const fallback = !focus || active?.desktop || active?.owner === pid;
      let screen, pinned;
      if (fallback) {
        const index = global.display.get_current_monitor();
        const { x, y, width, height } = Main.layoutManager.monitors[index];
        screen = { index, x, y, width, height };
        pinned = screenWindows(windows, pid, screen);
        monitorTiles(screen, pinned);
      } else if (!active || active.blocked) throw Error('Unavailable');
      const front = screen ? { ...screen, actor: screen } : active;
      session = {
        pid,
        front,
        screen,
        pinned,
        workspace: global.workspace_manager.get_active_workspace(),
        sender: request.get_sender(),
        token: (screen ? 'screen:' : '') + GLib.uuid_string_random(),
        selected: new Map()
      };
      this._session = session;
      // A switch to another app invalidates the request even if the user
      // comes back before submitting. Ignore transient null focus until submit.
      session.focusListener = global.display.connect('notify::focus-window', () => {
        const w = global.display.focus_window;
        if (!w || this._session !== session) return;
        if (
          w.get_compositor_private() !== focus &&
          !(w.get_pid() === pid && w.get_title() === 'Uuli HUD')
        )
          this._clear();
      });
      this._expire(session, 300000);
      request.return_value(new GLib.Variant('(s)', [session.token]));
    } catch {
      if (session && session === this._session) this._clear();
      refuse(request);
    }
  }

  IncludeFrontAsync([token], request) {
    const s = this._session;
    try {
      if (
        !s?.front ||
        !s.token ||
        s.token !== token ||
        s.sender !== request.get_sender() ||
        authorized(request, this.uuid) !== s.pid
      )
        throw Error('Unknown foreground request');
      s.token = null;
    } catch {
      refuse(request);
      return;
    }
    s.request = request;
    try {
      s.windows = stack(s.pid);
      const target = s.screen
        ? s.front
        : unchangedFront(
            s.front,
            s.windows,
            global.display.focus_window?.get_compositor_private(),
            s.pid
          );
      this._expire(s, 10000);
      this._finish(s, new Map([[target, []]]));
    } catch {
      this._clear();
    }
  }

  MarkAsync(_args, request) {
    let pid;
    try {
      pid = authorized(request, this.uuid);
    } catch {
      refuse(request);
      return;
    }
    if (this._session?.request) {
      refuse(request);
      return;
    }
    this._clear();
    const s = { pid, request, sender: request.get_sender(), paths: [], selected: new Map() };
    this._session = s;
    try {
      s.windows = stack(pid);
      this._layer(s, true);
      const prompt = new St.Label({
        text: 'Uuli   ·   Draw on up to 6 windows   ·   Enter to include whole windows, even covered areas   ·   Esc to cancel',
        style:
          'background-color: #201c2d; color: white; border-radius: 16px; padding: 10px 18px; font-size: 14px;'
      });
      s.prompt = prompt;
      Main.uiGroup.add_child(prompt);
      const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
      prompt.set_position(
        monitor.x + (monitor.width - prompt.get_preferred_width(-1)[1]) / 2,
        monitor.y + 48
      );
      s.grab = Main.pushModal(s.layer, { actionMode: Shell.ActionMode.SYSTEM_MODAL });
      // Mutter 51 replaced per-seat grab state with revocable grabs.
      const activeGrab =
        typeof s.grab.get_seat_state === 'function'
          ? s.grab.get_seat_state() === Clutter.GrabState.ALL
          : s.grab.is_revoked() === false;
      if (!activeGrab) throw Error('No grab');
      s.layer.grab_key_focus();
      this._expire(s, 90000);
      let active = null;
      s.layer.connect('button-press-event', (_, event) => {
        if (event.get_button() === 1 && s.paths.length < 32) {
          active = [event.get_coords()];
          s.paths.push(active);
          s.prompt.hide();
          s.layer.queue_repaint();
        }
        return Clutter.EVENT_STOP;
      });
      s.layer.connect('motion-event', (_, event) => {
        if (active && active.length < 1024) {
          active.push(event.get_coords());
          s.layer.queue_repaint();
        }
        return Clutter.EVENT_STOP;
      });
      s.layer.connect('button-release-event', (_, event) => {
        if (active && active.length < 1024) active.push(event.get_coords());
        active = null;
        s.layer.queue_repaint();
        return Clutter.EVENT_STOP;
      });
      s.layer.connect('key-press-event', (_, event) => {
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) this._clear();
        else if (key === Clutter.KEY_BackSpace) {
          active = null;
          s.paths.pop();
          s.layer.queue_repaint();
        } else if (
          !active &&
          s.paths.length &&
          [Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key)
        )
          this._finish(s);
        return Clutter.EVENT_STOP;
      });
    } catch {
      this._clear();
    }
  }

  async _finish(s, frontHit) {
    try {
      this._endDrawing(s);
      check(s);
      const hits = frontHit ?? splitInk(s.windows, s.paths);
      const rows = [],
        frames = [];
      for (const [target, paths] of hits) {
        check(s);
        const { pixels, data, visible } = s.screen
          ? await monitorPicture(s)
          : await picture(target, paths);
        if (s !== this._session) return;
        rows.push(data);
        frames.push(pixels);
        s.selected.set(data.key, { target, visible, width: data.width, height: data.height });
      }
      check(s);
      if (authorized(s.request, this.uuid) !== s.pid) throw Error('Expired caller');
      s.request.return_value(new GLib.Variant('(saay)', [JSON.stringify(rows), frames]));
      s.request = null;
      s.windows = null;
      this._expire(s, 120000);
    } catch {
      if (this._session === s) this._clear();
    }
  }

  ReplayAsync([key, data], request) {
    const s = this._session;
    try {
      if (
        !s ||
        s.request ||
        s.sender !== request.get_sender() ||
        authorized(request, this.uuid) !== s.pid ||
        !s.selected.has(key) ||
        data.length > 655360
      )
        throw Error('Unknown drawing');
      check(s);
      const shapes = JSON.parse(data);
      if (!Array.isArray(shapes) || shapes.length > 64) throw Error('Invalid answer');
      s.selected.get(key).shapes = shapes;
      if (!s.layer) {
        this._layer(s, false);
        s.listener = global.stage.connect('captured-event', (_, e) => {
          if (
            [
              Clutter.EventType.BUTTON_PRESS,
              Clutter.EventType.SCROLL,
              Clutter.EventType.KEY_PRESS
            ].includes(e.type())
          )
            this._clear();
          return Clutter.EVENT_PROPAGATE;
        });
        if (s.timer) GLib.Source.remove(s.timer);
        const end = GLib.get_monotonic_time() + 30000000;
        s.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
          try {
            if (GLib.get_monotonic_time() < end) {
              check(s);
              return GLib.SOURCE_CONTINUE;
            }
          } catch {
            /* Hide stale answers. */
          }
          s.timer = 0;
          if (this._session === s) this._clear();
          return GLib.SOURCE_REMOVE;
        });
      }
      s.layer.queue_repaint();
      request.return_value(null);
    } catch {
      refuse(request);
    }
  }

  ClearAsync(_args, request) {
    try {
      authorized(request, this.uuid);
      if (this._session?.sender === request.get_sender()) this._clear();
      request.return_value(null);
    } catch {
      refuse(request);
    }
  }
}
