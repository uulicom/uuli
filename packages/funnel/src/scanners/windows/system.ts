// System on Windows: this PC's maker and model, processor, memory, Windows version and
// language, the devices plugged in or paired, what starts at sign-in, the apps pinned
// to the taskbar, and the names of PowerShell and Git Bash aliases and functions
// (never their values, which can hold secrets). Names and counts only, the same item
// kinds the Mac's system scanner emits.
import { readFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { cloudOnly, powershellJson, redirectedFolder, userFolder } from '@uuli/platform';
import { cloudNotRead, fmt, list } from '../../util/fs.ts';
import { tokensFromName } from '../../tokens.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../../types.ts';
import { deviceType, shellSetup, type Device } from '../machine.ts';
import { deviceText, sample } from '../system.ts';
import { roaming } from './apps.ts';

/** What one PowerShell run tells about this PC. */
export interface WindowsSystemData {
  manufacturer: string;
  model: string;
  /** Bytes. */
  memory: number;
  /** "Microsoft Windows 11 Pro". */
  os: string;
  build: string;
  /** "en-US". */
  locale: string;
  /** The Documents folder, wherever the person moved it (OneDrive often does). */
  documents: string;
  bluetooth: { name: string; present: boolean }[];
  usb: string[];
  displays: string[];
  /** Value names under the registry's Run keys: what starts at sign-in. */
  run: string[];
}

// One Win32_PnPEntity query serves Bluetooth and USB. A paired Bluetooth device is the node
// whose id starts BTHENUM\DEV_ or BTHLE\DEV_; Present says whether it is connected now. USB
// devices are kept by the classes a person plugs in (cameras, audio, printers, phones),
// never hubs or controllers. Monitor names come from their EDID. Only names leave PowerShell.
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$cs = Get-CimInstance Win32_ComputerSystem
$os = Get-CimInstance Win32_OperatingSystem
$pnp = @(Get-CimInstance Win32_PnPEntity)
$bt = @($pnp | Where-Object { $_.DeviceID -like 'BTHENUM\\DEV_*' -or $_.DeviceID -like 'BTHLE\\DEV_*' } |
  ForEach-Object { @{ name = [string]$_.Name; present = [bool]$_.Present } })
$usb = @($pnp | Where-Object { $_.Present -and $_.DeviceID -like 'USB\\*' -and
  $_.PNPClass -in 'Image','Camera','MEDIA','Printer','WPD','USBDevice' } | ForEach-Object { [string]$_.Name })
$displays = @(Get-CimInstance -Namespace root/wmi WmiMonitorID |
  ForEach-Object { -join ($_.UserFriendlyName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ }) })
$run = @(foreach ($k in 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run') { (Get-Item -LiteralPath $k).GetValueNames() })
ConvertTo-Json -Compress -Depth 3 -InputObject @{
  manufacturer = [string]$cs.Manufacturer; model = [string]$cs.Model; memory = [double]$cs.TotalPhysicalMemory
  os = [string]$os.Caption; build = [string]$os.BuildNumber; locale = [string](Get-Culture).Name
  documents = [Environment]::GetFolderPath('MyDocuments', 'DoNotVerify'); bluetooth = $bt; usb = $usb; displays = $displays; run = $run }
`;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** The PowerShell answer, checked field by field; null when it is not the expected object. */
export function parseSystemData(value: unknown): WindowsSystemData | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const bluetooth = (Array.isArray(v.bluetooth) ? v.bluetooth : [])
    .filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null)
    .map((b) => ({ name: str(b.name), present: b.present === true }))
    .filter((b) => b.name);
  return {
    manufacturer: str(v.manufacturer),
    model: str(v.model),
    memory: typeof v.memory === 'number' ? v.memory : 0,
    os: str(v.os),
    build: str(v.build),
    locale: str(v.locale),
    documents: str(v.documents),
    bluetooth,
    usb: strings(v.usb),
    displays: strings(v.displays),
    run: strings(v.run)
  };
}

/** What a PC maker leaves in the model fields of a machine it did not name. */
const PLACEHOLDER =
  /to be filled|system product name|system manufacturer|default string|^none$|^n\/a$/i;

/** "Contoso" and "Contoso Ridge 14" give "Contoso Ridge 14"; placeholders give null. */
export function modelName(manufacturer: string, model: string): string | null {
  const maker = PLACEHOLDER.test(manufacturer) ? '' : manufacturer.replace(/,? inc\.?$/i, '');
  const name = PLACEHOLDER.test(model) ? '' : model;
  if (!name) return null;
  return name.toLowerCase().startsWith(maker.toLowerCase()) || !maker ? name : `${maker} ${name}`;
}

/** The devices, in the Mac's shape: Bluetooth by name and whether connected, USB, displays. */
export function windowsDevices(data: WindowsSystemData): Device[] {
  const out: Device[] = [
    ...data.bluetooth.map((b) => ({
      name: b.name,
      type: deviceType(),
      via: 'bluetooth' as const,
      connected: b.present
    })),
    ...data.usb.map((name) => ({
      name,
      type: deviceType(),
      via: 'usb' as const,
      connected: true
    })),
    ...data.displays.map((name) => ({
      name,
      type: 'display',
      via: 'display' as const,
      connected: true
    }))
  ];
  const seen = new Set<string>();
  return out.filter((d) => {
    const k = `${d.via}:${d.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Alias and function names in a PowerShell profile: `Set-Alias`, `New-Alias` (and `sal`,
 * `nal`), `function` and `filter`. The value an alias points at is never kept.
 */
export function powershellNames(text: string): { aliases: string[]; functions: string[] } {
  const aliases = new Set<string>();
  const functions = new Set<string>();
  let inComment = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (inComment) {
      if (line.includes('#>')) inComment = false;
      continue;
    }
    if (line.startsWith('<#')) {
      inComment = !line.includes('#>');
      continue;
    }
    if (line.startsWith('#')) continue;
    const fn = /^(?:function|filter)\s+(?:global:|script:|local:)?([\w.-]+)/i.exec(line);
    if (fn && !fn[1].startsWith('_')) functions.add(fn[1]);
    const tokens = line.split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, ''));
    if (!/^(set-alias|new-alias|sal|nal)$/i.test(tokens[0] ?? '')) continue;
    // The name is -Name's value, else the first word that is not a parameter or its value.
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i].toLowerCase();
      if (t === '-name') {
        if (tokens[i + 1]) aliases.add(tokens[i + 1]);
        break;
      }
      if (/^-(value|option|scope|description)$/.test(t)) i++;
      else if (!t.startsWith('-')) {
        aliases.add(tokens[i]);
        break;
      }
    }
  }
  return { aliases: [...aliases], functions: [...functions] };
}

