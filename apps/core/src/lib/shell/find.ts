// What Command K finds as you type (`/api/find`): the groups, in the order the box shows them, and
// one hit's shape. Shared by the server (`lib/server/quick-find.ts`) and the box (`Palette.svelte`).
// Everything here is read on this Mac for the user's own screen; nothing is sent anywhere.

/**
 * The kinds of thing the box finds, in the order it shows them. Chats are listed by the box itself,
 * by title and by what was said in them (`FindAnswer.chats`).
 */
export const FIND_KINDS = ['file', 'page', 'message', 'mail', 'item', 'person', 'memory'] as const;
export type FindKind = (typeof FIND_KINDS)[number];

/** Each group's heading. */
export const FIND_HEADING: Record<FindKind, string> = {
  file: 'Files',
  page: 'Pages',
  message: 'Messages',
  mail: 'Mail',
  item: 'Your list',
  person: 'People',
  memory: 'Memory'
};

/** At most this many hits in one group. */
export const FIND_PER_GROUP = 5;

export interface FindHit {
  /** Unique within its kind: a passage id, a node id or a list item id. */
  id: string;
  kind: FindKind;
  /** What the row says: a file or page name, a message's words, an item's title, a name. */
  title: string;
  /** What the row says beside it: who wrote, the site, the folder, the day. */
  hint?: string;
  /** When it was written, seen or changed, ISO 8601. */
  at?: string | null;
  /** Its place in Uuli, when it has one: `/list#item=<id>`, `/memory#thing=<id>&name=<label>`. */
  href?: string;
  /** A page's own address, opened in the browser only when the user clicks it. */
  url?: string;
  /** A file's place on the Mac, as `~/Documents/...`. */
  where?: string;
  /** The file Show in Finder opens, by its id in memory: never a path from the page. */
  file?: string;
  /** The words Uuli keeps of it, cut short, for the preview. */
  text?: string;
  /** Who wrote a message or a mail, as Uuli keeps their name. */
  who?: string;
  /** The user's own words. */
  mine?: boolean;
}

export interface FindGroup {
  kind: FindKind;
  hits: FindHit[];
}

export interface FindAnswer {
  q: string;
  groups: FindGroup[];
  /**
   * The user's own chats whose words hold what was typed, each with the line that matched. A
   * private chat is one of them: the box shows its neutral title and that line.
   */
  chats?: { id: string; snippet?: string }[];
  /** How many hits the user's rules or the secret check kept off the screen. Counts only. */
  held: { rules: number; secrets: number };
  /** How long the search took on the server, in milliseconds. */
  ms: number;
}

/** What the box asks for: nothing under two letters. */
export const findable = (q: string): boolean => q.trim().length >= 2;
