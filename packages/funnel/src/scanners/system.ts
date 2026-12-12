// System: this Mac's hardware, macOS version, locale, Dock and owner's name,
// plus the devices around it, what starts at login, shell alias and function
// names, automation names and Focus modes. Names only; never Wi-Fi networks.
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { run } from '../util/exec.ts';
import { fmt, list, missedWhy, ranMissed, tildePath } from '../util/fs.ts';
import { tokensFromName } from '../tokens.ts';
import type { ScanContext, Scanner } from '../types.ts';
import { readOwnAddresses } from '../messages/read.ts';
import {
  focusModes,
  keyboardMaestro,
  launchAgents,
  parseDevices,
  raycastScripts,
  shellSetup,
  type Device
} from './machine.ts';

const out = async (file: string, args: string[]): Promise<string> => {
  const r = await run(file, args, { timeoutMs: 15_000 });
  return r.ok ? r.stdout.trim() : '';
};

/** Names from `defaults read com.apple.dock persistent-apps`, in Dock order. */
export function parseDockLabels(text: string): string[] {
  const labels: string[] = [];
  for (const m of text.matchAll(/"file-label"\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\n]+));/g)) {
    const label = (m[1] ?? m[2] ?? '').trim();
    if (label) labels.push(label.replace(/\\"/g, '"'));
  }
  return labels;
}

/** "Chip: Apple M3 Max" style lines from system_profiler. */
export function parseHardware(text: string): Record<string, string> {
  const facts: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^\s*(Model Name|Model Identifier|Chip|Processor Name|Memory):\s*(.+)$/.exec(line);
    if (m) facts[m[1]] = m[2].trim();
  }
  return facts;
}

export const systemScanner: Scanner = {
  kind: 'system',
  label: 'This Mac',
  reads:
    'Your Mac model, chip, memory, macOS version, language, Dock apps, account name, the devices you pair or plug in, what starts at login, and the names of your shell shortcuts and automations.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    const [fullName, version, model, hardware, locale, dock] = await Promise.all([
      out('/usr/bin/id', ['-F']),
      out('/usr/bin/sw_vers', ['-productVersion']),
      out('/usr/sbin/sysctl', ['-n', 'hw.model']),
      run('/usr/sbin/system_profiler', ['SPHardwareDataType'], { timeoutMs: 15_000 }),
      out('/usr/bin/defaults', ['read', '-g', 'AppleLocale']),
      out('/usr/bin/defaults', ['read', 'com.apple.dock', 'persistent-apps'])
    ]);
    const items: RawItem[] = [];

    if (fullName) {
      const first = fullName.split(/\s+/)[0];
      items.push({
        source: 'system',
        kind: 'identity',
        key: 'account-name',
        label: fullName,
        text: `This Mac's account belongs to ${fullName}.`,
        weight: 0,
        facts: { fullName, firstName: first }
      });
    }

    if (!hardware.ok) ctx.missed('Hardware', ranMissed(hardware));
    const hw = parseHardware(hardware.ok ? hardware.stdout.trim() : '');
    const chip = hw['Chip'] ?? hw['Processor Name'] ?? null;
    const memory = hw['Memory'] ?? null;
    const modelName = hw['Model Name'] ?? null;
    if (chip || memory || model || modelName) {
      const what = [modelName, chip, memory ? `${memory} of memory` : null].filter(Boolean);
      items.push({
        source: 'system',
        kind: 'hardware',
        key: 'hardware',
        label: modelName ?? model ?? 'Mac',
        text: `This Mac is a ${what.join(' with ') || model}.`,
        weight: 0,
        facts: { model: model || null, modelName, chip, memory },
        tokens: tokensFromName(`${modelName ?? ''} ${chip ?? ''}`, 3)
      });
    }

    if (version) {
      items.push({
        source: 'system',
        kind: 'os',
        key: 'macos',
        label: `macOS ${version}`,
        text: `This Mac runs macOS ${version}.`,
        weight: 0,
        facts: { version }
      });
    }

    // The user's own addresses, from their own card in Contacts: only with Messages
    // on, which is when Uuli reads Contacts at all. Which address goes with which part of their
    // life is worked out from these by the life buckets.
    if (fullName && ctx.messages !== undefined) {
      for (const a of await readOwnAddresses(ctx.home, fullName).catch(() => [])) {
        const line = [a.street, a.city, [a.region, a.postcode].filter(Boolean).join(' '), a.country]
          .filter(Boolean)
          .join(', ');
        items.push({
          source: 'system',
          kind: 'place',
          key: `card:${a.label.toLowerCase()}:${a.city.toLowerCase()}`,
          label: a.label,
          text: `Your ${a.label} address, from your own card in Contacts: ${line}.`,
          weight: 0,
          facts: {
            label: a.label,
            line,
            city: a.city,
            region: a.region,
            country: a.country,
            countryCode: a.countryCode
          }
        });
      }
    }

    if (locale) {
      items.push({
        source: 'system',
        kind: 'locale',
        key: 'locale',
        label: locale,
        text: `The Mac's language and region setting is ${locale}.`,
        weight: 0,
        facts: { locale }
      });
    }

    const dockApps = parseDockLabels(dock);
    if (dockApps.length > 0) {
      items.push({
        source: 'system',
        kind: 'dock',
        key: 'dock',
        label: 'Dock',
        text: `The Dock holds ${dockApps.length} apps: ${dockApps.join(', ')}.`,
        weight: dockApps.length,
        facts: { count: dockApps.length, first: dockApps[0] ?? null },
        tokens: [...new Set(dockApps.flatMap((a) => tokensFromName(a, 3)))]
      });
    }

    // Desktop clutter only when the user picked the Desktop folder.
    const desktop = join(ctx.home, 'Desktop');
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
      } else {
        const why = missedWhy(r.reason);
        if (why) ctx.missed(tildePath(desktop, ctx.home), why);
      }
    }

    items.push(...(await setupItems(ctx)));
    return items;
  },
  summarize(items) {
    const devices = items.filter((i) => i.kind === 'device').length;
    return `Read ${fmt(items.length)} facts about this Mac, ${fmt(devices)} of them devices`;
  }
};

