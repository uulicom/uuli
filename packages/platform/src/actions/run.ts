// How an action runs its command. Before the actions moved here the core ran
// most of them with execFile, which stops a command that runs past its time
// limit with SIGTERM, so they keep SIGTERM and the Mac behaves as before. The
// platform's `run` sends SIGKILL; an action that ran through it before (the app
// in front, its window title) calls `run` itself.
import { run, type RunOptions, type RunResult } from '../exec.ts';

export function runAction(file: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return run(file, args, { killSignal: 'SIGTERM', ...opts });
}
