import type { BucketSlug, MemoryEdge, SourceKind } from '@uuli/contract';
import { BUCKETS } from '@uuli/contract';
import type { DetailNode, MemoryGraph, Neighbourhood } from './types.ts';

/**
 * A made-up person's memory, for designing and checking the map without
 * anyone's real data: the same Sam the reveal's fixture describes (a designer
 * who became a builder, two products, music after midnight). About 400 nodes
 * in the shape the real graph has: 12 buckets, some 60 entities each seen by
 * two to four sources, items weighted like real use counts, 8 observations.
 *
 * Built from short tables by a seeded generator, so it is the same every time.
 */

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 16-hex id from a string, like the ids memory gives its items. */
function hexId(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b) ^ (a >>> 13);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** word:bucket:sources. Each source becomes one item that mentions the entity. */
const ENTITIES = `
lumen:projects:git,browser,files,agents tidepool:projects:git,browser,files halcyon:projects:git,files
fernbank:projects:git,browser kestrel:projects:git,files,agents paperboat:projects:git,browser
marrow:projects:git,files sundial:projects:git,browser,files
northwind:work:browser,files,apps calloway:work:files,browser brightline:work:files,browser
invoice:work:files,apps figma:work:apps,browser,files linear:work:apps,browser notion:work:apps,browser,files
claude:ai:agents,apps,browser,tools codex:ai:agents,tools cursor:ai:apps,agents ollama:ai:tools,apps,browser
whisper:ai:tools,files anthropic:ai:browser,files huggingface:ai:browser,tools
vscode:tools:apps,tools warp:tools:apps,tools raycast:tools:apps,tools homebrew:tools:tools,browser
docker:tools:apps,tools,browser github:tools:browser,git,tools vercel:tools:browser,tools,git
postgres:tools:tools,apps tailwind:tools:tools,browser
ableton:creative:apps,files,browser logic:creative:apps,files blender:creative:apps,files,browser
procreate:creative:files,browser splice:creative:apps,browser,files davinci:creative:apps,files
bambu:making:apps,browser,files fusion:making:apps,files printables:making:browser,files
arduino:making:apps,tools,files kicad:making:apps,files
arxiv:learning:browser,files coursera:learning:browser,files rustlings:learning:git,tools
threejs:learning:git,browser,files shaders:learning:browser,files,git
steam:play:apps,browser spotify:play:apps,music,browser factorio:play:apps,files
letterboxd:play:browser,files balatro:play:apps,files
slack:people:apps,browser discord:people:apps,browser zoom:people:apps,files gmail:people:browser,apps
calendar:rhythm:apps,browser amphetamine:rhythm:apps,agents
macbook:machine:system,files backblaze:machine:apps,browser dotfiles:machine:git,files,tools
youtube:web:browser,files reddit:web:browser,apps wikipedia:web:browser,files substack:web:browser,files
`;

