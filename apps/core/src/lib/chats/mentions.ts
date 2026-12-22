import type { AgentDefinition } from '@uuli/contract';
import { roleLabel } from './team.ts';

export function atCursor(text: string, start: number, end: number) {
  if (start !== end) return;
  const found = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, start));
  if (!found) return;
  return {
    start: start - found[1].length - 1,
    end: end + (/^[\p{L}\p{N}_-]+/u.exec(text.slice(end))?.[0].length ?? 0),
    query: found[1].toLowerCase()
  };
}

export function recipients(text: string, agents: AgentDefinition[]) {
  const names = new Map<string, AgentDefinition | null>();
  for (const agent of agents) {
    for (const key of new Set(
      [agent.name, roleLabel(agent), agent.slug].map((n) => n.trim().toLowerCase())
    )) {
      if (!key) continue;
      names.set(key, names.has(key) ? null : agent);
    }
  }
  const keys = [...names.keys()].sort((a, b) => b.length - a.length);
  const found: { agent: AgentDefinition; start: number; end: number }[] = [];
  const lower = text.toLowerCase();
  for (const match of text.matchAll(/(?:^|\s)@/gu)) {
    const pos = match.index + match[0].length;
    const key = keys.find(
      (k) => lower.startsWith(k, pos) && !/[\p{L}\p{N}_-]/u.test(text[pos + k.length] ?? '')
    );
    const agent = key && names.get(key);
    if (key && agent) found.push({ agent, start: pos - 1, end: pos + key.length });
  }
  return found;
}

// Address only the initial list. A later mention can be the subject of a question.
export function routing(text: string, tokens: ReturnType<typeof recipients>) {
  const leading: AgentDefinition[] = [];
  let offset = 0;
  for (const token of tokens) {
    const between = text.slice(offset, token.start);
    if (!(offset ? /^\s*,?\s*$/u : /^\s*$/u).test(between)) break;
    if (!leading.includes(token.agent)) leading.push(token.agent);
    offset = token.end;
  }
  return leading;
}
