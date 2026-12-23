import type { AccessChoice } from '@uuli/contract';
import { SWITCHES } from '#lib/switches.ts';

// A topic may be just a project name. Give the AI the limits of each lookup
// without guessing the user's intent from a list of keywords.
export function recallSettings(access: AccessChoice | null): string[] {
  const off = [];
  if (access?.sources?.agents === false) off.push('AI agents');
  if (!access?.deep?.aiPrompts) off.push(SWITCHES.aiPrompts.label);
  if (!access?.deep?.aiTurns) off.push(SWITCHES.aiTurns.label);
  if (access?.sources?.browser === false) off.push('Sites you visit');
  if (!access?.deep?.searches) off.push(SWITCHES.searches.label);
  if (!off.length) return [];
  const labels = off.map((label) => '“' + label + '”').join(', ');
  return [
    `In Settings > Sources & folders, ${labels} ${off.length === 1 ? 'is' : 'are'} off. If this limits the answer, name the relevant switch. Do not open hidden AI folders.`
  ];
}
