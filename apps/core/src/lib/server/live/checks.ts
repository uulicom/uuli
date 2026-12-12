// A repo's named checks: the commands its own files name for testing, type-checking, linting and
// building, found by fixed readers. A work session's yes pins each as it read then, by a hash of
// its command, so a check whose command changed since needs a new yes.
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashOf } from './journal.ts';

/** The package.json scripts a check may be. */
export const SCRIPT_NAMES = [
  'test',
  'check',
  'check-types',
  'typecheck',
  'lint',
  'format:check',
  'build'
] as const;

/** One check: its name, what it runs, and the text its pin is made from. */
export interface Check {
  name: string;
  argv: string[];
  /** The command as the repo writes it, shown on the card. */
  command: string;
  pin: string;
}

const check = (name: string, argv: string[], command: string): Check => ({
  name,
  argv,
  command,
  pin: hashOf(`${name}\0${command}`)
});

/** The checks a folder's own files name, in a fixed order. */
export function findChecks(folder: string): Check[] {
  const out: Check[] = [];
  const pkg = join(folder, 'package.json');
  if (existsSync(pkg)) {
    try {
      const scripts = (
        JSON.parse(readFileSync(pkg, 'utf8')) as { scripts?: Record<string, unknown> }
      ).scripts;
      for (const name of SCRIPT_NAMES) {
        const cmd = scripts?.[name];
        if (typeof cmd === 'string' && cmd.trim())
          out.push(check(`npm run ${name}`, ['npm', 'run', name], cmd));
      }
    } catch {
      // An unreadable package.json names no check.
    }
  }
  if (existsSync(join(folder, 'Cargo.toml')))
    for (const v of ['test', 'check', 'build'])
      out.push(check(`cargo ${v}`, ['cargo', v, '--offline'], `cargo ${v} --offline`));
  if (existsSync(join(folder, 'go.mod'))) {
    out.push(check('go test', ['go', 'test', './...'], 'go test ./...'));
    out.push(check('go vet', ['go', 'vet', './...'], 'go vet ./...'));
  }
  if (
    existsSync(join(folder, 'pytest.ini')) ||
    existsSync(join(folder, 'pyproject.toml')) ||
    existsSync(join(folder, 'setup.cfg'))
  )
    out.push(check('pytest', ['python3', '-m', 'pytest', '-q'], 'python3 -m pytest -q'));
  for (const file of ['Makefile', 'makefile']) {
    const p = join(folder, file);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    for (const target of ['test', 'check'])
      if (new RegExp(`^${target}\\s*:`, 'm').test(text))
        out.push(
          check(`make ${target}`, ['make', target], `make ${target} (${hashOf(text).slice(0, 8)})`)
        );
    break;
  }
  return out;
}
