// How this Mac is set up, by name only: the devices paired or plugged in,
// what starts at login, the names of the user's shell aliases and functions
// (never their values, which can hold secrets), Keyboard Maestro macro groups,
// Raycast script command names and Focus mode names. Never Wi-Fi networks.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exists, list } from '../util/fs.ts';
import { isDict, readPlist, type PlistValue } from '../util/plist.ts';
import { splitExt } from '../tokens.ts';

export interface Device {
  name: string;
  type: string;
  via: 'bluetooth' | 'usb' | 'display';
  connected: boolean;
  /** Displays only: "3840 x 2160". */
  resolution?: string;
}

/**
 * A device's type as the system reports it, never guessed from its name: Bluetooth's own minor
 * type ("headphones", "keyboard"), else "device".
 */
export function deviceType(minorType?: string): string {
  return (minorType ?? '').trim().toLowerCase() || 'device';
}

/** USB parts every Mac has, which say nothing about the user. */
const INTERNAL_USB = /hub|root|t2|bridge|controller|apple internal|built-in|bus|billboard/i;

type Json = Record<string, unknown>;
const asArray = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** Devices from `system_profiler SPBluetoothDataType SPUSBDataType SPDisplaysDataType -json`. */
export function parseDevices(json: string): Device[] {
  let j: Json;
  try {
    j = JSON.parse(json) as Json;
  } catch {
    return [];
  }
  const out: Device[] = [];
  for (const bt of asArray(j.SPBluetoothDataType)) {
    for (const [key, connected] of [
      ['device_connected', true],
      ['device_not_connected', false]
    ] as const) {
      for (const entry of asArray(bt[key])) {
        for (const [name, info] of Object.entries(entry)) {
          const minor = (info as Json | null)?.device_minorType;
          out.push({
            name,
            type: deviceType(typeof minor === 'string' ? minor : undefined),
            via: 'bluetooth',
            connected
          });
        }
      }
    }
  }
  const walkUsb = (items: Json[]) => {
    for (const it of items) {
      const name = typeof it._name === 'string' ? it._name : '';
      if (name && !INTERNAL_USB.test(name))
        out.push({ name, type: deviceType(), via: 'usb', connected: true });
      walkUsb(asArray(it._items));
    }
  };
  walkUsb(asArray(j.SPUSBDataType));
  for (const gpu of asArray(j.SPDisplaysDataType)) {
    for (const d of asArray(gpu.spdisplays_ndrvs)) {
      const name = typeof d._name === 'string' ? d._name : 'Display';
      const pixels = String(d._spdisplays_pixels ?? d.spdisplays_pixelresolution ?? '').trim();
      const m = /(\d{3,5})\s*x\s*(\d{3,5})/.exec(pixels);
      out.push({
        name,
        type: 'display',
        via: 'display',
        connected: true,
        resolution: m ? `${m[1]} x ${m[2]}` : undefined
      });
    }
  }
  const seen = new Set<string>();
  return out.filter((d) => {
    const k = `${d.via}:${d.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Reverse-DNS parts that are not a vendor or app name. */
const LAUNCH_NOISE = new Set([
  'com',
  'org',
  'net',
  'io',
  'co',
  'app',
  'apps',
  'me',
  'dev',
  'local',
  'user',
  'agent',
  'launchagent',
  'helper',
  'daemon',
  'plist',
  'updater',
  'update',
  'service',
  'login',
  'loginitem',
  'startup',
  'mxcl',
  'homebrew'
]);

/**
 * A readable name for a launch agent file: "com.docker.helper.plist" gives
 * "docker", "homebrew.mxcl.postgresql@16.plist" gives "postgresql".
 */
export function launchAgentName(file: string): string | null {
  const stem = file.replace(/\.plist$/i, '');
  if (stem.startsWith('homebrew.mxcl.'))
    return stem.slice('homebrew.mxcl.'.length).replace(/@.*$/, '');
  const parts = stem.split('.').filter((p) => p && !LAUNCH_NOISE.has(p.toLowerCase()));
  if (parts.length === 0) return null;
  // Apple's own agents are the system, not the user.
  if (stem.startsWith('com.apple.')) return null;
  return parts[0];
}

export async function launchAgents(home: string): Promise<string[]> {
  const names = new Set<string>();
  for (const dir of [join(home, 'Library', 'LaunchAgents'), '/Library/LaunchAgents']) {
    const r = await list(dir);
    if (!r.ok) continue;
    for (const e of r.entries) {
      if (!e.name.endsWith('.plist')) continue;
      const n = launchAgentName(e.name);
      if (n) names.add(n);
    }
  }
  return [...names];
}

/** Alias and function names in a zsh or bash file. The values after "=" are never kept. */
export function shellNames(text: string): { aliases: string[]; functions: string[] } {
  const aliases = new Set<string>();
  const functions = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    for (const m of line.matchAll(/(?:^|[;&|]\s*)alias\s+(?:-[a-zA-Z]+\s+)*([^\s=]+)=/g))
      aliases.add(m[1].replace(/^['"]|['"]$/g, ''));
    const fn =
      /^function\s+([A-Za-z_][\w:.-]*)\s*(?:\(\s*\))?\s*\{?/.exec(line) ??
      /^([A-Za-z_][\w:.-]*)\s*\(\s*\)\s*\{?/.exec(line);
    if (fn && !fn[1].startsWith('_')) functions.add(fn[1]);
  }
  return { aliases: [...aliases], functions: [...functions] };
}

/** Fish: `alias name ...`, `abbr -a name ...` and `function name`. */
export function fishNames(text: string): { aliases: string[]; functions: string[] } {
  const aliases = new Set<string>();
  const functions = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const a = /^(?:alias|abbr\s+(?:-a|--add))\s+([^\s=]+)/.exec(line);
    if (a) aliases.add(a[1]);
    const f = /^function\s+([^\s;]+)/.exec(line);
    if (f && !f[1].startsWith('_')) functions.add(f[1]);
  }
  return { aliases: [...aliases], functions: [...functions] };
}

export async function shellSetup(
  home: string
): Promise<{ shell: string; aliases: string[]; functions: string[] }[]> {
  const out: { shell: string; aliases: string[]; functions: string[] }[] = [];
  const posix: [string, string[]][] = [
    ['zsh', ['.zshrc', '.zprofile', '.zshenv']],
    ['bash', ['.bashrc', '.bash_profile', '.profile']]
  ];
  for (const [shell, files] of posix) {
    const a = new Set<string>();
    const f = new Set<string>();
    for (const file of files) {
      const text = await readFile(join(home, file), 'utf8').catch(() => '');
      const n = shellNames(text);
      n.aliases.forEach((x) => a.add(x));
      n.functions.forEach((x) => f.add(x));
    }
    if (a.size || f.size) out.push({ shell, aliases: [...a], functions: [...f] });
  }
  const fishDir = join(home, '.config', 'fish');
  if (await exists(fishDir)) {
    const n = fishNames(await readFile(join(fishDir, 'config.fish'), 'utf8').catch(() => ''));
    const fns = await list(join(fishDir, 'functions'));
    if (fns.ok)
      for (const e of fns.entries)
        if (e.name.endsWith('.fish') && !e.name.startsWith('_'))
          n.functions.push(e.name.slice(0, -5));
    if (n.aliases.length || n.functions.length)
      out.push({
        shell: 'fish',
        aliases: [...new Set(n.aliases)],
        functions: [...new Set(n.functions)]
      });
  }
  return out;
}

/** Macro group names from Keyboard Maestro's macros plist. */
export function kmGroupNames(plist: PlistValue): { groups: string[]; macros: number } {
  if (!isDict(plist) || !Array.isArray(plist.MacroGroups)) return { groups: [], macros: 0 };
  const groups: string[] = [];
  let macros = 0;
  for (const g of plist.MacroGroups) {
    if (!isDict(g)) continue;
    if (typeof g.Name === 'string') groups.push(g.Name);
    if (Array.isArray(g.Macros)) macros += g.Macros.length;
  }
  return { groups, macros };
}

export async function keyboardMaestro(
  home: string
): Promise<{ groups: string[]; macros: number } | null> {
  const path = join(
    home,
    'Library',
    'Application Support',
    'Keyboard Maestro',
    'Keyboard Maestro Macros.plist'
  );
  if (!(await exists(path))) return null;
  const r = kmGroupNames(await readPlist(path));
  return r.groups.length ? r : null;
}

/** Raycast script commands live in folders the user chose; these are the usual ones. */
export async function raycastScripts(home: string): Promise<string[]> {
  const names = new Set<string>();
  for (const dir of [
    join(home, '.config', 'raycast', 'scripts'),
    join(home, 'raycast-scripts'),
    join(home, '.raycast', 'scripts')
  ]) {
    const r = await list(dir);
    if (!r.ok) continue;
    for (const e of r.entries)
      if (e.isFile() && !e.name.startsWith('.')) names.add(splitExt(e.name).stem);
  }
  return [...names];
}

/** Focus mode names from macOS's Do Not Disturb store. */
export function focusNames(json: string): string[] {
  try {
    const j = JSON.parse(json) as Json;
    const names = new Set<string>();
    for (const d of asArray(j.data)) {
      const configs = d.modeConfigurations;
      if (!configs || typeof configs !== 'object') continue;
      for (const c of Object.values(configs as Json)) {
        const mode = (c as Json | null)?.mode as Json | undefined;
        if (mode && typeof mode.name === 'string' && mode.name.trim()) names.add(mode.name.trim());
      }
    }
    return [...names];
  } catch {
    return [];
  }
}

/** macOS guards this store; a refusal is a quiet skip. */
export async function focusModes(home: string): Promise<{ names: string[]; denied: boolean }> {
  try {
    const text = await readFile(
      join(home, 'Library', 'DoNotDisturb', 'DB', 'ModeConfigurations.json'),
      'utf8'
    );
    return { names: focusNames(text), denied: false };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { names: [], denied: code === 'EPERM' || code === 'EACCES' };
  }
}
