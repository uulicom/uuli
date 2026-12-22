import { previewProcess } from './preview-process.ts';
import { runGrouped } from '@uuli/platform';
import { appVariable, previewCommand, dependencyCommands } from '../../chats/development.ts';
import { boxRunning } from './guard.ts';
import { macCommandEnv, macCommandsAvailable } from './mac-command.ts';
import { previewAdvice, previewEvidence } from './preview-issues.ts';
import type { runBoxed } from './box.ts';

// Only the supervisor dispatches an approved, saved service here. No shell
// profile, inherited app secrets, model-supplied arguments or arbitrary setup commands.
export async function runTrustedPreview(opts: Parameters<typeof runBoxed>[0], install = false) {
  const p = opts.preview;
  const ms = p?.remaining();
  if (
    !p ||
    !ms ||
    ms <= 0 ||
    !Number.isFinite(ms) ||
    !macCommandsAvailable() ||
    opts.signal?.aborted ||
    opts.net ||
    opts.cwd ||
    opts.argv.length !== 5 ||
    (install
      ? !opts.argv[4] || !dependencyCommands.some((command) => command === opts.argv[4])
      : !previewCommand(opts.argv[4], p.port))
  )
    throw new Error('Preview unavailable');
  const env = macCommandEnv();
  for (const [key, value] of Object.entries(p.variables ?? {})) {
    if (!appVariable(key) || Object.hasOwn(env, key)) throw new Error('Reserved variable');
    env[key] = value;
  }
  if (p.workerBindings) env.CLOUDFLARE_INCLUDE_PROCESS_ENV = 'true';
  if (p.port) env.PORT = String(p.port);
  env.HOST = '127.0.0.1';
  env.BROWSER = 'none';
  const evidence = p.evidence ?? previewEvidence();
  const ended = boxRunning(opts.folder, p.developer);
  try {
    const managed = previewProcess(
      opts.folder,
      ['/bin/bash', '--noprofile', '--norc', '-c', opts.argv[4]],
      p.onGroup,
      opts.signal
    );
    const r = await runGrouped('/bin/bash', managed.argv.slice(1), {
      cwd: opts.folder,
      env,
      ms,
      observe: evidence.observe,
      onGroup: managed.onGroup,
      renewFor: p.remaining,
      signal: managed.signal
    }).finally(managed.finish);
    return {
      started: r.started,
      code: r.code,
      previewIssue: r.code === 0 ? undefined : previewAdvice(evidence.issue() ?? 'unknown', true)
    };
  } finally {
    ended();
  }
}
