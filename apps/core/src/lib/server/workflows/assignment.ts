import { stepNumber } from '../../chats/workflow-paths.ts';
import type { Run, Step } from './store-types.ts';

export const PLAN_ASSIGNMENTS =
  'Divide the work according to the user’s request. Match each responsibility to the work assigned, even when one agent fills several roles. In each goal state what that worker owns, what inputs it uses, what it hands off and where it stops. Describe the overall objective as background in the shared brief. Avoid assigning the whole project to every step. Separate parallel responsibilities and reserve combined work for its owner.';

export const WORKER_SCOPE =
  'Carry out only your assigned step. Auto lets you complete that assignment independently. The project objective, agent background and other steps give context only. Leave work assigned elsewhere to its owners, even if you could do it yourself. Before handing off, check your result against your own goal. Return the requested output and any gaps, then stop. Uuli advances the workflow.';

// Keep all names and project details in the fenced assignment. Show adjacent
// steps without copying their instructions into the worker's own task.
export function assignmentHeader(run: Run, name: string, goal: string) {
  const { stages, current_stage_index: index } = run;
  const stage = stages[index];
  const label = (s: Step) => stepNumber(stages, stages.indexOf(s)) + '. ' + s.name;
  const inputs = stage.dependsOn
    ? stages.filter((s) => stage.dependsOn!.includes(s.id))
    : stages.slice(Math.max(0, index - 1), index);
  const next = stage.dependsOn
    ? stages.filter((s) => s.dependsOn?.includes(stage.id))
    : stages.slice(index + 1, index + 2);
  return [
    'You are ' + name + '. Your step: ' + label(stage),
    'Role for this step: ' + (stage.integrate ? 'integration' : stage.role),
    'Your assignment: ' + goal,
    stage.item &&
      'Your item ' + stage.item.index + ' of ' + stage.item.count + ': ' + stage.item.title,
    inputs.length
      ? 'Preceding steps: ' + inputs.map(label).join(', ')
      : 'Starting step. No earlier result is expected.',
    next.length
      ? 'Later steps (handled separately): ' + next.map(label).join(', ')
      : 'Final step on this path.',
    'Project objective (background only): ' + run.title
  ]
    .filter(Boolean)
    .join('\n');
}
