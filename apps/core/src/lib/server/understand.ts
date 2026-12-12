// Layer 3, on this Mac: sort every item into a bucket and find entities, words (a project, a
// brand) that tie items together across sources.
import { BUCKETS, type BucketSlug, type MemoryEdge, type RawItem } from '@uuli/contract';
import { embed, similarity } from '@uuli/models';

/** Example words per bucket, so the prototype vectors point somewhere useful. */
const BUCKET_HINTS: Record<BucketSlug, string> = {
  work: 'company, client, admin console, consulting, business, office, meetings, Slack, email',
  projects: 'a product being built, repository, launch, app builds, releases, dmg installer',
  ai: 'Claude, ChatGPT, Codex, AI agents, models, prompts, LLM, ElevenLabs, Suno, machine learning',
  tools:
    'developer tools, terminal, editor, utilities, window manager, launcher, Homebrew packages',
  creative:
    'video editing, Premiere, DaVinci Resolve, Photoshop, Illustrator, Figma, audio, music production, fonts, design',
  making: '3D printing, CAD, STL, STEP files, Bambu, electronics, maker, laser cutter, label maker',
  learning: 'books, Kindle, courses, research papers, PDFs, documentation, newsletters, Substack',
  play: 'games, Steam, Monument Valley, streaming video, Netflix, Prime Video, music listening, Spotify',
  people:
    'messaging, Signal, WhatsApp, Messages, Discord, Zoom, video calls, social networks, LinkedIn',
  rhythm: 'when you work, hours of the day, weekdays, late nights, routine',
  machine: 'this Mac, hardware, chip, memory, desktop clutter, screenshots, Dock, system settings',
  web: 'websites, search, shopping, news, browser'
};

let protoCache: { slug: BucketSlug; v: number[] }[] | null = null;

/** Drops the buckets' vectors, read again on next use: the embedding model changed. */
export function forgetBucketPrototypes(): void {
  protoCache = null;
}

export async function bucketPrototypes(): Promise<{ slug: BucketSlug; v: number[] }[]> {
  if (protoCache) return protoCache;
  const texts = BUCKETS.map((b) => `${b.name}: ${b.about}. ${BUCKET_HINTS[b.slug]}`);
  const vs = await embed(texts);
  protoCache = BUCKETS.map((b, i) => ({ slug: b.slug, v: vs[i] }));
  return protoCache;
}

/** A bucket by rule when the source says it plainly, else null (decide by meaning). */
function ruleBucket(item: RawItem): BucketSlug | null {
  if (item.kind === 'rhythm') return 'rhythm';
  // The deeper kinds mostly say plainly where they belong.
  switch (item.kind) {
    case 'recent-project':
    case 'recent-doc':
      return 'projects';
    case 'workspace':
      return 'people';
    case 'app-category':
    case 'device':
    case 'login-item':
    case 'focus-modes':
      return 'machine';
    case 'shell':
    case 'automation':
    case 'cli':
      return 'tools';
    case 'media':
    case 'camera':
    case 'creative-app':
    case 'creative-recent':
    case 'creative-work':
      return 'creative';
    case 'artist':
    case 'album':
    case 'genre':
    case 'track':
    case 'music-app':
      return 'play';
    case 'podcast':
      return 'learning';
  }
  switch (item.source) {
    case 'git':
      return 'projects';
    case 'agents':
      return 'ai';
    case 'system':
      return item.kind === 'dock-app' ? 'tools' : 'machine';
    case 'screenshots':
      return 'machine';
    case 'music':
      return 'play';
    case 'files':
      // Counts by month or type describe the Mac, not a topic; files and sites go by meaning.
      return item.kind === 'file' || item.kind === 'download-site' ? null : 'machine';
    case 'tools':
      if (item.kind === 'font' || item.kind === 'fonts') return 'creative';
      if (item.kind === 'game') return 'play';
      return 'tools';
    default:
      return null;
  }
}

export function chooseBucket(
  item: RawItem,
  vector: number[] | null,
  protos: { slug: BucketSlug; v: number[] }[],
  /** The bucket the user's AI chose for this item on an earlier run (layer 4 sorts once). */
  chosen?: BucketSlug
): BucketSlug {
  const byRule = ruleBucket(item);
  if (byRule) return byRule;
  if (chosen) return chosen;
  if (!vector) return item.source === 'browser' ? 'web' : 'tools';
  let best: BucketSlug = 'web';
  let bestScore = -1;
  for (const p of protos) {
    if (p.slug === 'rhythm' || p.slug === 'machine') continue;
    const s = similarity(vector, p.v);
    if (s > bestScore) {
      bestScore = s;
      best = p.slug;
    }
  }
  return best;
}

/** Words too common to tie two things together. */
export const COMMON = new Set([
  'www',
  'http',
  'https',
  'com',
  'app',
  'apps',
  'the',
  'and',
  'for',
  'new',
  'final',
  'copy',
  'file',
  'files',
  'image',
  'images',
  'screenshot',
  'screen',
  'shot',
  'untitled',
  'document',
  'download',
  'downloads',
  'desktop',
  'documents',
  'google',
  'apple',
  'mail',
  'login',
  'accounts',
  'session',
  'with',
  'from',
  'your',
  'this',
  'that',
  'json',
  'html',
  'repositories',
  'platform',
  'main',
  'preview',
  'version',
  'draft',
  'review',
  'test',
  'data',
  'local',
  'user',
  'users'
]);

export interface EntityPlan {
  token: string;
  sources: string[];
  itemIds: string[];
  weight: number;
}

/** Entities: tokens in two or more sources, or in four or more items of one source. */
export function findEntities(
  items: { id: string; item: RawItem }[],
  /** The user's own name words and home folder name, which tie everything to everything. */
  ignore: Set<string> = new Set()
): EntityPlan[] {
  const byToken = new Map<string, { sources: Set<string>; ids: Set<string>; weight: number }>();
  for (const { id, item } of items) {
    for (const raw of item.tokens ?? []) {
      const t = raw.toLowerCase().trim();
      if (t.length < 4 || COMMON.has(t) || ignore.has(t) || /^\d+$/.test(t)) continue;
      const e = byToken.get(t) ?? { sources: new Set(), ids: new Set(), weight: 0 };
      e.sources.add(item.source);
      e.ids.add(id);
      e.weight += Math.log1p(Math.max(0, item.weight));
      byToken.set(t, e);
    }
  }
  const out: EntityPlan[] = [];
  for (const [token, e] of byToken) {
    if (e.sources.size >= 2 || e.ids.size >= 4) {
      out.push({ token, sources: [...e.sources], itemIds: [...e.ids], weight: e.weight });
    }
  }
  return out
    .sort((a, b) => b.sources.length - a.sources.length || b.weight - a.weight)
    .slice(0, 120);
}

export function entityEdges(entities: EntityPlan[]): MemoryEdge[] {
  const edges: MemoryEdge[] = [];
  for (const e of entities) {
    for (const id of e.itemIds)
      edges.push({ from: id, to: `e:${e.token}`, kind: 'mentions', weight: 1 });
  }
  return edges;
}
