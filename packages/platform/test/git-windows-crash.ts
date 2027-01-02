// A separate process that stops, or sees a file refusal, at one exact disk
// change. The recovery tests run it once for every change a merge makes.
import { mock } from 'node:test';
import * as real from 'node:fs/promises';
const [input, at, failure] = process.argv.slice(2);
const { tree, words, only, mode } = JSON.parse(input) as {
  tree: import('../src/actions/git-windows.ts').WindowsTree;
  words: string[];
  only?: string;
  mode: import('../src/actions/git-windows.ts').GitMode;
};
let count = 0;
const names = [
  'rename',
  'link',
  'unlink',
  'rm',
  'rmdir',
  'mkdir',
  'writeFile',
  'copyFile',
  'chmod'
] as const;
const wrapped = Object.fromEntries(
  names.map((name) => [
    name,
    async (...args: unknown[]) => {
      const counted = !only || name === only;
      if (counted && ++count === Number(at)) {
        if (!failure) {
          // Half a write is the worst a stopped process can leave.
          if (name === 'writeFile') await real.writeFile(args[0] as string, '', { flag: 'a' });
          process.kill(process.pid, 'SIGKILL');
          await new Promise(() => setInterval(() => {}, 1000));
        }
        throw Object.assign(Error(failure), { code: failure, path: args[0] });
      }
      return (real[name] as (...args: unknown[]) => Promise<unknown>)(...args);
    }
  ])
);
mock.module('node:fs/promises', { exports: { ...real, ...wrapped } });
const { localGit } = await import('../src/actions/git-windows-local.ts');
try {
  await localGit(tree, mode === 'remove' ? tree.source : tree.folder, words, mode);
  console.log(JSON.stringify({ done: true, count }));
} catch (error) {
  const { kind, files, message } = error as { kind?: string; files?: string[]; message: string };
  console.log(JSON.stringify({ kind, files, message, count }));
}