/** bucket:source:labels. Things only one source has seen. */
const LOOSE = `
web:browser:news.ycombinator.com|stackoverflow.com|developer.mozilla.org|dribbble.com|are.na|maps.google.com|docs.google.com|drive.google.com|translate.google.com|bandcamp.com|soundcloud.com|pitchfork.com|nytimes.com|theverge.com|kottke.org|craigslist.org|ebay.com|ikea.com|weather.com|imdb.com|goodreads.com|caniuse.com|npmjs.com|codepen.io|fonts.google.com|unsplash.com|read.cv|layers.to|mastodon.social|bsky.app|open.spotify.com|music.apple.com|x.com|linkedin.com
tools:apps:Finder|Safari|Arc|Terminal|Preview|Notes|1Password|CleanShot X|Rectangle|TablePlus|Proxyman|Sip|ImageOptim|The Unarchiver|Transmit|Obsidian|Things|Bartender|Alfred|iStat Menus|Kaleidoscope|Tower|Simulator|Xcode|Numbers|Pages|Keynote
tools:tools:ripgrep|fd|fzf|jq|ffmpeg|gh|node|pnpm|bun|deno|rustup|uv|pyenv|wget|tmux|neovim|starship|zoxide|bat|eza|httpie|imagemagick
machine:system:MacBook Pro 16-inch|Apple M3 Max|64 GB memory|2 TB storage|Studio Display|English (US)|Dark appearance|Dock on the left|Magic Trackpad|macOS 15.4|Two displays|Night Shift on
machine:tools:JetBrains Mono|Inter|Plus Jakarta Sans|SF Pro|Berkeley Mono|Fira Code|GitLens|Prettier extension|ESLint extension|Svelte extension|Rust Analyzer|Even Better TOML
machine:screenshots:412 screenshots this year|38 screen recordings
play:apps:Hades|Celeste|Stardew Valley|Baba Is You|Apple TV|Chess|Mini Motorways|Dorfromantik|Civilization VI
play:music:Boards of Canada|Four Tet|Khruangbin|Floating Points|Caribou|Bonobo
creative:files:tidepool-theme-v3.als|lumen-launch-film.drp|album-art-final.psd|field-recordings|synth-patches|moodboard-autumn.fig|storyboard-02.pdf|logo-explorations.ai|drum-kit-samples|voiceover-take-7.wav|poster-riso.indd|reel-2026.mp4|texture-pack|type-specimens
creative:apps:Photoshop|Illustrator|Affinity Designer|Pixelmator Pro|Audio Hijack|Loopback|ScreenFlow
projects:git:orbit-ui|field-notes|dotgrid|pocket-synth|riso-print|kiln|loam|glasshouse|tiny-router|sam.dev|haiku-bot|patchbay
projects:files:lumen-roadmap-q4.md|tidepool-pricing.numbers|launch-checklist.md|pitch-deck-v7.key|press-kit|beta-feedback.csv|domain-ideas.txt
ai:agents:Claude Code sessions|Codex sessions|Sessions after midnight|Longest session|Agent worktrees|Weekend sessions
ai:apps:ChatGPT|Perplexity|LM Studio|Superwhisper|MacWhisper
ai:browser:claude.ai|chatgpt.com|platform.openai.com|replicate.com|openrouter.ai|console.anthropic.com
people:apps:Messages|Mail|FaceTime|Telegram|Signal|WhatsApp
people:browser:calendly.com|meet.google.com|loom.com
learning:files:shader-book-notes.md|rust-book.pdf|type-theory-reading-list.md|webgpu-fundamentals.pdf|synthesis-course|color-science.pdf
learning:browser:thebookofshaders.com|doc.rust-lang.org|frontendmasters.com|khanacademy.org|inconvergent.net
making:files:lamp-base-v4.3mf|cable-clip.stl|desk-shelf.f3d|synth-enclosure.step|keycap-set.3mf|plant-stand.stl
making:browser:thingiverse.com|adafruit.com|mcmaster.com|digikey.com
work:files:northwind-contract-2026.pdf|brightline-brand-audit.key|calloway-site-map.fig|timesheet-october.numbers|proposal-template.pages|client-onboarding.md
work:browser:app.harvest.com|docusign.com|stripe.com|mercury.com
rhythm:git:Most commits land after midnight|Sundays are the busiest day|Quiet from 6am to 10am|Longest streak: 41 days
rhythm:agents:Agents run past 1am most nights|Mornings are for reviews
`;

const TLD = ['.app', '.com', '.dev', '.io', '.com', '.org'];
const FILE_TAIL = ['-notes.md', '-brief.pdf', '-export.zip', '-assets', '-v2.fig', '-plan.md'];
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const num = (n: number) => n.toLocaleString('en-US');

