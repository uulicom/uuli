import type { Creation } from '../chats/creations.ts';
import { modes, prettyModelLabel, type ChatMode } from '../chats/models.ts';

// Only suggest one current, clearly named version from this chat. A bare "Drawing",
// a partial keyword match, a file from a different chat or two matching drafts
// must never pick the file on the user's behalf.
export function suggestedDraft(versions: Creation[], project: string, request?: string) {
  const phrase = (text: string) =>
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(' ') ?? '';
  const title = phrase(project);
  const message = ' ' + phrase(request ?? '') + ' ';
  const matches = versions.filter((v) => {
    if (!v.current) return false;
    const name = phrase(v.name.replace(/\.[a-z0-9]{1,5}$/i, ''));
    if (!name.includes(' ') || name.length < 6 || ['web page', 'team project'].includes(name))
      return false;
    return title === name || message.includes(' ' + name + ' ');
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function stepCaption(mode: ChatMode, role?: string) {
  if (mode === 'plan') return role === 'review' ? 'Review only' : 'Plan';
  if (mode === 'ask' && role && role !== 'custom')
    return role === 'pm' ? 'Coordinate' : prettyModelLabel(role);
  return modes.find((m) => m.value === mode)?.label;
}