/**
 * The profiles Windows PowerShell and PowerShell 7 run for this person, by name. Documents is
 * often inside OneDrive, so a profile kept online only is never opened (opening it downloads
 * it) and is counted in `skipped`. `checkFailed` says the cloud check itself could not run, so
 * `skipped` is every profile, unlooked at. Tests pass their own `findCloudOnly`.
 */
export async function powershellSetup(
  documents: string,
  findCloudOnly: typeof cloudOnly = cloudOnly
): Promise<{ aliases: string[]; functions: string[]; skipped: number; checkFailed: boolean }> {
  if (!documents) return { aliases: [], functions: [], skipped: 0, checkFailed: false };
  const aliases = new Set<string>();
  const functions = new Set<string>();
  const paths = ['WindowsPowerShell', 'PowerShell'].flatMap((dir) =>
    ['profile.ps1', 'Microsoft.PowerShell_profile.ps1'].map((file) => join(documents, dir, file))
  );
  const online = await findCloudOnly(paths);
  for (const path of paths)
    if (!online.has(path)) {
      const text = await readFile(path, 'utf8').catch(() => '');
      const n = powershellNames(text);
      n.aliases.forEach((x) => aliases.add(x));
      n.functions.forEach((x) => functions.add(x));
    }
  return {
    aliases: [...aliases],
    functions: [...functions],
    skipped: online.size,
    checkFailed: online.failed === true
  };
}

/** Shortcut names in a folder, without `.lnk`. */
async function shortcuts(dir: string): Promise<string[]> {
  const r = await list(dir);
  if (!r.ok) return [];
  return r.entries
    .filter((e) => e.isFile() && /\.lnk$/i.test(e.name))
    .map((e) => e.name.slice(0, -4));
}

type Read = () => Promise<unknown>;

