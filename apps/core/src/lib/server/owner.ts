// The user's own first names, for the few places that must tell the user apart from a contact who
// shares a name. Whose words a message is comes from the store's own field (`from_me`), never from
// how the text reads: everything found is fenced and labelled with who sent it
// (docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md).
import { memory } from '@uuli/memory';
import { accountFullName, isUnavailable } from '@uuli/platform';
import { isScratchCopy } from './homes.ts';

/** A string as a regular expression that matches it literally. */
export const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const g = globalThis as unknown as { uuliOwnerNames?: Promise<string[]> };

/**
 * The user's first names, from the reveal and the Mac account, kept until the saved reveals
 * change. In a sandbox the account's name is never read, so no test reads the developer's.
 */
export function ownerNames(): Promise<string[]> {
  return (g.uuliOwnerNames ??= (async () => {
    const out = new Set<string>();
    const reveal = await (await memory()).latestReveal().catch(() => null);
    if (reveal?.name) out.add(reveal.name.trim().split(/\s+/)[0]);
    // A scratch copy shows an invented person, so this Mac's account is never theirs.
    const account = isScratchCopy() ? '' : await accountFullName().catch(() => '');
    if (account && !isUnavailable(account)) out.add(account.trim().split(/\s+/)[0]);
    return [...out].filter(Boolean);
  })());
}

/** Forgets the names read. Every change to the saved reveals calls it. */
export function forgetOwnerNames(): void {
  g.uuliOwnerNames = undefined;
}
