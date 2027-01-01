// What the Workflow usage card shows for one group. Counts follow the breakdown's rules: null was
// never reported, and a zero shows only when it was.
import { tokenMix } from '../chats/token-mix.ts';
import { groupRow, partial, type Count, type WorkflowGroup } from './report.ts';

export type CardGroup = WorkflowGroup & {
  runs: number;
  tasks: number;
  taskTokens: number;
  duration: number;
  reworkMs: number;
};

// The order tokenMix lists its parts in, by the count each one needs.
const MIX: Count[] = ['cacheRead', 'cacheWrite', 'input', 'output'];

export function workflowCard(g: CardGroup) {
  const row = groupRow(g);
  const { tokens } = row;
  const complete = g.reported !== undefined && g.reported >= g.requests;
  // The report does not say how many task or rework requests were counted. When some of the group
  // was not, a zero for work that ran may be a missing count.
  const part = (value: number, ran: boolean) =>
    tokens === null || (!value && ran && !complete) ? null : value;
  const rework = part(g.rework, g.reworkMs > 0);
  const mix = tokenMix(g);
  const cacheKnown = row.cacheRead !== null && !partial(row, 'cacheRead');
  return {
    row,
    rework,
    initial: part(g.tokens - g.rework, g.duration > g.reworkMs),
    perRun: tokens === null ? null : Math.round(tokens / g.runs),
    perTask: g.tasks ? part(Math.round(g.taskTokens / g.tasks), true) : null,
    /** Set only when some requests had no count. */
    counted:
      g.reported !== undefined && g.reported < g.requests
        ? g.reported.toLocaleString() + ' of ' + g.requests.toLocaleString() + ' counted'
        : undefined,
    // A share needs both counts from every counted request.
    hit: cacheKnown && row.input !== null && !partial(row, 'input') ? mix.hit : null,
    parts: mix.parts.map(({ label, count }, i) => {
      const of: Count | undefined = MIX[i];
      return {
        // Without every cache count, some of this input may have been cached.
        label: of === 'input' && row.input !== null && !cacheKnown ? 'Other input' : label,
        of,
        value: of && row[of] === null ? null : count
      };
    })
  };
}
