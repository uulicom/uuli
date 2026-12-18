import { json } from '@sveltejs/kit';
import { openItem, unavailable, run } from '@uuli/platform';
import { defenderReport, type DefenderReport } from '#lib/server/defender.ts';

import { requestFirewall } from '#lib/server/firewall-action.ts';

const g = globalThis as unknown as { uuliDefender?: DefenderReport };

/** The security check. Kept for ten minutes; ?fresh=1 looks again. Mac only today. */
export async function GET({ url }) {
  const off = unavailable('defender');
  if (off) return json(off);
  const fresh = url.searchParams.get('fresh') === '1';
  const last = g.uuliDefender;
  // Dev can keep a flat extension list across a reload.
  const flat = last?.findings.some((f) => f.id === 'extensions' && f.items);
  if (!fresh && last && !flat && Date.now() - new Date(last.at).getTime() < 600_000)
    return json(last);
  g.uuliDefender = await defenderReport();
  return json(g.uuliDefender);
}

/** { pane }: opens a System Settings pane the report named. The only direct change is enabling the Mac firewall. */
export async function POST({ request, url }) {
  const off = unavailable('defender');
  if (off) return json({ ok: false, ...off });
  const body = await request.json().catch(() => null);
  if (body?.action === 'enable-firewall') {
    if (process.platform !== 'darwin') return json({ ok: false }, { status: 403 });
    const outcome = await requestFirewall(request, url.origin, run);
    if (outcome === 'refused') return json({ ok: false }, { status: 403 });
    if (outcome !== 'busy') delete g.uuliDefender;
    return json({ outcome });
  }
  const pane = typeof body?.pane === 'string' ? body.pane : undefined;
  if (!pane?.startsWith('x-apple.systempreferences:')) return json({ ok: false }, { status: 400 });
  void openItem(pane);
  return json({ ok: true });
}