/** Every system item on Windows. `read` is PowerShell's answer; tests pass their own. */
export async function windowsSystemItems(
  ctx: ScanContext,
  read: Read = () => powershellJson(SCRIPT, 30_000),
  findCloudOnly: typeof cloudOnly = cloudOnly
): Promise<RawItem[]> {
  const data = parseSystemData(await read());
  if (!data) throw new ScanSkipped('PowerShell did not answer');
  const items: RawItem[] = [];

  const name = modelName(data.manufacturer, data.model);
  const chip = cpus()[0]?.model.trim() || null;
  const memory = `${Math.round((data.memory || totalmem()) / 2 ** 30)} GB`;
  const what = [name, chip, `${memory} of memory`].filter(Boolean);
  items.push({
    source: 'system',
    kind: 'hardware',
    key: 'hardware',
    label: name ?? 'Computer',
    text: `This computer is a ${what.join(' with ')}.`,
    weight: 0,
    facts: { model: data.model || null, modelName: name, chip, memory },
    tokens: tokensFromName(`${name ?? ''} ${chip ?? ''}`, 3)
  });

  if (data.os) {
    const version = data.build ? `${data.os} (build ${data.build})` : data.os;
    items.push({
      source: 'system',
      kind: 'os',
      key: 'windows',
      label: data.os.replace(/^Microsoft\s+/, ''),
      text: `This computer runs ${version.replace(/^Microsoft\s+/, '')}.`,
      weight: 0,
      facts: { version: data.build || null, name: data.os }
    });
  }

  if (data.locale) {
    items.push({
      source: 'system',
      kind: 'locale',
      key: 'locale',
      label: data.locale,
      text: `This computer's language and region setting is ${data.locale}.`,
      weight: 0,
      facts: { locale: data.locale }
    });
  }

  const roam = roaming(ctx.home);
  const pinned = await shortcuts(
    join(roam, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar')
  );
  if (pinned.length > 0) {
    items.push({
      source: 'system',
      kind: 'dock',
      key: 'taskbar',
      label: 'Taskbar',
      text: `The taskbar holds ${pinned.length} pinned apps: ${pinned.join(', ')}.`,
      weight: pinned.length,
      facts: { count: pinned.length },
      tokens: [...new Set(pinned.flatMap((a) => tokensFromName(a, 3)))]
    });
  }

  // Desktop clutter only when the user picked the Desktop folder, as on the Mac. OneDrive or a
  // policy often moves the Desktop, so it is wherever Windows says it is.
  const desktop = await userFolder('desktop', { home: ctx.home });
  if (ctx.folders.includes(desktop)) {
    const r = await list(desktop);
    if (r.ok) {
      const count = r.entries.filter((e) => !e.name.startsWith('.')).length;
      items.push({
        source: 'system',
        kind: 'desktop',
        key: 'desktop-count',
        label: 'Desktop',
        text: `The Desktop holds ${fmt(count)} items.`,
        weight: count,
        facts: { count }
      });
    } else ctx.log(`Desktop not readable (${r.reason})`);
  }

  for (const d of windowsDevices(data)) {
    items.push({
      source: 'system',
      kind: 'device',
      key: `${d.via}:${d.name}`,
      label: d.name,
      text: deviceText(d),
      weight: d.connected ? 1 : 0,
      facts: { type: d.type, via: d.via, connected: d.connected },
      tokens: tokensFromName(d.name, 3)
    });
  }

  const startup = await shortcuts(
    join(roam, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  );
  for (const n of [...new Set([...data.run, ...startup])]) {
    items.push({
      source: 'system',
      kind: 'login-item',
      key: n,
      label: n,
      text: `${n} starts in the background at sign-in.`,
      weight: 1,
      tokens: tokensFromName(n, 3)
    });
  }

  // A redirected Documents folder can be on another computer, even on a fixed drive in a VM.
  const documents =
    data.documents &&
    !ctx.folders.includes(data.documents) &&
    (await redirectedFolder(data.documents, ctx.home))
      ? ''
      : data.documents;
  const ps = await powershellSetup(documents, findCloudOnly);
  if (ps.skipped > 0)
    ctx.log(cloudNotRead('PowerShell profiles', ps.skipped, { checkFailed: ps.checkFailed }));
  const hasPs = ps.aliases.length > 0 || ps.functions.length > 0;
  const shells = [
    ...(hasPs ? [{ shell: 'powershell', ...ps }] : []),
    ...(await shellSetup(ctx.home))
  ];
  for (const sh of shells) {
    items.push({
      source: 'system',
      kind: 'shell',
      key: sh.shell,
      label: `${sh.shell} shortcuts`,
      text: `Set up ${fmt(sh.aliases.length)} ${sh.shell} aliases and ${fmt(sh.functions.length)} functions: ${sample([...sh.aliases, ...sh.functions])}.`,
      weight: sh.aliases.length + sh.functions.length,
      facts: { aliases: sh.aliases.length, functions: sh.functions.length },
      tokens: [sh.shell]
    });
  }
  return items;
}

export const windowsSystemScanner: Scanner = {
  kind: 'system',
  label: 'This computer',
  reads:
    'Your computer model, processor, memory, Windows version, language, taskbar apps, the devices you pair or plug in, what starts at sign-in, and the names of your PowerShell and shell shortcuts.',
  run: (ctx) => windowsSystemItems(ctx),
  summarize(items) {
    const devices = items.filter((i) => i.kind === 'device').length;
    return `Read ${fmt(items.length)} facts about this computer, ${fmt(devices)} of them devices`;
  }
};
