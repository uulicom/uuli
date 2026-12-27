import { execFileSync } from 'node:child_process';

type Crate = { name: string; version: string };

export function checkGlib(crates: Crate[]) {
  if (!crates.some((c) => c.name === 'uuli')) throw Error('Missing desktop crate');
  const bindings = crates.filter((c) => c.name === 'glib');
  if (!bindings.length)
    throw Error('Missing GLib in the Linux dependency graph. Review this check.');
  for (const { version } of bindings) {
    if (/^0\.1[5-9]\./.test(version))
      throw Error(`glib ${version} is affected by GHSA-wrw7-89jp-8q8g. Use 0.20 or later.`);
  }
}

if (import.meta.main) {
  for (const arch of ['x86_64', 'aarch64']) {
    const target = `${arch}-unknown-linux-gnu`;
    const graph = JSON.parse(
      execFileSync(
        'cargo',
        ['metadata', '--format-version', '1', '--locked', '--filter-platform', target],
        {
          cwd: new URL('../src-tauri/', import.meta.url),
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024
        }
      )
    );
    checkGlib(graph.packages);
    console.log(`Checked ${graph.packages.length} packages for ${target}`);
  }
}
