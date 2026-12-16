import { closeSync, constants, fstatSync, lstatSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { launchRequest, windowRequest } from '../screen/launch.ts';
import { sensitiveInput } from './direct-input.ts';

// Only a developer actively reading a private, short-lived named pipe can see a
// test phrase. Never write the phrase to a file, stdout, or diagnostic history.
export function traceLaunch(
  words: string,
  decision: 'open' | 'uncertain' | 'unavailable' | 'ask' | 'window',
  score: number | null,
  request?: string
) {
  if (process.env.VITE_UULI_DESKTOP_DEV !== 'daily' || !process.env.UULI_HOME) return;
  let fd: number | undefined;
  try {
    const pipe = join(process.env.UULI_HOME, '.launch-test.fifo');
    const stat = lstatSync(pipe, { throwIfNoEntry: false });
    if (!stat?.isFIFO() || stat.uid !== process.getuid?.() || stat.mode & 0o077) return;
    const age = Date.now() - Math.floor(stat.birthtimeMs);
    if (age < 0 || age > 15 * 60_000) return;
    const control = decision === 'window' ? windowRequest(words) : null;
    const target = control
      ? control.name || (control.action === 'minimize-all' ? '[all windows]' : '[focused window]')
      : launchRequest(words)?.name;
    const safe =
      words.length <= 180 &&
      !/[\p{C}@:/\\]/u.test(words) &&
      !sensitiveInput(words) &&
      (target ||
        /\b(open|launch|start|switch|bring|activate|pull up|go to|jump to)\b/i.test(words));
    const event = {
      time: new Date().toISOString(),
      request: request?.slice(0, 8),
      heard: safe ? words : '[withheld]',
      target: safe ? target : undefined,
      action: control?.action,
      decision,
      score
    };
    fd = openSync(pipe, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const actual = fstatSync(fd);
    if (!actual.isFIFO() || actual.ino !== stat.ino || actual.dev !== stat.dev) return;
    writeSync(fd, JSON.stringify(event) + '\n');
  } catch {
    // A missing or slow reader must never delay a launch.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
