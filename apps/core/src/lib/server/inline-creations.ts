import { answerParts } from '../ui/markdown.ts';
import { creationTitle, restoredVersion } from '../chats/creations.ts';
import { hashOf } from './live/journal.ts';
import type { ChatMessage } from './chats.ts';

export function inlineVersions(
  chat: string,
  line: { id: string; text: string; trail?: unknown },
  history?: Map<string, string>
) {
  if (!/<\/(?:html|svg)>/i.test(line.text)) return [];
  const seen = new Set<string>();
  return answerParts(line.text, false).flatMap((part, index) => {
    if ('html' in part) return [];
    const source = 'page' in part ? part.page : part.drawing;
    const file = 'page' in part ? 'index.html' : 'draft.svg';
    const title = creationTitle(source);
    const id = hashOf(JSON.stringify([chat, line.id, String(index), hashOf(source)]));
    const generic = /^(?:untitled(?: document)?|document|svg|drawing|web page)$/i.test(title);
    const key = title && !generic ? file + ':' + title.toLowerCase() : id;
    // Follow only an explicitly linked earlier page visible in this chat. References
    // include the exact source, message and chat, so changing the bytes breaks the link.
    const previous = (line.trail as { artifactParents?: Record<string, unknown> } | undefined)
      ?.artifactParents?.[id];
    const parent =
      typeof previous === 'string' && file === 'index.html'
        ? history?.get(chat + ':' + previous)
        : undefined;
    const group = parent ?? (seen.has(key) ? id : key);
    if (file === 'index.html') history?.set(chat + ':' + id, group);
    seen.add(key);
    return [
      {
        id,
        source,
        index,
        group,
        file,
        line: line.id,
        name: title || ('page' in part ? 'Web page' : 'Drawing'),
        selected: restoredVersion(line.trail, index)
      }
    ];
  });
}

// Only resolve references against answers already allowed into this turn. An older
// draft can't reintroduce a compacted turn, a failed answer or another chat's data.
export function restoredSources(past: ChatMessage[]) {
  const out = new Map<string, string>();
  if (!past.some((line) => line.trail && 'activeDrafts' in line.trail)) return out;
  const groups = new Map<string, ReturnType<typeof inlineVersions>>();
  const history = new Map<string, string>();
  for (const line of past) {
    if (line.failed || line.role !== 'uuli' || line.trail?.handoff || line.trail?.internalPrompt)
      continue;
    for (const v of inlineVersions(line.chat_id, line, history)) {
      const key = JSON.stringify([line.chat_id, v.group]);
      const group = groups.get(key) ?? [];
      group.push(v);
      groups.set(key, group);
    }
  }
  for (const group of groups.values()) {
    const head = group.at(-1)!;
    if (!head.selected || head.selected === head.id) continue;
    const chosen = group.find((v) => v.id === head.selected);
    if (!chosen) continue;
    const note =
      'The user restored this version. Use it as reference material for the draft.\n' +
      chosen.source;
    out.set(head.line, [out.get(head.line), note].filter(Boolean).join('\n\n'));
  }
  return out;
}
