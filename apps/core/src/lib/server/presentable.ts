// What Memory may show a person: a
// topic only once it has a name (never its keywords, "news, weather, recipes"), and a thing
// only when it is a name (never an everyday word like "time" or "back"). Recall still reads
// everything; this is only what is shown.
import { fileWord, gluedName, plainWord } from './processors/plain-words.ts';

/** A topic's label is still its keywords, or nothing. */
export const keywordLabel = (label: string): boolean => !label.trim() || /,\s/.test(label);

export function presentable(n: {
  type: string;
  label: string;
  facts?: Record<string, unknown>;
}): boolean {
  if (n.type === 'topic')
    return (
      !keywordLabel(n.label) &&
      !n.facts?.unnamed &&
      // One lower-case everyday word is a keyword, not a name ("words").
      !(/^[a-z]+$/.test(n.label) && plainWord(n.label))
    );
  if (n.type === 'entity' && !n.facts?.by) {
    if (fileWord(n.label)) return false;
    // An everyday word is no name to show, even one their code uses ("node", "path").
    return !plainWord(n.label);
  }
  return true;
}

/** Things whose name is a domain glued to another thing's name ("githubcom", with github there). */
export function gluedDuplicates(labels: readonly string[]): Set<string> {
  const known = new Set(labels.map((l) => l.toLowerCase()));
  return new Set(labels.filter((l) => gluedName(l.toLowerCase(), known)));
}
