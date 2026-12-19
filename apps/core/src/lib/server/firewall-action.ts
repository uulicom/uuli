import { firewallState } from '../firewall.ts';

type Runner = (
  file: string,
  args: string[],
  options: { timeoutMs: number }
) => Promise<{
  ok: boolean;
  stdout: string;
  stderr: string;
}>;

const utility = '/usr/libexec/ApplicationFirewall/socketfilterfw';
// No input from the request enters the script or the administrator prompt.
const script = `do shell script "${utility} --setglobalstate on" with prompt "Uuli wants to turn on the macOS firewall." with administrator privileges`;

let pending = false;

export async function requestFirewall(request: Request, origin: string, run: Runner) {
  if (
    request.headers.get('origin') !== origin ||
    request.headers.get('content-type') !== 'application/json' ||
    request.headers.get('x-uuli-action') !== 'enable-firewall'
  )
    return 'refused';
  if (pending) return 'busy';
  pending = true;
  try {
    const read = await run(utility, ['--getglobalstate'], { timeoutMs: 15000 });
    const state = firewallState({ ok: read.ok, out: read.stdout });
    if (state !== 'off') return state;
    const result = await run('/usr/bin/osascript', ['-e', script], { timeoutMs: 90000 });
    // Only a subsequent fresh report can confirm the switch.
    if (result.ok) return 'requested';
    return /\(-128\)/.test(result.stderr) ? 'cancelled' : 'failed';
  } catch {
    return 'failed';
  } finally {
    pending = false;
  }
}
