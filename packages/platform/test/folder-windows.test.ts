import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import * as system from '../src/os.ts';
import * as shell from '../src/powershell.ts';

const project = "C:\\Users\\Example\\Création & notes\\(today's plan)";
let answer: string | null = project;
mock.module('../src/os.ts', { exports: { ...system, os: 'win32' } });
mock.module('../src/powershell.ts', {
  exports: {
    ...shell,
    powershellJson: async (script: string) => {
      assert.match(script, /FolderBrowserDialog/);
      assert.ok(!script.includes(project));
      return answer;
    }
  }
});
const { chooseProjectFolder } = await import('../src/actions/files.ts');

test('Windows returns the selected path, distinguishes cancellation and reports a failed picker', async () => {
  assert.equal(await chooseProjectFolder(), project);
  answer = '';
  assert.equal(await chooseProjectFolder(), null);
  answer = null;
  await assert.rejects(chooseProjectFolder, /folder picker/);
});
