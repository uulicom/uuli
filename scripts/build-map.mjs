#!/usr/bin/env node
// Updates a live map in ~/Downloads by rewriting its status file. The page reads that file every
// two seconds. The build map (Uuli-Build-Map.html) by default; `--map sessions` is the map of
// learning from AI sessions (Uuli-Sessions-Map.html, 2026-11-27).
//
// Usage, any mix, in order:
//   node scripts/build-map.mjs node f.scan=building phase p5=building now "Scanning apps" log "Started the scanners"
//   node scripts/build-map.mjs --map sessions node new.reader=done
//   node scripts/build-map.mjs reset
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dir = join(homedir(), 'Downloads');
const MAPS = { build: 'Uuli-Build-Map', sessions: 'Uuli-Sessions-Map' };
let args = process.argv.slice(2);
let map = 'build';
if (args[0] === '--map') {
  map = args[1];
  args = args.slice(2);
}
if (!(map in MAPS)) throw new Error(`unknown map "${map}"`);
const jsonPath = join(dir, `.${MAPS[map]}.status.json`);
const jsPath = join(dir, `${MAPS[map]}.status.js`);
const STATES = new Set(['planned', 'building', 'done', 'later', 'blocked']);

const fresh = () => ({ diagramVersion: 1, updated: null, now: '', nodes: {}, phases: {}, log: [] });
let s = existsSync(jsonPath) ? JSON.parse(readFileSync(jsonPath, 'utf8')) : fresh();

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === 'reset') s = fresh();
  else if (a === 'node' || a === 'phase') {
    const [id, st] = String(args[++i]).split('=');
    if (!STATES.has(st)) throw new Error(`unknown state "${st}" for ${id}`);
    s[a === 'node' ? 'nodes' : 'phases'][id] = st;
  } else if (a === 'now') s.now = args[++i];
  else if (a === 'log') s.log.push({ t: new Date().toISOString(), text: args[++i] });
  else if (a === 'version') s.diagramVersion = Number(args[++i]);
  else if (a === 'note') {
    const [id, ...rest] = String(args[++i]).split('=');
    s.notes = { ...s.notes, [id]: rest.join('=') };
  } else throw new Error(`unknown argument "${a}"`);
}
s.updated = new Date().toISOString();
s.log = s.log.slice(-200);

const write = (path, text) => {
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
};
write(jsonPath, JSON.stringify(s, null, 2));
write(jsPath, `window.__uuliStatus && window.__uuliStatus(${JSON.stringify(s)});\n`);
