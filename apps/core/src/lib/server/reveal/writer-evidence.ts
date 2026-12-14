// Only measured patterns go to the storyteller. A separate reading of direct messages
// can establish a relationship without promoting a sampled remark to a recurring subject.
import type { EvidenceLine, Packs } from './packs.ts';

export type Scope = 'subject' | 'context' | 'example';
export type References = ReadonlyMap<number, Scope>;

export function writerEvidence(p: Packs) {
  const refs = new Map<number, Scope>();
  const leads = new Set<number>();
  const persons = new Map<number, string>();
  const direct: EvidenceLine[] = [];
  const order = ['people', 'steady', 'night', 'seasons', 'topics', 'work'];
  const limits: Record<string, number> = {
    people: 12,
    steady: 12,
    night: 1,
    seasons: 9,
    topics: 8,
    work: 8
  };
  const packs = [...p.packs]
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .flatMap((pack) => {
      const lines: EvidenceLine[] = [];
      let candidates = 0;
      for (const line of pack.lines) {
        if (line.passage && line.person) {
          const passage = {
            ...line.passage,
            head: '[' + line.person + '] ' + (line.passage.head ?? '')
          };
          direct.push({ ...line, passage });
        }
        if (
          pack.kind !== 'pattern' ||
          !line.scope ||
          line.passage ||
          lines.length >= (limits[pack.id] ?? 0)
        )
          continue;
        const ref = refs.size + 1;
        refs.set(ref, line.scope);
        if (line.person) persons.set(ref, line.person);
        if (line.scope === 'subject' && candidates++ < 4) leads.add(ref);
        lines.push({ ...line, text: '(' + line.scope + ' ' + ref + ') ' + line.text });
      }
      return lines.length ? [{ ...pack, lines, chars: size(lines) }] : [];
    });
  const portrait = { ...p, profile: [], packs, chars: packs.reduce((n, pk) => n + pk.chars, 0) };
  const roles = {
    ...p,
    profile: [],
    packs: [
      {
        id: 'direct',
        angle: 'Direct conversations. Each [P] tag identifies the contact.',
        kind: 'moment' as const,
        lines: direct,
        chars: size(direct)
      }
    ],
    chars: size(direct)
  };
  return { portrait, roles, leads, refs, persons };
}

function size(lines: EvidenceLine[]) {
  return lines.reduce((sum, l) => sum + l.text.length, 0);
}
