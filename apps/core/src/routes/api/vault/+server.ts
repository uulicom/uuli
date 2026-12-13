import { json } from '@sveltejs/kit';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { access, rm, writeFile } from 'node:fs/promises';
import { uuliHome } from '@uuli/memory';

async function present(file: string) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// The release shell alone can mount and migrate. Never take a path or password from the page.
async function profile() {
  if (process.platform !== 'darwin' || process.env.UULI_APP !== '1') return null;
  const root = join(homedir(), 'Library/Application Support/Uuli');
  const encrypted =
    uuliHome() === join(root, 'Unlocked/Data') && (await present(join(root, 'memory-id')));
  if (!encrypted && uuliHome() !== root) return null;
  return { encrypted, marker: join(root, encrypted ? 'require-unlock' : 'encrypt-on-start') };
}
export async function GET() {
  const p = await profile();
  return json(p ? { encrypted: p.encrypted, enabled: await present(p.marker) } : null);
}
export async function POST({ request }: { request: Request }) {
  const p = await profile();
  const body = await request.json().catch(() => null);
  if (!p || body?.encrypted !== p.encrypted || typeof body?.enabled !== 'boolean')
    return json(null, { status: 400 });
  if (body.enabled) await writeFile(p.marker, '1', { flag: 'wx', mode: 0o600 });
  else await rm(p.marker, { force: true });
  return GET();
}
