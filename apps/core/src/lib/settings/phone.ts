import type { change, devices } from '#lib/server/remote/service.ts';

export type DeviceView = Awaited<ReturnType<typeof devices>>;
export type DeviceChange = Parameters<typeof change>[0];

export async function phoneRequest(input?: DeviceChange): Promise<DeviceView & { qr?: string }> {
  const response = await fetch(
    '/api/remote',
    input
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-uuli-devices': '1' },
          body: JSON.stringify(input)
        }
      : { cache: 'no-store' }
  );
  if (!response.ok) throw Error();
  return response.json();
}
