// A provider's icon, taken from this computer, never shipped: on the Mac its app icon, else the
// site icon a browser saved, else nothing (the page draws a letter). On Windows only the site icon
// (Store apps hide theirs in a protected folder). On Linux always the letter.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentCli } from '@uuli/contract';
import { BROWSERS, chromiumProfiles } from '@uuli/funnel';
import { available, os, queryText, run as runFile, withCopy } from '@uuli/platform';
import { NO_HOME, readHome } from './homes.ts';

const APPS: Record<AgentCli, string[]> = {
  grok: ['/Applications/Grok.app'],
  claude: ['/Applications/Claude.app'],
  codex: ['/Applications/Codex.app', '/Applications/ChatGPT.app'],
  acp: [],
  agy: ['/Applications/Antigravity.app'],
  lmstudio: ['/Applications/LM Studio.app'],
  ollama: ['/Applications/Ollama.app']
};
const SITES: Record<AgentCli, string[]> = {
  grok: ['grok.com', 'x.ai'],
  claude: ['claude.ai', 'anthropic.com'],
  codex: ['chatgpt.com', 'openai.com'],
  acp: [],
  agy: ['antigravity.google', 'google.com'],
  lmstudio: ['lmstudio.ai'],
  ollama: ['ollama.com']
};

/** The site icon database of each Chromium browser's default profile, in `BROWSERS` order. */
export function faviconFiles(home: string): string[] {
  return BROWSERS.flatMap((b) =>
    b.chromium ? [join(home, b.chromium, 'Default', 'Favicons')] : []
  );
}

const cache = new Map<AgentCli, Buffer | null>();

// Through the platform's runner, which never starts a Mac path on Windows.
async function run(cmd: string, args: string[]): Promise<string | null> {
  const r = await runFile(cmd, args, {
    timeoutMs: 5000,
    maxBuffer: 4 * 1024 * 1024,
    killSignal: 'SIGTERM'
  });
  return r.ok ? r.stdout : null;
}

async function fromApp(cli: AgentCli, scratch: string): Promise<Buffer | null> {
  for (const app of APPS[cli]) {
    if (!existsSync(app)) continue;
    const name = await run('/usr/bin/defaults', [
      'read',
      join(app, 'Contents/Info'),
      'CFBundleIconFile'
    ]);
    if (!name?.trim()) continue;
    const file = name.trim().endsWith('.icns') ? name.trim() : `${name.trim()}.icns`;
    const icns = join(app, 'Contents/Resources', file);
    if (!existsSync(icns)) continue;
    const out = join(scratch, `${cli}.png`);
    if (
      (await run('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '64', icns, '--out', out])) &&
      existsSync(out)
    )
      return readFileSync(out);
  }
  return null;
}

/** The largest icon a browser saved for one of the provider's sites, as hex: one row or none. */
function faviconQuery(cli: AgentCli): string {
  const like = SITES[cli]
    .flatMap((s) => [`m.page_url like 'https://${s}/%'`, `m.page_url like 'https://www.${s}/%'`])
    .join(' or ');
  return `select hex(b.image_data) from favicon_bitmaps b join icon_mapping m on m.icon_id = b.icon_id where ${like} order by b.width desc limit 1;`;
}

async function fromBrowser(cli: AgentCli, scratch: string): Promise<Buffer | null> {
  for (const db of faviconFiles(readHome() ?? NO_HOME)) {
    if (!existsSync(db)) continue;
    const copy = join(scratch, 'favicons.db');
    try {
      copyFileSync(db, copy);
    } catch {
      continue;
    }
    const hex = await run('/usr/bin/sqlite3', [copy, faviconQuery(cli)]);
    if (hex?.trim()) return Buffer.from(hex.trim(), 'hex');
  }
  return null;
}

/**
 * On Windows and Linux: the saved site icon from each profile the browser scanner reads. The browser holds
 * Favicons open, so a copy with its journal is read.
 */
async function fromBrowserProfiles(cli: AgentCli): Promise<Buffer | null> {
  for (const b of BROWSERS) {
    if (!b.chromium) continue;
    for (const profile of await chromiumProfiles(join(readHome() ?? NO_HOME, b.chromium))) {
      const r = await withCopy(join(profile, 'Favicons'), (copy) =>
        queryText(copy, faviconQuery(cli), { timeoutMs: 5000 })
      );
      // No Favicons, a refused copy or a failed query: try the next profile.
      const hex = r.ok && r.value.ok ? r.value.rows[0]?.[0] : undefined;
      if (hex) return Buffer.from(hex, 'hex');
    }
  }
  return null;
}

async function fromThisMac(cli: AgentCli): Promise<Buffer | null> {
  const scratch = mkdtempSync(join(tmpdir(), 'uuli-icon-'));
  try {
    return (await fromApp(cli, scratch)) ?? (await fromBrowser(cli, scratch));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function agentIcon(cli: AgentCli): Promise<Buffer | null> {
  if (!available('agent-icon')) return null;
  if (cache.has(cli)) return cache.get(cli)!;
  const icon = os !== 'darwin' ? await fromBrowserProfiles(cli) : await fromThisMac(cli);
  cache.set(cli, icon);
  return icon;
}
