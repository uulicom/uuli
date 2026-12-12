// The one way a name is tied to a known person, for every place Uuli says who someone is to the
// user: the relation slot's directory (`truth/relation.ts`), so the namer (`people.ts`
// `nameSpeaker`) and What matters (`cares/index.ts`). The whole name, or a first name alone only
// when the name asked about is one word and exactly one known person has that first name. Surnames
// that differ never match: "Sam Patel" is never "Sam Jones", and a contact saved as "Sam Patel" is
// never the People page's "Sam".
// No relationship word is read here: what kind of relation someone is comes from the note tool's
// `kind` field. Why: docs/decisions/2026-12-09_who-someone-is-lives-in-one-place.md.

/** A name folded for matching: one case, straight apostrophes, single spaces. */
export function nameKey(name: string): string {
  return name.normalize('NFKC').replace(/[‘’]/g, "'").trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * A matcher over `known` people. A name matches the one known person with that whole name; failing
 * that, a one-word name matches the one known person whose first name it is. Two known people with
 * one whole name, or two with one first name for a one-word name, match none.
 */
export function nameMatcher<T>(
  known: readonly { name: string; value: T }[]
): (name: string) => T | undefined {
  const full = new Map<string, T[]>();
  const firsts = new Map<string, Set<string>>();
  for (const k of known) {
    const key = nameKey(k.name);
    if (!key) continue;
    full.set(key, [...(full.get(key) ?? []), k.value]);
    const first = key.split(' ')[0];
    firsts.set(first, (firsts.get(first) ?? new Set()).add(key));
  }
  const only = (key: string) => {
    const hit = full.get(key);
    return hit?.length === 1 ? hit[0] : undefined;
  };
  return (name) => {
    const key = nameKey(name);
    if (!key) return undefined;
    if (full.has(key) || key.includes(' ')) return only(key);
    const keys = firsts.get(key);
    return keys?.size === 1 ? only([...keys][0]) : undefined;
  };
}
