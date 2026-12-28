import type { desktopAlerts, DesktopAlertChoice } from '#lib/server/remote/inbox.ts';

export async function alerts(
  change: DesktopAlertChoice
): Promise<Awaited<ReturnType<typeof desktopAlerts>>> {
  const result = await fetch('/api/remote', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-uuli-devices': '1' },
    body: JSON.stringify({ action: 'alerts', change })
  });
  if (!result.ok) throw Error();
  return result.json();
}
