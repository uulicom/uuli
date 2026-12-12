// Names into keys (docs/decisions/2026-12-04_uuli-finds-the-parts-of-your-life.md):
// "Juniper Pottery", "Juniper-Pottery", "juniperpottery.com" and someone@juniperpottery.com are one thing, so
// they come to the same key. Borrowed from NVIDIA's auto-ontology (consolidate.py): duplicate
// names merge, and only within one kind of thing; here every candidate is an organization or a
// part of life, so all of them are one kind.

/** Words that say what a name is, not which one: dropped from a key. */
export const NOT_A_NAME = new Set(
  `the and of for inc llc ltd co corp company hq team teams workspace workspaces slack group
   groups projects project repositories repository repos repo org orgs official work community
   club channel server labs lab gitroot github gitlab code dev src apps app platform main`
    .split(/\s+/)
    .filter(Boolean)
);

/** Free mail: an account there is the person's own, not an organization's. */
export const FREE_MAIL = new Set(
  `gmail.com googlemail.com icloud.com me.com mac.com outlook.com hotmail.com live.com msn.com
   yahoo.com ymail.com aol.com proton.me protonmail.com pm.me gmx.com gmx.net fastmail.com
   hey.com zoho.com mail.com yandex.com`
    .split(/\s+/)
    .filter(Boolean)
);

/** The words of a name: "SamRLee-Projects" is sam, r, lee, projects. */
export function nameWords(label: string): string[] {
  return label
    .replace(/['’]s\b/gi, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** A domain without its ending: "newaltitude.ai" is newaltitude, "mail.acme.co.uk" acme. */
export function domainName(domain: string): string {
  const parts = domain
    .toLowerCase()
    .replace(/^www\./, '')
    .split('.');
  if (parts.length < 2) return parts[0] ?? '';
  const twoPart = parts.length > 2 && parts[parts.length - 2].length <= 3;
  return parts[parts.length - (twoPart ? 3 : 2)];
}

/**
 * The key a name comes to: an address's or domain's name, else the words that name it joined
 * ("New Altitude" newaltitude). Empty when nothing is left that names anything.
 */
export function nameKey(label: string): string {
  const t = label.trim();
  const email = /^[^@\s]+@([^@\s]+\.[a-z]{2,})$/i.exec(t);
  if (email) return FREE_MAIL.has(email[1].toLowerCase()) ? 'home' : domainName(email[1]);
  if (/^[\w-]+(\.[\w-]+)*\.[a-z]{2,}$/i.test(t) && !/\s/.test(t)) return domainName(t);
  return nameWords(t)
    .filter((w) => !NOT_A_NAME.has(w))
    .join('');
}

/**
 * Whether two keys name the same thing: equal, or the shorter (at least four letters) starts the
 * longer ("mara" and "marakokafor").
 */
export function sameKey(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

/**
 * Whether a key is the person's own name ("robinvale" for Robin Vale): their last name with
 * the start of their first. Their own name is their own brand, not an employer.
 */
export function isOwnName(key: string, fullName: string | null): boolean {
  if (!fullName) return false;
  const words = nameWords(fullName);
  if (words.length < 2) return false;
  const first = words[0];
  const last = words[words.length - 1];
  if (last.length < 3 || !key.includes(last)) return false;
  const rest = key.replace(last, '');
  return rest.length >= 3 && first.startsWith(rest.slice(0, Math.min(rest.length, first.length)));
}
