import { json } from '@sveltejs/kit';
import { openItem, unavailable } from '@uuli/platform';
import { defenderReport, type DefenderReport } from '#lib/server/defender.ts';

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

/** { pane }: opens a System Settings pane the report named. Uuli never flips the switch itself. */
export async function POST({ request }) {
  const off = unavailable('defender');
  if (off) return json({ ok: false, ...off });
  const { pane } = (await request.json()) as { pane?: string };
  if (!pane?.startsWith('x-apple.systempreferences:')) return json({ ok: false }, { status: 400 });
  void openItem(pane);
  return json({ ok: true });
}
