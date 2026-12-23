// Delegation covers common sandboxed checks. Re-parse the whole command on every
// use, including arguments after the approved prefix. Unknown syntax asks live.
const checks = new Set([
  'test',
  'check',
  'check-types',
  'typecheck',
  'lint',
  'format:check',
  'build',
  'test:unit',
  'test:integration',
  'test:e2e'
]);
const file = /^(?:\.\/)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*$/;

const testFile = (arg: string) => file.test(arg) && /\.[cm]?[jt]sx?$/.test(arg);
const testFlags = new Set(['--runInBand', '--silent', '--verbose', '--watch=false', '--run']);

export function workerCommand(input: string) {
  if (input.length > 4096 || /[^a-zA-Z0-9_ .:/=-]/.test(input)) return;
  const argv = input.trim().split(/ +/);
  const [bin, action, name] = argv;
  const normalized = argv.join(' ');
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(bin)) {
    const end = action === 'test' ? 2 : action === 'run' && checks.has(name) ? 3 : 0;
    if (!end) return;
    if (argv.length === end) return normalized;
    if (
      argv[end] === '--' &&
      argv.slice(end + 1).every((arg) => testFlags.has(arg) || testFile(arg))
    )
      return normalized;
    return;
  }
  if (bin === 'node' && action === '--test') {
    if (argv.slice(2).every(testFile)) return normalized;
    return;
  }
  if (bin === 'git') {
    const flags =
      action === 'status'
        ? ['-s', '-b', '-sb', '--short', '--branch', '--porcelain']
        : action === 'diff'
          ? [
              '--stat',
              '--name-only',
              '--name-status',
              '--cached',
              '--staged',
              '--check',
              '--no-color'
            ]
          : undefined;
    if (flags && argv.slice(2).every((arg) => flags.includes(arg))) return normalized;
    return;
  }
  if (
    /^(?:cargo (?:check|build|test)(?: --offline)?|go (?:test|vet)(?: \.\/\.\.\.)?|make (?:test|check))$/.test(
      normalized
    )
  )
    return normalized;
  if (/^(?:(?:python3? -m )?pytest)(?: -[qv])?$/.test(normalized)) return normalized;
}

export function matchesWorkerCommand(input: string, prefixes?: string[]) {
  const command = workerCommand(input);
  if (!command) return false;
  if (!prefixes) return true;
  return prefixes.some((prefix) => {
    const approved = workerCommand(prefix);
    return !!approved && (command === approved || command.startsWith(approved + ' '));
  });
}
