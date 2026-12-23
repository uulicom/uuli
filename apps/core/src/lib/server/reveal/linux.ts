// A private Linux reveal can use the same visible counts as an AI reveal. Desktop
// entries tell us what is installed. They do not tell us which apps someone uses.
import type { Observation, RawItem } from '@uuli/contract';

const files = new Map([
  ['document', 'document'],
  ['spreadsheet', 'spreadsheet'],
  ['slides', 'presentation'],
  ['image', 'image'],
  ['design', 'design file'],
  ['video', 'video'],
  ['audio', 'audio file'],
  ['3d', '3D file'],
  ['code', 'code file'],
  ['font', 'font'],
  ['archive', 'archive']
]);
const editors = new Map([
  ['vscode', 'VS Code'],
  ['vscodium', 'VSCodium'],
  ['cursor', 'Cursor'],
  ['windsurf', 'Windsurf'],
  ['bambu', 'Bambu Studio']
]);

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

const fmt = (n: number) => n.toLocaleString('en-US');
const label = (n: number, what: string) => what + (n === 1 ? '' : 's');
const amount = (n: number, what: string) => `${fmt(n)} ${label(n, what)}`;

/** No raw names, paths, domains or workspace labels in these spoken lines or their evidence. */
export function linuxObservations(items: RawItem[]): Omit<Observation, 'id'>[] {
  const lines: Omit<Observation, 'id'>[] = [];
  const types = new Map<string, number>();
  const sites = new Set<string>();
  const installed = new Set<string>();
  let editor = '';
  let projects = 0;
  let screenshots = 0;
  for (const { source, kind, key, facts } of items) {
    if (source === 'files' && kind === 'file-type') {
      const what = files.get(String(facts?.type));
      const n = count(facts?.count);
      if (what && n) types.set(what, (types.get(what) ?? 0) + n);
    }
    if (source === 'apps' && kind === 'app-recents' && facts?.list === 'recent-project') {
      const name = editors.get(key);
      const n = count(facts.count);
      if (name && n > projects) {
        projects = n;
        editor = name;
      }
    }
    if (source === 'browser' && kind === 'domain' && count(facts?.minutes30d)) sites.add(key);
    if (source === 'screenshots' && kind === 'screenshots') screenshots = count(facts?.last30d);
    if (source === 'apps' && kind === 'app' && facts?.installed === true) installed.add(key);
  }

  const top = [...types].sort((a, b) => b[1] - a[1]).slice(0, 2);
  if (top.length) {
    const summary = top.map(([name, n]) => amount(n, name)).join(' and ');
    lines.push({
      claim: `I found ${summary} in the folders you chose.`,
      evidence: [{ source: 'files', detail: summary }],
      why: 'File types in the selected folders, counted by extension.',
      confidence: 'high',
      bucket: 'machine',
      highlights: top.flatMap(([name, n]) => [fmt(n), label(n, name)])
    });
  }
  if (editor) {
    const recent = amount(projects, 'recent project');
    lines.push({
      claim: `${editor} lists ${recent}.`,
      evidence: [{ source: 'apps', detail: `${recent} in ${editor}` }],
      why: 'Projects in the recent list, which can include older work.',
      confidence: 'high',
      bucket: 'projects',
      highlights: [editor, fmt(projects)]
    });
  }
  if (sites.size) {
    const visited = amount(sites.size, 'site');
    lines.push({
      claim: `I can see visits to at least ${visited} in the past 30 days.`,
      evidence: [{ source: 'browser', detail: `${visited} with recent visits` }],
      why: 'Distinct sites in the part of your browsing history you shared.',
      confidence: 'high',
      bucket: 'web',
      highlights: [fmt(sites.size)]
    });
  }
  if (screenshots) {
    const shots = amount(screenshots, 'screenshot');
    lines.push({
      claim: `I found ${shots} from the past 30 days.`,
      evidence: [{ source: 'screenshots', detail: `${shots} in the past 30 days` }],
      why: 'Counted by date, without looking inside the images.',
      confidence: 'high',
      bucket: 'machine',
      highlights: [fmt(screenshots)]
    });
  }
  if (installed.size) {
    const apps = amount(installed.size, 'app');
    lines.push({
      claim: `I found ${apps} installed on this computer.`,
      evidence: [{ source: 'apps', detail: `${apps} with desktop entries` }],
      why: 'Linux lists these apps without saying how often you open them.',
      confidence: 'high',
      bucket: 'tools',
      highlights: [fmt(installed.size)]
    });
  }
  return lines;
}
