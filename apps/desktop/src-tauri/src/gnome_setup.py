"""Install only the embedded Window Ink files, for this user, on explicit request."""
import json
import os
from pathlib import Path
import signal
import stat
import sys
import tempfile


def location(base, uuid):
    folder = base / "gnome-shell" / "extensions" / uuid
    if not base.is_absolute() or folder.resolve() != folder:
        raise ValueError("unsafe extension path")
    return folder


def matches(folder, files):
    if not folder.exists():
        return False
    if not folder.is_dir() or folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o002:
        raise ValueError("not a user extension")
    ok = True
    for name, content in files.items():
        path = folder / name
        if not path.exists() and not path.is_symlink():
            ok = False
            continue
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
            raise ValueError("unsafe file")
        if info.st_mode & 0o022 or info.st_size != len(content) or path.read_bytes() != content:
            ok = False
    return ok


def install_files(folder, files):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    if matches(folder, files):
        return
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        for name, data in files.items():
            (Path(tmp) / name).write_bytes(data)
            (Path(tmp) / name).chmod(0o600)
        for name in files:
            os.replace(Path(tmp) / name, folder / name)


def running_state(info, expected, methods):
    # Replacing the files does not replace a running GNOME Shell module.
    if not methods:
        return "restart"
    return "ready" if info.get("version") == expected else "updating"


def setup(bundle, install):
    from gi.repository import Gio, GLib
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    def call(dest, path, iface, method, args=None):
        return bus.call_sync(dest, path, iface, method, args, None,
                             Gio.DBusCallFlags.NONE, 2000, None).unpack()[0]

    def prop(name):
        return call("org.gnome.Shell.Extensions", "/org/gnome/Shell/Extensions",
                    "org.freedesktop.DBus.Properties", "Get",
                    GLib.Variant("(ss)", ("org.gnome.Shell.Extensions", name)))

    if not call("org.freedesktop.DBus", "/org/freedesktop/DBus",
                "org.freedesktop.DBus", "NameHasOwner", GLib.Variant("(s)", ("org.gnome.Shell",))):
        return "unsupported"
    version = prop("ShellVersion").split(".")[0]
    meta = json.loads(bundle["metadata.json"])
    if version not in meta["shell-version"]:
        return "unsupported"
    if not prop("UserExtensionsEnabled"):
        return "blocked"
    bundle["metadata.json"] = json.dumps(meta, sort_keys=True, separators=(",", ":"))
    uuid = meta["uuid"]
    folder = location(Path(GLib.get_user_data_dir()), uuid)
    files = {name: value.encode() for name, value in bundle.items()}
    settings = Gio.Settings.new("org.gnome.shell")
    def enabled():
        return (uuid in settings.get_strv("enabled-extensions") and
                uuid not in settings.get_strv("disabled-extensions"))
    def running():
        try:
            path = "/ai/uuli/WindowInk" + ("" if uuid == "uuli-window-ink@uuli.com" else "Release")
            xml = call("org.gnome.Shell", path, "org.freedesktop.DBus.Introspectable", "Introspect")
            info = call("org.gnome.Shell.Extensions", "/org/gnome/Shell/Extensions",
                        "org.gnome.Shell.Extensions", "GetExtensionInfo",
                        GLib.Variant("(s)", (uuid,)))
            methods = all('method name="' + m + '"' in xml
                          for m in ("Front", "IncludeFront", "Mark", "Replay", "Clear"))
            return running_state(info, meta["version"], methods)
        except GLib.Error:
            return "restart"

    current = matches(folder, files)
    if not install:
        if not current:
            return "repair" if folder.exists() else "missing"
        if not enabled():
            return "disabled"
        return running()

    keys = ["disabled-extensions", "enabled-extensions"]
    if not all(settings.is_writable(key) for key in keys):
        return "blocked"
    install_files(folder, files)
    if not matches(folder, files):
        return "failed"
    for key in keys:
        entries = list(settings.get_strv(key))
        if key == "disabled-extensions" and uuid in entries:
            entries = [x for x in entries if x != uuid]
        elif key == "enabled-extensions" and uuid not in entries:
            entries.append(uuid)
        else:
            continue
        if not settings.set_strv(key, entries):
            return "blocked"
    Gio.Settings.sync()
    if not enabled():
        return "blocked"
    return running()


if __name__ == "__main__":
    signal.alarm(12)
    try:
        print(setup(json.load(sys.stdin), sys.argv[1] == "install"))
    except Exception:
        print("failed")