function build(): { graph: MemoryGraph; detail: Map<string, DetailNode> } {
  const random = seeded(20261119);
  const nodes: DetailNode[] = [];
  const edges: MemoryEdge[] = [];
  const day = () => `2026-11-${String(1 + Math.floor(random() * 18)).padStart(2, '0')}`;

  for (const b of BUCKETS) {
    nodes.push({
      id: `b:${b.slug}`,
      type: 'bucket',
      label: b.name,
      bucket: b.slug,
      weight: 0,
      hidden: false,
      text: b.about
    });
  }

  /** One item, worded the way its scanner would word it. */
  const item = (
    label: string,
    bucket: BucketSlug,
    source: SourceKind,
    weight: number
  ): DetailNode => {
    const w = Math.max(1, Math.round(weight));
    let text = `${label}.`;
    let facts: DetailNode['facts'] = {};
    if (source === 'git' && bucket !== 'rhythm') {
      text = `Repo ${label}: ${num(w)} commits in the last 90 days.`;
      facts = { commits90d: w, lastCommit: day(), branches: 1 + Math.floor(random() * 9) };
    } else if (source === 'browser') {
      text = `On ${label} for ${num(w)} active minutes in the last 30 days.`;
      facts = { minutes30d: w, browsers: 'Arc' };
    } else if (source === 'apps') {
      text = `${label}: opened ${num(w)} times, last on ${day()}.`;
      facts = { uses: w, lastUsed: day(), unused: false };
    } else if (source === 'agents') {
      text = `${label}: ${num(w)} agent sessions in the last 30 days.`;
      facts = { sessions30d: w, medianHour: 1 };
    } else if (source === 'files') {
      text = `A file named ${label}, last changed on ${day()}.`;
      facts = { changed: day(), opens: w };
    } else if (source === 'tools') {
      text = `${label}: installed and kept up to date.`;
      facts = { installed: true, runs: w };
    } else if (source === 'music') {
      text = `${label}: ${num(w)} plays.`;
      facts = { plays: w };
    } else if (source === 'system' || source === 'screenshots') {
      text = `${label}, as this Mac reports it.`;
      facts = null;
    } else {
      text = `${label}. Seen in ${num(w)} commits.`;
      facts = { commits: w };
    }
    const node: DetailNode = {
      id: hexId(`${source}:${bucket}:${label}`),
      type: 'item',
      label,
      bucket,
      source,
      weight: w,
      hidden: false,
      text,
      facts
    };
    nodes.push(node);
    edges.push({ from: node.id, to: `b:${bucket}`, kind: 'in-bucket', weight: 1 });
    return node;
  };

  // A source keeps most of what it sees in its own corner of a life: that is what makes a bridge.
  const home: Partial<Record<SourceKind, BucketSlug>> = {
    browser: 'web',
    tools: 'tools',
    agents: 'ai',
    system: 'machine'
  };

  ENTITIES.trim()
    .split(/\s+/)
    .forEach((row, n) => {
      const [word, bucket, list] = row.split(':') as [string, BucketSlug, string];
      const sources = list.split(',') as SourceKind[];
      const heat = 2600 / Math.pow(n + 1.5, 0.75);
      let sum = 0;
      const made = sources.map((source, k) => {
        const where = home[source] && random() < 0.62 ? (home[source] as BucketSlug) : bucket;
        const label =
          source === 'browser'
            ? `${word}${TLD[(n + k) % TLD.length]}`
            : source === 'files'
              ? `${word}${FILE_TAIL[(n + k) % FILE_TAIL.length]}`
              : source === 'agents'
                ? `${word} sessions`
                : source === 'apps' || source === 'music'
                  ? cap(word)
                  : source === 'system'
                    ? `${cap(word)} Pro`
                    : word;
        const made = item(label, where, source, heat * (0.25 + random()) * (k === 0 ? 1.4 : 0.6));
        sum += Math.log1p(made.weight);
        return made;
      });
      const entity: DetailNode = {
        id: `e:${word}`,
        type: 'entity',
        label: word,
        bucket,
        weight: sum * sources.length * 0.42,
        hidden: false,
        text: `${cap(word)} shows up in ${sources.length} places on this Mac.`,
        facts: { sources: sources.length, mentions: made.length }
      };
      nodes.push(entity);
      edges.push({ from: entity.id, to: `b:${bucket}`, kind: 'in-bucket', weight: 1 });
      for (const m of made) edges.push({ from: m.id, to: entity.id, kind: 'mentions', weight: 1 });
    });

  for (const row of LOOSE.trim().split('\n')) {
    const [bucket, source, list] = row.split(':') as [BucketSlug, SourceKind, string];
    // A use count falls off fast: one or two things used constantly, a long tail used once.
    list.split('|').forEach((label, n) => {
      const top = source === 'apps' ? 4200 : source === 'browser' ? 1500 : 260;
      item(label, bucket, source, (top / Math.pow(n + 1, 1.5)) * (0.5 + random()));
    });
  }

  // Topics: many pages, searches and documents that mean the same thing, named by the AI.
  const topics: [string, BucketSlug, string, number, string[]][] = [
    ['ray-marching', 'learning', 'Shader maths and ray marching', 64, ['shaders', 'threejs']],
    ['ownership', 'learning', 'Rust ownership, once more', 22, ['rustlings']],
    ['tolerances', 'making', 'Print tolerances and warping', 41, ['bambu', 'printables']],
    ['sensor-boards', 'making', 'Low-power sensor boards', 18, ['arduino', 'kicad']],
    ['local-models', 'ai', 'Running models on your own Mac', 87, ['ollama', 'whisper']],
    ['agent-prompts', 'ai', 'Agent prompts that hold up', 53, ['claude', 'codex', 'cursor']],
    ['pricing', 'projects', 'Pricing a small product', 36, ['tidepool', 'lumen']],
    ['tape', 'creative', 'Sidechain and tape saturation', 29, ['ableton', 'splice']],
    ['web-type', 'web', 'Variable fonts on the web', 15, ['tailwind']],
    ['deck-builds', 'play', 'Roguelike deck builds', 24, ['balatro', 'steam']],
    ['contracts', 'work', 'Contracts and getting paid', 12, ['northwind', 'invoice']]
  ];
  for (const [id, bucket, label, size, about] of topics) {
    const pages = Math.round(size * 0.55);
    const searches = Math.round(size * 0.3);
    nodes.push({
      id: `t:${id}`,
      type: 'topic',
      label,
      bucket,
      weight: size,
      hidden: false,
      text: `${num(size)} pages, searches and documents that are all about one thing.`,
      facts: { pages, searches, documents: size - pages - searches, since: '2026-08' }
    });
    edges.push({ from: `t:${id}`, to: `b:${bucket}`, kind: 'in-bucket', weight: 1 });
    for (const word of about) {
      edges.push({ from: `t:${id}`, to: `e:${word}`, kind: 'mentions', weight: 1 });
    }
  }

  const says: [string, BucketSlug, string, string[]][] = [
    ['two-products', 'projects', 'You are building two products at once.', ['lumen', 'tidepool']],
    ['agents-daily', 'ai', 'You build with AI agents every single day.', ['claude', 'codex']],
    ['one-am', 'rhythm', 'Your best hour is one in the morning.', ['amphetamine']],
    ['music-for-tidepool', 'creative', 'You make the music for tidepool yourself.', ['ableton']],
    ['designer-first', 'work', 'You were a designer before you were a builder.', ['figma']],
    ['prints-own-parts', 'making', 'You print your own parts and then redesign them.', ['bambu']],
    ['shaders', 'learning', 'You are teaching yourself shaders, one small sketch at a time.', []],
    ['one-terminal', 'tools', 'Warp is your whole terminal. The others are barely touched.', []]
  ];
  for (const [id, bucket, label, proof] of says) {
    nodes.push({
      id: `o:${id}`,
      type: 'observation',
      label,
      bucket,
      weight: 3,
      hidden: false,
      text: label,
      facts: { confidence: 'high', sources: Math.max(2, proof.length + 1) }
    });
    edges.push({ from: `o:${id}`, to: `b:${bucket}`, kind: 'in-bucket', weight: 1 });
    for (const word of proof) {
      edges.push({ from: `o:${id}`, to: `e:${word}`, kind: 'evidence', weight: 1 });
    }
  }

  const detail = new Map(nodes.map((n) => [n.id, n]));
  // The fixture is never trimmed, so what it holds in each bucket is what it draws there.
  const perBucket: Partial<Record<string, number>> = {};
  for (const n of nodes) {
    if (n.type !== 'bucket' && n.bucket) perBucket[n.bucket] = (perBucket[n.bucket] ?? 0) + 1;
  }
  const graph: MemoryGraph = {
    kept: Object.values(perBucket).reduce<number>((sum, n) => sum + (n ?? 0), 0),
    perBucket,
    // The whole-graph endpoint sends no sentences or numbers; neither does this.
    nodes: nodes.map(({ id, type, label, bucket, source, weight, hidden }) => ({
      id,
      type,
      label,
      bucket,
      source,
      weight,
      hidden
    })),
    edges
  };
  return { graph, detail };
}

const built = build();

export const FIXTURE_GRAPH: MemoryGraph = built.graph;

/** What `/api/graph?around=` would answer for the fixture: the nodes within `depth` steps. */
export async function fixtureAround(id: string, depth: number): Promise<Neighbourhood> {
  const reached = new Set([id]);
  let edge = [id];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const e of built.graph.edges) {
      for (const [a, b] of [
        [e.from, e.to],
        [e.to, e.from]
      ]) {
        if (edge.includes(a) && !reached.has(b)) {
          reached.add(b);
          next.push(b);
        }
      }
    }
    edge = next;
  }
  return {
    nodes: [...reached].flatMap((n) => built.detail.get(n) ?? []),
    edges: built.graph.edges.filter((e) => reached.has(e.from) && reached.has(e.to))
  };
}