export function deviceText(d: Device): string {
  if (d.via === 'display')
    return `Uses a display, ${d.name}${d.resolution ? `, at ${d.resolution}` : ''}.`;
  const how =
    d.via === 'usb'
      ? 'Plugged in over USB'
      : d.connected
        ? 'Connected over Bluetooth'
        : 'Paired over Bluetooth';
  return `${how}: ${d.name} (${d.type}).`;
}

export const sample = (names: string[], n = 25) =>
  names.length > n
    ? `${names.slice(0, n).join(', ')} and ${fmt(names.length - n)} more`
    : names.join(', ');

async function setupItems(ctx: ScanContext): Promise<RawItem[]> {
  const items: RawItem[] = [];
  const [profiler, agents, shells, km, raycast, focus] = await Promise.all([
    run(
      '/usr/sbin/system_profiler',
      ['SPBluetoothDataType', 'SPUSBDataType', 'SPDisplaysDataType', '-json'],
      {
        timeoutMs: 30_000
      }
    ),
    launchAgents(ctx.home),
    shellSetup(ctx.home),
    keyboardMaestro(ctx.home),
    raycastScripts(ctx.home),
    focusModes(ctx.home)
  ]);

  for (const d of profiler.ok ? parseDevices(profiler.stdout) : []) {
    const facts: Record<string, string | boolean> = {
      type: d.type,
      via: d.via,
      connected: d.connected
    };
    if (d.resolution) facts.resolution = d.resolution;
    items.push({
      source: 'system',
      kind: 'device',
      key: `${d.via}:${d.name}`,
      label: d.name,
      text: deviceText(d),
      weight: d.connected ? 1 : 0,
      facts,
      tokens: tokensFromName(d.name, 3)
    });
  }
  if (!profiler.ok) ctx.missed('Devices', ranMissed(profiler));

  for (const name of agents) {
    items.push({
      source: 'system',
      kind: 'login-item',
      key: name,
      label: name,
      text: `${name} starts in the background at login.`,
      weight: 1,
      tokens: tokensFromName(name, 3)
    });
  }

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

  if (km) {
    items.push({
      source: 'system',
      kind: 'automation',
      key: 'keyboard-maestro',
      label: 'Keyboard Maestro',
      text: `Keeps ${fmt(km.macros)} Keyboard Maestro macros in ${fmt(km.groups.length)} groups: ${sample(km.groups)}.`,
      weight: km.macros,
      facts: { groups: km.groups.length, macros: km.macros },
      tokens: ['keyboard', 'maestro']
    });
  }
  if (raycast.length) {
    items.push({
      source: 'system',
      kind: 'automation',
      key: 'raycast',
      label: 'Raycast scripts',
      text: `Wrote ${fmt(raycast.length)} Raycast script commands: ${sample(raycast)}.`,
      weight: raycast.length,
      facts: { scripts: raycast.length },
      tokens: ['raycast']
    });
  }

  if (focus.names.length) {
    items.push({
      source: 'system',
      kind: 'focus-modes',
      key: 'focus-modes',
      label: 'Focus modes',
      text: `Set up ${fmt(focus.names.length)} Focus modes: ${sample(focus.names)}.`,
      weight: focus.names.length,
      facts: { count: focus.names.length }
    });
  } else if (focus.denied)
    ctx.log('Focus modes skipped (macOS guards them; needs Full Disk Access)');
  return items;
}
