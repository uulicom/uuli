import { mock } from 'node:test';
import { join } from 'node:path';
import { mkdirSync, realpathSync } from 'node:fs';
// These tests cover project launches with fake worktrees, including on Windows.
// Keep other host capabilities intact and exercise Windows refusal separately.
export async function useTeamGitFixture() {
  const platform = await import('@uuli/platform');
  if (!platform.available('team-git')) {
    mock.module('@uuli/platform', {
      exports: {
        ...platform,
        available: (id: import('@uuli/platform').FeatureId, os?: import('@uuli/platform').Os) =>
          platform.available(id, id === 'team-git' ? 'darwin' : os)
      }
    });
  }
}
export function projectFixture(name: string) {
  const path = join(realpathSync(process.env.UULI_SCAN_HOME!), name);
  mkdirSync(join(path, '.git'), { recursive: true });
  return path;
}

// Keep real transactions and roster checks. Never send a test kickoff to a provider.
export async function recordPresets() {
  const tools = await import('#lib/server/workflows/tools.ts');
  const starts: string[] = [];
  mock.module('#lib/server/workflows/tools.ts', {
    exports: {
      ...tools,
      startPreset: async (id: string) => {
        starts.push(id);
      }
    }
  });
  return starts;
}
export function scopeFor(path: string, a = 'a', b = 'b') {
  return {
    version: 1,
    project: { path, baseBranch: 'HEAD' },
    approvedProviders: [
      { cli: 'codex', profileId: a },
      { cli: 'claude', profileId: b }
    ],
    posture: 'ask',
    allowLocalPreviews: true,
    maxConcurrency: 3
  };
}
export const profile = {
  id: 'a',
  cli: 'codex' as const,
  label: 'Test',
  saved: { model: '', effort: '' },
  inherited: { model: 'gpt-5', effort: 'high' },
  models: [{ id: 'gpt-5', efforts: ['high'], defaultEffort: 'high' }]
};
