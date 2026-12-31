import type { WorkflowDefinition } from '@uuli/contract';

export type Steps = Pick<WorkflowDefinition, 'name' | 'stages' | 'softTokenAlert'>;

export type WorkflowDraft = {
  folder: string;
  prompt: string;
  profile?: string;
  workflowId?: string;
  steps?: Steps;
};

// An incomplete edit is valid here. The save endpoint still checks every step.
export function readDraft(body: string): WorkflowDraft | undefined {
  try {
    const draft = JSON.parse(body);
    if (typeof draft?.folder !== 'string' || typeof draft.prompt !== 'string') return;
    if (draft.steps) {
      const { name, stages } = draft.steps;
      if (
        typeof name !== 'string' ||
        !Array.isArray(stages) ||
        !stages.length ||
        !stages.every(
          (s) =>
            s?.id && s.workspace?.mode && typeof s.name === 'string' && typeof s.goal === 'string'
        ) ||
        new Set(stages.map((s) => s.id)).size !== stages.length
      )
        return;
    }
    return draft;
  } catch {
    return;
  }
}
