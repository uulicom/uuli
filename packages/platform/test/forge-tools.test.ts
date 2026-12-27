import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgeProgram, forgeEnvironment } from '../src/forge-tools.ts';

const env = {
  SystemRoot: 'D:\\Windows',
  PATH: 'C:\\workspace',
  ProgramFiles: 'C:\\workspace',
  GH_TOKEN: 'private',
  GITLAB_TOKEN: 'private',
  AZURE_DEVOPS_EXT_PAT: 'private',
  GIT_CONFIG_COUNT: '1',
  GIT_EXEC_PATH: 'private',
  NODE_OPTIONS: 'private',
  PYTHONPATH: 'private'
};
test('Windows review programs use trusted, drive-qualified native executables', () => {
  const all = () => true;
  const root = 'D:\\Program Files\\';
  assert.equal(forgeProgram('git', 'win32', env, all)?.file, root + 'Git\\cmd\\git.exe');
  assert.equal(forgeProgram('gh', 'win32', env, all)?.file, root + 'GitHub CLI\\gh.exe');
  assert.equal(
    forgeProgram('glab', 'win32', env, (p) => p.includes('(x86)'))?.file,
    'D:\\Program Files (x86)\\glab\\glab.exe'
  );
  assert.deepEqual(forgeProgram('az', 'win32', env, all), {
    file: root + 'Microsoft SDKs\\Azure\\CLI2\\python.exe',
    prefix: ['-IBm', 'azure.cli']
  });
  assert.equal(
    forgeProgram('az', 'win32', env, (p) => p.endsWith('.cmd')),
    undefined
  );
  assert.equal(
    forgeProgram('az', 'win32', env, (p) => p.endsWith('.exe')),
    undefined
  );
  assert.throws(() => forgeProgram('git', 'win32', { SystemRoot: '\\Windows' }, all));
});
test('a missing CLI never falls through to PATH and account overrides stay out', () => {
  for (const system of ['win32', 'linux', 'darwin'] as const) {
    const settings = forgeEnvironment(system, env);
    assert.ok(!JSON.stringify(settings).includes('private'));
    assert.ok(!settings.env.PATH!.includes('workspace'));
    for (const tool of ['gh', 'glab', 'git', 'az'] as const)
      assert.equal(
        forgeProgram(tool, system, env, () => false),
        undefined
      );
  }
  assert.equal(forgeProgram('gh', 'linux', env, () => true)?.file, '/usr/bin/gh');
  assert.equal(forgeProgram('gh', 'darwin', env, () => true)?.file, '/opt/homebrew/bin/gh');
});
